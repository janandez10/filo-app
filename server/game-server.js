/**
 * Real-time lobby + authoritative Ludo rooms over WebSocket.
 *
 * Client → server:
 *   {t:'setStake', stake}  — the stake you are open to play for (shown next to your name in the lobby)
 *   {t:"queue", mode:"quick"|"party"|"knockout", stake, players?:2|3|4 (party), rules?:"normal"|"hard"} {t:'cancelQueue'}
 *   {t:'challenge', to:userId}  — played at the opponent's stake   {t:'challengeReply', id, accept}
 *   {t:'roll'}  {t:'move', token}  {t:'leave'}  {t:'emote', e}  {t:'chat', text}
 * Server → client:
 *   hello, me, presence, queued, unqueued, challengeIn, challengeOut, challengeClosed,
 *   match, state, gameOver, seriesOver, emote, ticker, error
 */
import crypto from 'node:crypto';
import { config } from './config.js';
import { one, tx, now, getUser, publicUser } from './db.js';
import { currentSeason } from './season.js';
import {
  createGame, applyRoll, applyHumanRoll, applyMove, eliminate, chooseAIMove, legalMoves, currentPlayer,
} from '../public/js/engine.js';

const MODES = {
  quick: { size: 2, bestOf: 1, label: 'Quick Play' },
  party: { size: 4, bestOf: 1, label: 'Party' }, // table of 2, 3 or 4 chosen at queue time
  knockout: { size: 2, bestOf: 1, label: 'Knockout', target: 1 }, // first token home wins
};
const EMOTES = ['😀', '😂', '😎', '😡', '😭', '👍', '🔥', '🎲', 'GG'];
const MAX_TIMEOUTS = 3;

class Room {
  constructor(lobby, { mode, stake, userIds, rules }) {
    this.lobby = lobby;
    this.id = crypto.randomUUID();
    this.mode = mode;
    this.rules = rules === 'hard' ? 'hard' : 'normal';
    this.def = MODES[mode];
    this.stake = stake;
    this.members = userIds.map((id) => ({ id, username: lobby.nameOf(id) }));
    this.seriesWins = Object.fromEntries(userIds.map((id) => [id, 0]));
    this.gameNo = 0;
    this.timer = null;
    this.closed = false;
  }

  /** Charge stakes atomically. Returns false if someone can't afford it. */
  async charge() {
    try {
      await tx(async (c) => {
        for (const m of this.members) {
          const r = await c.run('UPDATE users SET coins = coins - ? WHERE id=? AND coins >= ?', [this.stake, m.id, this.stake]);
          if (!r.changes) throw new Error(`${m.username} does not have enough coins`);
          await c.run("INSERT INTO transactions (user_id, type, amount, note, created_at) VALUES (?, 'stake', ?, ?, ?)",
            [m.id, this.stake, `${this.def.label} stake`, now()]);
        }
        const r = await c.one("INSERT INTO matches (mode, stake, players, pot, status, started_at) VALUES (?,?,?,?, 'playing', ?) RETURNING id",
          [this.mode, this.stake, JSON.stringify(this.members), this.pot, now()]);
        this.matchId = Number(r.id);
      });
      return true;
    } catch (e) {
      for (const m of this.members) this.lobby.sendTo(m.id, { t: 'error', msg: `Match cancelled: ${e.message}` });
      return false;
    }
  }

  get pot() { return this.stake * this.members.length; }
  get payout() { return this.pot - Math.floor((this.pot * config.game.houseFeePercent) / 100); }

  async start() {
    if (!(await this.charge())) return false;
    for (const m of this.members) this.lobby.refreshUser(m.id);
    this.newGame();
    return true;
  }

  newGame() {
    this.gameNo++;
    // Rotate seats each game of a series so nobody always starts.
    const order = this.members.map((_, i) => this.members[(i + this.gameNo - 1) % this.members.length]);
    this.state = createGame({ players: order.map((m) => ({ id: m.id, name: m.username })), target: this.def.target, rules: this.rules });
    this.timeouts = Object.fromEntries(this.members.map((m) => [m.id, 0]));
    this.schedule();
    this.broadcast({ t: 'match', room: this.info(), state: this.state, deadline: this.deadline, events: [] }, true);
  }

  info() {
    return {
      id: this.id, mode: this.mode, rules: this.rules, label: this.def.label, stake: this.stake, pot: this.pot, payout: this.payout,
      bestOf: this.def.bestOf, gameNo: this.gameNo, seriesWins: this.seriesWins,
      players: this.state ? this.state.players.map((p) => ({ id: p.id, name: p.name, color: p.color, av: this.lobby.avOf(p.id) })) : [],
    };
  }

  broadcast(msg, perUser = false) {
    for (const m of this.members) {
      if (perUser) {
        const me = this.state.players.find((p) => p.id === m.id);
        this.lobby.sendTo(m.id, { ...msg, you: me?.color });
      } else {
        this.lobby.sendTo(m.id, msg);
      }
    }
  }

  schedule() {
    clearTimeout(this.timer);
    if (this.state.phase === 'over') return;
    this.deadline = Date.now() + config.game.turnMs;
    this.timer = setTimeout(() => this.onTimeout(), config.game.turnMs + 300);
  }

  push(events) {
    if (this.state.phase === 'over') {
      clearTimeout(this.timer);
      this.broadcast({ t: 'state', state: this.state, events, deadline: null });
      this.endGame(this.state.winner);
    } else {
      this.schedule();
      this.broadcast({ t: 'state', state: this.state, events, deadline: this.deadline });
    }
  }

  playerFor(userId) {
    return this.state.players.find((p) => p.id === userId);
  }

  handle(userId, msg) {
    if (this.closed || !this.state || this.state.phase === 'over') return;
    if (msg.t === 'leave') return this.forfeit(userId, 'left the match');
    if (msg.t === 'chat') {
      const p = this.playerFor(userId);
      if (!p || p.isBot) return;
      const text = String(msg.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!text) return;
      const now = Date.now();
      if (now - (this.lastChat?.[userId] || 0) < 700) return; // rate limit
      (this.lastChat ||= {})[userId] = now;
      return this.broadcast({ t: 'chat', color: p.color, name: p.name, from: userId, text, at: now });
    }
    if (msg.t === 'emote') {
      if (!EMOTES.includes(msg.e)) return;
      const p = this.playerFor(userId);
      return this.broadcast({ t: 'emote', color: p?.color, e: msg.e });
    }
    const cur = currentPlayer(this.state);
    if (cur.id !== userId) return this.lobby.sendTo(userId, { t: 'error', msg: 'Not your turn' });
    this.timeouts[userId] = 0;
    try {
      if (msg.t === 'roll' && this.state.phase === 'roll') {
        this.push(applyHumanRoll(this.state, crypto.randomInt(1, 7)));
      } else if (msg.t === 'move' && this.state.phase === 'move') {
        const token = Number(msg.token);
        if (!legalMoves(this.state).includes(token)) throw new Error('Illegal move');
        this.push(applyMove(this.state, token));
      }
    } catch (e) {
      this.lobby.sendTo(userId, { t: 'error', msg: e.message });
    }
  }

  /** 20 s expired: auto-play the turn; three misses in a row forfeits. */
  onTimeout() {
    if (this.closed || this.state.phase === 'over') return;
    const cur = currentPlayer(this.state);
    this.timeouts[cur.id] = (this.timeouts[cur.id] || 0) + 1;
    if (this.timeouts[cur.id] >= MAX_TIMEOUTS) {
      const online = this.lobby.isOnline(cur.id);
      return this.forfeit(cur.id, online ? 'timed out' : 'connection dropped');
    }
    let events = [];
    if (this.state.phase === 'roll') events = applyRoll(this.state, crypto.randomInt(1, 7));
    if (this.state.phase === 'move' && currentPlayer(this.state).id === cur.id) {
      events = events.concat(applyMove(this.state, chooseAIMove(this.state)));
    }
    events.unshift({ type: 'auto', color: cur.color });
    this.push(events);
  }

  forfeit(userId, reason) {
    const p = this.playerFor(userId);
    if (!p || p.out) return;
    this.lobby.ticker(`${p.name} lost a ${this.def.label} match — ${reason}`);
    if (this.def.bestOf > 1) {
      // Forfeiting any game of a series forfeits the series.
      this.state.phase = 'over';
      const other = this.state.players.find((x) => x.id !== userId);
      this.state.winner = other.color;
      this.seriesWins[other.id] = Math.ceil(this.def.bestOf / 2) - 1;
      clearTimeout(this.timer);
      this.broadcast({ t: 'state', state: this.state, events: [{ type: 'out', color: p.color }, { type: 'win', color: other.color }], deadline: null });
      return this.endGame(other.color);
    }
    const events = eliminate(this.state, p.color);
    if (this.state.phase !== 'over') {
      // Free the player who dropped out so they can play elsewhere; settlement still counts the loss.
      this.lobby.userRoom.delete(userId);
      this.lobby.presenceSoon();
    }
    this.push(events);
  }

  endGame(winnerColor) {
    const winner = this.state.players.find((p) => p.color === winnerColor);
    this.seriesWins[winner.id] = (this.seriesWins[winner.id] || 0) + 1;
    const needed = Math.ceil(this.def.bestOf / 2);
    if (this.seriesWins[winner.id] < needed) {
      this.broadcast({ t: 'gameOver', winner: winner.color, winnerName: winner.name, room: this.info(), next: true });
      setTimeout(() => { if (!this.closed) this.newGame(); }, 5000);
      return;
    }
    this.settle(winner);
  }

  async settle(winner) {
    this.closed = true;
    clearTimeout(this.timer);
    const season = currentSeason().id;
    const payout = this.payout;
    const winPts = 10 + Math.floor(this.stake / 100);
    try {
      await tx(async (c) => {
        await c.run('UPDATE users SET coins = coins + ?, wins = wins + 1, games = games + 1, points = points + ? WHERE id=?', [payout, winPts, winner.id]);
        await c.run("INSERT INTO transactions (user_id, type, amount, note, created_at) VALUES (?, 'winnings', ?, ?, ?)", [winner.id, payout, `${this.def.label} win`, now()]);
        for (const m of this.members) {
          const pts = m.id === winner.id ? winPts : 1;
          if (m.id !== winner.id) await c.run('UPDATE users SET losses = losses + 1, games = games + 1, points = points + 1 WHERE id=?', [m.id]);
          await c.run(`INSERT INTO season_points (season, user_id, points, wins) VALUES (?,?,?,?)
             ON CONFLICT (season, user_id) DO UPDATE SET points = season_points.points + excluded.points, wins = season_points.wins + excluded.wins`,
          [season, m.id, pts, m.id === winner.id ? 1 : 0]);
        }
        await c.run("UPDATE matches SET winner_id=?, payout=?, status='finished', ended_at=? WHERE id=?", [winner.id, payout, now(), this.matchId]);
      });
    } catch (e) {
      console.error('[match] settle failed', this.matchId, e);
    }
    const losers = this.members.filter((m) => m.id !== winner.id).map((m) => m.username).join(', ');
    this.lobby.ticker(`🏆 ${winner.name} won ${payout.toLocaleString()} coins vs ${losers} — congratulations!`);
    this.broadcast({ t: 'seriesOver', winner: winner.color, winnerId: winner.id, winnerName: winner.name, payout, points: winPts, room: this.info() });
    for (const m of this.members) {
      this.lobby.refreshUser(m.id);
      if (this.lobby.userRoom.get(m.id) === this) this.lobby.userRoom.delete(m.id);
    }
    this.lobby.rooms.delete(this.id);
    this.lobby.presenceSoon();
  }
}

class Lobby {
  constructor() {
    this.conns = new Map();      // userId -> Set<WsConnection>
    this.users = new Map();      // userId -> { username, fullName, coins } (cache for presence)
    this.userStake = new Map();  // userId -> stake they're open to play for
    this.userRoom = new Map();   // userId -> Room
    this.rooms = new Map();
    this.queues = new Map();     // "mode:stake" -> [userId]
    this.userQueue = new Map();  // userId -> key
    this.challenges = new Map();
    this.tickerLog = [];
    this.presenceTimer = null;
    setInterval(() => this.heartbeat(), 25_000).unref();
  }

  remember(u) {
    this.users.set(u.id, { username: u.username, fullName: u.full_name || u.username, coins: u.coins, av: u.avatar_v || 0 });
  }

  avOf(id) { return this.users.get(id)?.av || 0; }

  /** A newer login elsewhere replaces this device: tell it, then close its sockets. */
  kick(userId, reason) {
    const set = this.conns.get(userId);
    if (!set) return;
    for (const c of [...set]) { try { c.send({ t: 'kicked', msg: reason }); c.close(4002, 'Signed in elsewhere'); } catch { /* already gone */ } }
  }

  /** Open Party tables other players can tap to join. */
  tables() {
    const out = [];
    for (const [key, list] of this.queues) {
      const m = /^party(\d)(normal|hard):(\d+)$/.exec(key);
      if (!m || !list.length) continue;
      out.push({ key, mode: 'party', size: Number(m[1]), rules: m[2], stake: Number(m[3]), waiting: list.length, host: list[0], hostName: this.nameOf(list[0]), hostAv: this.avOf(list[0]), members: [...list] });
    }
    return out;
  }

  nameOf(id) { return this.users.get(id)?.fullName || this.users.get(id)?.username || 'Player'; }

  async connect(conn, userId) {
    let user;
    try { user = await getUser(userId); } catch (e) { console.error('[ws] connect', e.message); }
    if (!user) return conn.close(4001, 'Unauthorized');
    this.remember(user);
    if (!this.conns.has(userId)) this.conns.set(userId, new Set());
    this.conns.get(userId).add(conn);
    if (!this.userStake.has(userId)) this.userStake.set(userId, this.defaultStake(user.coins));
    conn.on('message', (msg) => this.onMessage(userId, msg).catch((e) => {
      console.error('[ws] message', e);
      this.sendTo(userId, { t: 'error', msg: 'Something went wrong — try again' });
    }));
    conn.on('close', () => this.disconnect(userId, conn));
    conn.send({
      t: 'hello', me: publicUser(user), stake: this.userStake.get(userId),
      ticker: this.tickerLog.slice(-5), season: currentSeason(), presence: this.presence(),
    });
    const room = this.userRoom.get(userId);
    if (room && room.state) {
      const me = room.playerFor(userId);
      conn.send({ t: 'match', room: room.info(), state: room.state, deadline: room.deadline, events: [], you: me?.color, resumed: true });
    }
    this.presenceSoon();
  }

  /** Highest stake the player can afford (at least the smallest one). */
  defaultStake(coins = 0) {
    const ok = config.game.stakes.filter((s) => s <= coins);
    return ok.length ? ok[0] : config.game.stakes[0];
  }

  disconnect(userId, conn) {
    const set = this.conns.get(userId);
    if (!set) return;
    set.delete(conn);
    if (set.size === 0) {
      this.conns.delete(userId);
      this.leaveQueue(userId);
      for (const [id, c] of this.challenges) if (c.from === userId || c.to === userId) this.closeChallenge(id, 'offline');
    }
    this.presenceSoon();
  }

  isOnline(userId) { return this.conns.has(userId); }
  onlineCount() { return this.conns.size; }
  isBusy(userId) { return this.userRoom.has(userId) || this.userQueue.has(userId); }
  hasChallenge(userId) {
    for (const c of this.challenges.values()) if (c.from === userId || c.to === userId) return true;
    return false;
  }

  sendTo(userId, msg) {
    const set = this.conns.get(userId);
    if (set) for (const c of set) c.send(msg);
  }

  refreshUser(userId) {
    getUser(userId).then((u) => {
      if (!u) return;
      this.remember(u);
      this.sendTo(userId, { t: 'me', me: publicUser(u) });
      this.presenceSoon();
    }).catch((e) => console.error('[lobby] refresh', e.message));
  }

  ticker(text) {
    const item = { text, at: Date.now() };
    this.tickerLog.push(item);
    if (this.tickerLog.length > 30) this.tickerLog.shift();
    for (const id of this.conns.keys()) this.sendTo(id, { t: 'ticker', item });
  }

  presence() {
    const players = [];
    let playing = 0;
    for (const id of this.conns.keys()) {
      const u = this.users.get(id);
      if (!u) continue;
      const status = this.userRoom.has(id) ? 'playing' : this.userQueue.has(id) ? 'searching' : 'free';
      if (status === 'playing') playing++;
      players.push({ id, username: u.username, fullName: u.fullName, av: u.av || 0, stake: this.userStake.get(id) || config.game.stakes[0], status });
    }
    players.sort((a, b) => (a.status === 'free' ? 0 : 1) - (b.status === 'free' ? 0 : 1) || a.stake - b.stake || a.fullName.localeCompare(b.fullName));
    return { online: players.length, playing, players: players.slice(0, 200), tables: this.tables() };
  }

  presenceSoon() {
    if (this.presenceTimer) return;
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      const p = this.presence();
      for (const id of this.conns.keys()) this.sendTo(id, { t: 'presence', ...p });
    }, 400);
  }

  heartbeat() {
    for (const set of this.conns.values()) {
      for (const c of set) { if (!c.alive) c.terminate(); else c.ping(); }
    }
  }

  validStake(stake) { return config.game.stakes.includes(Number(stake)); }

  async onMessage(userId, msg) {
    if (!msg || typeof msg.t !== 'string') return;
    const room = this.userRoom.get(userId);
    if (['roll', 'move', 'leave', 'emote', 'chat'].includes(msg.t)) {
      if (room) room.handle(userId, msg);
      return;
    }
    switch (msg.t) {
      case 'setStake': return this.setStake(userId, Number(msg.stake));
      case 'queue': return this.enqueue(userId, msg.mode, Number(msg.stake), msg.players, msg.rules);
      case 'cancelQueue': this.leaveQueue(userId); return this.sendTo(userId, { t: 'unqueued' });
      case 'challenge': return this.challenge(userId, Number(msg.to), msg.rules);
      case 'challengeReply': return this.reply(userId, msg.id, !!msg.accept);
      case 'cancelChallenge':
        for (const [id, c] of this.challenges) if (c.from === userId) this.closeChallenge(id, 'cancelled');
        return;
      case 'ping': return this.sendTo(userId, { t: 'pong' });
      default:
    }
  }

  setStake(userId, stake) {
    if (!this.validStake(stake)) return this.sendTo(userId, { t: 'error', msg: 'Invalid stake' });
    this.userStake.set(userId, stake);
    this.sendTo(userId, { t: 'stake', stake });
    this.presenceSoon();
  }

  async canPlay(userId, stake) {
    if (this.userRoom.has(userId)) return 'You are already in a match';
    const u = await getUser(userId);
    if (u) this.remember(u);
    if (!u || u.coins < stake) return `You need ${stake.toLocaleString()} coins for this stake`;
    return null;
  }

  async enqueue(userId, mode, stake, players, rulesIn) {
    const rules = rulesIn === 'hard' ? 'hard' : 'normal';
    if (!MODES[mode] || !this.validStake(stake)) return this.sendTo(userId, { t: 'error', msg: 'Invalid match type' });
    const err = await this.canPlay(userId, stake);
    if (err) return this.sendTo(userId, { t: 'error', msg: err });
    if (!this.isOnline(userId) || this.userRoom.has(userId)) return;
    this.leaveQueue(userId);
    // Party: the player picks a table of 2, 3 or 4; it starts as soon as that many have joined.
    const size = mode === 'party' ? Math.min(4, Math.max(2, Math.floor(Number(players)) || 4)) : MODES[mode].size;
    const key = `${mode}${size}${rules}:${stake}`;
    const list = this.queues.get(key) || [];
    list.push(userId);
    this.queues.set(key, list);
    this.userQueue.set(userId, key);
    this.sendTo(userId, { t: 'queued', mode, rules, stake, waiting: list.length, size });
    if (list.length >= size) {
      const ids = list.splice(0, size);
      ids.forEach((id) => this.userQueue.delete(id));
      await this.startRoom(mode, stake, ids, rules);
    } else {
      list.forEach((id) => this.sendTo(id, { t: 'queued', mode, rules, stake, waiting: list.length, size }));
    }
    this.presenceSoon();
  }

  leaveQueue(userId) {
    const key = this.userQueue.get(userId);
    if (!key) return;
    const list = this.queues.get(key) || [];
    const i = list.indexOf(userId);
    if (i >= 0) list.splice(i, 1);
    this.userQueue.delete(userId);
    this.presenceSoon();
  }

  async startRoom(mode, stake, ids, rules) {
    if (ids.some((id) => this.userRoom.has(id))) {
      ids.forEach((id) => this.sendTo(id, { t: 'error', msg: 'Match cancelled: a player is already in another match' }));
      return;
    }
    const room = new Room(this, { mode, stake, userIds: ids, rules });
    ids.forEach((id) => this.userRoom.set(id, room));
    this.rooms.set(room.id, room);
    this.presenceSoon();
    if (!(await room.start())) {
      ids.forEach((id) => { if (this.userRoom.get(id) === room) this.userRoom.delete(id); });
      this.rooms.delete(room.id);
    }
    this.presenceSoon();
  }

  /** Tap a player in the lobby → challenge them at THEIR listed stake. Always a single Quick Play game. */
  async challenge(from, to, rulesIn) {
    const rules = rulesIn === 'hard' ? 'hard' : 'normal';
    if (!to || from === to) return;
    const stake = this.userStake.get(to);
    if (!this.isOnline(to) || this.isBusy(to) || !stake) return this.sendTo(from, { t: 'error', msg: 'That player is not available right now' });
    if (this.hasChallenge(to)) return this.sendTo(from, { t: 'error', msg: `${this.nameOf(to)} is answering another challenge — try again shortly` });
    for (const [id, c] of this.challenges) if (c.from === from) this.closeChallenge(id, 'cancelled');
    const err = await this.canPlay(from, stake);
    if (err) return this.sendTo(from, { t: 'error', msg: err });
    const id = crypto.randomUUID();
    const mode = 'quick';
    const c = { id, from, to, stake, mode, rules, timer: setTimeout(() => this.closeChallenge(id, 'expired'), 30_000) };
    this.challenges.set(id, c);
    const fromU = this.users.get(from);
    const toU = this.users.get(to);
    this.sendTo(to, { t: 'challengeIn', id, from: { id: from, username: fromU.username, fullName: fromU.fullName, av: fromU.av || 0 }, stake, mode, rules, label: MODES[mode].label, expiresIn: 30 });
    this.sendTo(from, { t: 'challengeOut', id, to: { id: to, username: toU.username, fullName: toU.fullName }, stake, mode, expiresIn: 30 });
  }

  closeChallenge(id, reason) {
    const c = this.challenges.get(id);
    if (!c) return;
    clearTimeout(c.timer);
    this.challenges.delete(id);
    this.sendTo(c.from, { t: 'challengeClosed', id, reason });
    this.sendTo(c.to, { t: 'challengeClosed', id, reason });
  }

  async reply(userId, id, accept) {
    const c = this.challenges.get(id);
    if (!c || c.to !== userId) return;
    if (!accept) return this.closeChallenge(id, 'declined');
    clearTimeout(c.timer);
    this.challenges.delete(id);
    const err = (await this.canPlay(c.from, c.stake)) || (await this.canPlay(c.to, c.stake));
    if (err || !this.isOnline(c.from)) {
      this.sendTo(c.from, { t: 'challengeClosed', id, reason: 'unavailable' });
      this.sendTo(c.to, { t: 'challengeClosed', id, reason: 'unavailable' });
      return this.sendTo(userId, { t: 'error', msg: err || 'That player went offline' });
    }
    this.leaveQueue(c.from);
    this.leaveQueue(c.to);
    this.sendTo(c.from, { t: 'challengeClosed', id, reason: 'accepted' });
    this.sendTo(c.to, { t: 'challengeClosed', id, reason: 'accepted' });
    await this.startRoom(c.mode, c.stake, [c.from, c.to], c.rules);
  }
}

export const lobby = new Lobby();
