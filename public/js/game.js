import {
  createGame, applyRoll, applyHumanRoll, applyMove, autoStep, chooseAIMove, legalMoves, currentPlayer,
  progressPercent, cloneState, FINISH, TURN_SECONDS,
} from './engine.js';
import { BoardView, Dice, HEX } from './board.js';
import { esc, fmt, sleep, modal, confirmModal, toast, avatarHtml } from './ui.js';
import { playEmote, playResult, unlock, isMuted, setMuted } from './sfx.js';
import { socket } from './socket.js';
import { teamById, badgeSvg } from './teams.js';

/** Full screen: native app shells first, then the browser Fullscreen API. */
export function isFullscreen() {
  if (window.LudoApp?.isFullscreen) return !!window.LudoApp.isFullscreen();
  return !!document.fullscreenElement;
}
export async function setFullscreen(on) {
  try {
    if (window.LudoApp?.setFullscreen) { window.LudoApp.setFullscreen(!!on); return; }
    if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
    if (!on && document.fullscreenElement) await document.exitFullscreen?.();
  } catch { /* not allowed here (e.g. iOS Safari) */ }
}

const EMOTES = ['😀', '😂', '😎', '😡', '😭', '👍', '🔥', '🎲', 'GG'];
const TURN_MS = TURN_SECONDS * 1000;
const secureRand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

/* ======================================================================== */
/* View                                                                     */
/* ======================================================================== */

export class GameView {
  constructor(container, controller, { coins, rules } = {}) {
    this.c = controller;
    this.queue = Promise.resolve();
    this.busy = false;
    this.state = null;
    this.deadline = null;
    this.cards = new Map();
    container.innerHTML = `
      <section class="game">
        <div class="game-bar">
          <button class="btn btn-sm" data-leave>‹ Leave</button>
          <div class="mode"><b data-title></b><small data-sub></small></div>
          <div class="bar-right">
            <div class="pill"><span class="coin"></span><span data-coins>${coins != null ? fmt(coins) : '—'}</span></div>
            <button class="btn btn-sm fs-btn" data-fs type="button" title="Full screen (F11)" aria-label="Toggle full screen">⛶</button>
          </div>
        </div>
        <div class="game-stage">
          <div class="side left"></div>
          <div class="board-wrap"></div>
          <div class="side right"></div>
        </div>
      </section>`;
    this.el = container.firstElementChild;
    this.board = new BoardView(this.el.querySelector('.board-wrap'), (i) => this.onToken(i), rules || 'hard');
    this.el.querySelector('[data-leave]').onclick = () => this.c.requestLeave();
    this.el.querySelector('[data-fs]').onclick = () => setFullscreen(!isFullscreen());
    this.setMeta(controller.meta || {});
    this.raf = requestAnimationFrame(() => this.tick());
    this.keyHandler = (e) => {
      if ((e.code === 'Space' || e.code === 'Enter') && !e.target.closest('input,button')) { e.preventDefault(); this.onRoll(); }
    };
    document.addEventListener('keydown', this.keyHandler);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    document.removeEventListener('keydown', this.keyHandler);
    this.destroyed = true;
  }

  setMeta({ title, sub }) {
    if (title != null) this.el.querySelector('[data-title]').textContent = title;
    if (sub != null) this.el.querySelector('[data-sub]').textContent = sub;
  }

  setCoins(v) { this.el.querySelector('[data-coins]').textContent = fmt(v); }

  isMine(color) { return this.c.myColors.has(color); }

  buildCards(state) {
    const left = this.el.querySelector('.side.left');
    const right = this.el.querySelector('.side.right');
    left.innerHTML = '';
    right.innerHTML = '';
    this.cards.clear();
    // Screen positions follow the board rotation: my colour is bottom-left, then clockwise
    // top-left, top-right, bottom-right. Left column = top-left over bottom-left (me).
    const order = ['red', 'blue', 'yellow', 'green'];
    const mine1 = this.c.myColors.size === 1 ? [...this.c.myColors][0] : 'red';
    const rel = (c) => (order.indexOf(c) - order.indexOf(mine1) + 4) % 4;
    const sideOf = {};
    for (const p of state.players) sideOf[p.color] = rel(p.color) <= 1 ? left : right;
    const slot = { 1: 0, 0: 1, 2: 2, 3: 3 };
    const fixed = ['blue', 'red', 'yellow', 'green'];
    const players = [...state.players].sort((a, b) => slot[rel(a.color)] - slot[rel(b.color)]);
    for (const p of players) {
      const card = document.createElement('div');
      card.className = 'pcard';
      card.dataset.color = p.color;
      card.dataset.pos = ['bl', 'tl', 'tr', 'br'][rel(p.color)];
      card.style.setProperty('--pc', HEX[p.color]);
      const mine = this.isMine(p.color);
      const team = teamById(p.team);
      const label = team ? badgeSvg(team) : p.isBot ? '⚽' : avatarHtml(this.c.avatarFor ? this.c.avatarFor(p) : { id: p.id, av: this.c.avatarOf?.(p.id) || 0, name: p.name });
      if (team) card.classList.add('has-badge');
      card.innerHTML = `
        <div class="pav">
          <svg class="ring" viewBox="0 0 64 64"><circle class="bg" cx="32" cy="32" r="29"/><circle class="fg" cx="32" cy="32" r="29" stroke-dasharray="182.2" stroke-dashoffset="182.2"/></svg>
          <div class="face">${label}</div>
        </div>
        <div style="min-width:0">
          <div class="pname">${esc(p.name)}${mine && this.c.myColors.size === 1 ? ' <span class="gold">(You)</span>' : ''}</div>
          <div class="pmeta"><span data-prog>0%</span><span data-home></span></div>
        </div>
        <span class="secs" hidden></span>
        <div class="dice-slot"></div>`;
      const dice = new Dice(() => this.onRoll());
      dice.setReady(false);
      card.querySelector('.dice-slot').append(dice.el);
      const hint = document.createElement('span');
      hint.className = 'hint';
      card.querySelector('.dice-slot').append(hint);
      sideOf[p.color].append(card);
      this.cards.set(p.color, { card, dice, hint, ring: card.querySelector('.fg'), secs: card.querySelector('.secs') });
    }
    if (this.c.canEmote) {
      const em = document.createElement('div');
      em.className = 'emotes';
      em.innerHTML = EMOTES.map((e) => `<button type="button" data-e="${e}">${e}</button>`).join('')
        + `<button type="button" data-chat aria-label="Chat" title="Chat">💬<i class="chat-badge" hidden></i></button>`
        + `<button type="button" data-snd aria-label="Emoji sounds" title="Emoji sounds">${isMuted() ? '🔇' : '🔊'}</button>`;
      em.onclick = (ev) => {
        if (ev.target.closest('[data-chat]')) { this.c.toggleChat?.(); return; }
        const snd = ev.target.closest('[data-snd]');
        if (snd) { setMuted(!isMuted()); snd.textContent = isMuted() ? '🔇' : '🔊'; unlock(); return; }
        const b = ev.target.closest('[data-e]');
        if (b) { unlock(); this.c.emote(b.dataset.e); }
      };
      right.append(em);
    }
    this.cardKey = [...state.players].sort((a, b) => fixed.indexOf(a.color) - fixed.indexOf(b.color)).map((p) => p.color).join();
  }

  /** Queue an update (state + events); returns a promise resolved after animation. */
  update(u) {
    this.queue = this.queue.then(() => this.process(u)).catch((e) => console.error(e));
    return this.queue;
  }

  async process({ state, events = [], deadline }) {
    if (this.destroyed) return;
    if (!this.state || this.cardKey !== state.players.map((p) => p.color).sort((a, b) => ['blue', 'red', 'yellow', 'green'].indexOf(a) - ['blue', 'red', 'yellow', 'green'].indexOf(b)).join()) {
      this.buildCards(state);
      this.board.setOrientation(this.c.myColors.size === 1 ? [...this.c.myColors][0] : 'red');
      this.board.render(state);
    }
    this.busy = true;
    this.board.clearMovable();
    this.deadline = null;
    for (const ev of events) {
      const card = this.cards.get(ev.color);
      switch (ev.type) {
        case 'roll':
          this.setActive(ev.color, true);
          await card?.dice.roll(ev.value);
          break;
        case 'noMoves': this.board.flash('No moves'); await sleep(650); break;
        case 'threeSixes': this.board.flash('Three 6s — turn lost'); await sleep(900); break;
        case 'move': await this.board.animateMove(ev); break;
        case 'capture': this.board.flash('Captured!'); await this.board.animateCapture(ev); break;
        case 'home': this.board.flash('Home!'); await sleep(300); break;
        case 'auto': if (this.isMine(ev.color)) toast('Time up — auto-played your turn', 'error', 2500); break;
        case 'out': this.board.flash(`${this.nameOf(state, ev.color)} is out`); await sleep(800); break;
        default:
      }
    }
    this.state = state;
    this.deadline = deadline ?? null;
    this.busy = false;
    this.renderState();
  }

  nameOf(state, color) { return state.players.find((p) => p.color === color)?.name || color; }

  setActive(color, rolling = false) {
    for (const [c, x] of this.cards) {
      const on = c === color;
      x.card.classList.toggle('active', on);
      if (!on) { x.hint.textContent = ''; x.secs.hidden = true; x.ring.style.strokeDashoffset = 182.2; }
      if (on && rolling) x.hint.textContent = '';
    }
  }

  renderState() {
    const s = this.state;
    this.board.render(s, []);
    for (const p of s.players) {
      const x = this.cards.get(p.color);
      if (!x) continue;
      x.card.classList.toggle('out', !!p.out);
      x.card.querySelector('[data-prog]').textContent = `${progressPercent(s, p.color)}%`;
      const home = s.tokens[p.color].filter((t) => t === FINISH).length;
      x.card.querySelector('[data-home]').textContent = home ? `🏠 ${home}/4` : '';
    }
    if (s.phase === 'over') { this.setActive(null); return; }
    const cur = currentPlayer(s);
    this.setActive(cur.color);
    const x = this.cards.get(cur.color);
    const mine = this.isMine(cur.color) && !cur.isBot;
    if (s.phase === 'roll') {
      x.dice.setReady(mine);
      x.hint.textContent = mine ? 'Tap to roll' : `${cur.isBot ? 'Thinking' : 'Waiting'}…`;
      x.hint.className = `hint${mine ? ' go' : ''}`;
    } else {
      x.dice.setReady(false);
      if (s.dice) x.dice.show(s.dice);
      const moves = legalMoves(s);
      x.hint.textContent = mine ? 'Pick a token' : '';
      x.hint.className = `hint${mine ? ' go' : ''}`;
      if (mine) this.board.setMovable(s, moves);
    }
  }

  tick() {
    if (this.destroyed) return;
    if (this.state && this.deadline && this.state.phase !== 'over' && !this.busy) {
      const x = this.cards.get(currentPlayer(this.state).color);
      if (x) {
        const left = Math.max(0, this.deadline - Date.now());
        const frac = left / TURN_MS;
        x.ring.style.strokeDashoffset = String(182.2 * (1 - frac));
        const secs = Math.ceil(left / 1000);
        x.secs.hidden = false;
        x.secs.textContent = `${secs}s`;
        const warn = secs <= 5;
        x.secs.classList.toggle('warn', warn);
        x.ring.classList.toggle('warn', warn);
      }
    }
    this.raf = requestAnimationFrame(() => this.tick());
  }

  canAct() {
    if (!this.state || this.busy || this.state.phase === 'over') return false;
    const cur = currentPlayer(this.state);
    return this.isMine(cur.color) && !cur.isBot;
  }

  onRoll() {
    if (!this.canAct() || this.state.phase !== 'roll') return;
    this.cards.get(currentPlayer(this.state).color).dice.setReady(false);
    this.c.roll();
  }

  onToken(i) {
    if (!this.canAct() || this.state.phase !== 'move') return;
    if (!legalMoves(this.state).includes(i)) return;
    this.board.clearMovable();
    this.c.move(i);
  }

  chatBubble(color, text) {
    const x = this.cards.get(color);
    if (!x) return;
    const b = document.createElement('div');
    b.className = 'chat-bubble';
    b.textContent = text.length > 40 ? text.slice(0, 40) + '…' : text;
    x.card.append(b);
    setTimeout(() => b.remove(), 3500);
  }

  emoteFrom(color, e) {
    const x = this.cards.get(color);
    if (!x) return;
    const b = document.createElement('div');
    b.className = 'emote-bubble';
    b.textContent = e;
    x.card.append(b);
    playEmote(e);
    setTimeout(() => b.remove(), 2200);
  }
}

/* ======================================================================== */
/* Result modal                                                             */
/* ======================================================================== */

export function resultModal({ won, title, lines = [], primary, secondary }) {
  playResult(won);
  const m = modal(`<div class="result">
      <div class="trophy">${won ? '🏆' : '🎲'}</div>
      <h2 class="display">${esc(title)}</h2>
      ${lines.map((l) => `<p class="${l.cls || 'muted'}">${esc(l.text)}</p>`).join('')}
      <div class="modal-actions" style="justify-content:center">
        ${secondary ? `<button class="btn" data-sec>${esc(secondary.label)}</button>` : ''}
        ${primary ? `<button class="btn btn-red" data-pri>${esc(primary.label)}</button>` : ''}
      </div></div>`, { dismissible: false });
  m.el.querySelector('[data-pri]')?.addEventListener('click', () => { m.close(); primary.onClick(); });
  m.el.querySelector('[data-sec]')?.addEventListener('click', () => { m.close(); secondary.onClick(); });
  return m;
}

/* ======================================================================== */
/* Offline controller — vs bots or pass & play, fully in the browser        */
/* ======================================================================== */

export class OfflineController {
  /**
   * @param {object} o
   * @param {{name:string,isBot:boolean,color?:string}[]} o.players
   * @param {number} [o.bestOf]
   * @param {string} o.title
   * @param {() => void} o.onExit
   * @param {() => void} [o.onReplay]
   */
  constructor(o) {
    this.o = o;
    this.bestOf = o.bestOf || 1;
    this.wins = {};
    this.gameNo = 0;
    this.myColors = new Set();
    this.canEmote = false;
    this.rules = o.rules === 'normal' ? 'normal' : 'hard';
    this.meta = { title: o.title, sub: `${this.rules === 'normal' ? 'Normal' : 'Hard'} mode` };
    this.o.me = o.me || null;
    this.timer = null;
  }

  /** The signed-in player (first seat) shows their profile photo; computers use their badge. */
  avatarFor(p) {
    const me = this.o.me;
    if (me && p.id === 0 && !p.isBot) return { id: me.id, av: me.avatarV || 0, name: p.name };
    return { id: 0, av: 0, name: p.name };
  }

  mount(container, opts) {
    this.view = new GameView(container, this, opts);
    this.newGame();
  }

  newGame() {
    this.gameNo++;
    this.state = createGame({ players: this.o.players.map((p, i) => ({ ...p, id: i })), rules: this.rules });
    this.myColors = new Set(this.state.players.filter((p) => !p.isBot).map((p) => p.color));
    if (this.bestOf > 1) {
      const human = this.state.players.find((p) => !p.isBot);
      const bot = this.state.players.find((p) => p.isBot);
      this.view.setMeta({ sub: `Game ${this.gameNo} · ${this.wins[human.color] || 0} – ${this.wins[bot.color] || 0}` });
    }
    this.push([]);
  }

  async push(events) {
    clearTimeout(this.timer);
    const over = this.state.phase === 'over';
    const human = !over && !currentPlayer(this.state).isBot;
    const deadline = human ? Date.now() + TURN_MS + 1200 : null;
    await this.view.update({ state: cloneState(this.state), events, deadline });
    if (this.view.destroyed) return;
    if (over) return this.finish();
    const cur = currentPlayer(this.state);
    if (cur.isBot) {
      this.timer = setTimeout(() => this.botStep(), this.state.phase === 'roll' ? 550 : 350);
    } else {
      this.timer = setTimeout(() => this.timeout(), Math.max(0, (this.view.deadline || Date.now()) - Date.now()));
    }
  }

  botStep() {
    if (this.state.phase === 'roll') return this.push(applyRoll(this.state, 1 + Math.floor(secureRand() * 6)));
    if (this.state.phase === 'move') return this.push(applyMove(this.state, chooseAIMove(this.state)));
  }

  timeout() {
    if (this.state.phase === 'over') return;
    const color = currentPlayer(this.state).color;
    let events = autoStep(this.state, secureRand);
    if (this.state.phase === 'move' && currentPlayer(this.state).color === color) events = events.concat(autoStep(this.state, secureRand));
    this.push([{ type: 'auto', color }, ...events]);
  }

  roll() {
    if (this.state.phase !== 'roll' || currentPlayer(this.state).isBot) return;
    this.push(applyHumanRoll(this.state, 1 + Math.floor(secureRand() * 6)));
  }

  move(i) {
    if (this.state.phase !== 'move' || currentPlayer(this.state).isBot) return;
    if (!legalMoves(this.state).includes(i)) return;
    this.push(applyMove(this.state, i));
  }

  emote() {}

  async requestLeave() {
    if (this.state.phase !== 'over' && !(await confirmModal({ title: 'Leave game?', body: 'Your progress in this game will be lost.', ok: 'Leave' }))) return;
    this.destroy();
    this.o.onExit();
  }

  finish() {
    const winner = this.state.players.find((p) => p.color === this.state.winner);
    this.wins[winner.color] = (this.wins[winner.color] || 0) + 1;
    const needed = Math.ceil(this.bestOf / 2);
    const humanWon = !winner.isBot;
    if (this.bestOf > 1 && this.wins[winner.color] < needed) {
      return resultModal({
        won: humanWon,
        title: humanWon ? 'You won this game' : `${winner.name} wins this game`,
        lines: [{ text: `Best of ${this.bestOf} — first to ${needed}` }],
        primary: { label: 'Next game', onClick: () => this.newGame() },
        secondary: { label: 'Quit', onClick: () => { this.destroy(); this.o.onExit(); } },
      });
    }
    const pass = this.myColors.size > 1;
    resultModal({
      won: humanWon,
      title: pass ? `${winner.name} wins!` : humanWon ? 'Victory!' : 'Defeat',
      lines: [{ text: pass ? 'Great game!' : humanWon ? `You beat ${this.state.players.filter((p) => p.isBot).map((p) => p.name).join(', ')}.` : `${winner.name} got all four tokens home first.` }],
      primary: { label: 'Play again', onClick: () => { this.wins = {}; this.gameNo = 0; this.newGame(); } },
      secondary: { label: 'Home', onClick: () => { this.destroy(); this.o.onExit(); } },
    });
  }

  destroy() {
    clearTimeout(this.timer);
    this.view?.destroy();
  }
}

/* ======================================================================== */
/* Online controller — server is authoritative                              */
/* ======================================================================== */

export class OnlineController {
  constructor({ match, me, onExit }) {
    this.me = me;
    this.onExit = onExit;
    this.room = match.room;
    this.rules = match.room.rules === 'hard' ? 'hard' : 'normal';
    this.myColors = new Set(match.you ? [match.you] : []);
    this.canEmote = true;
    this.chat = { log: [], unread: 0, open: false };
    this.meta = this.metaFor(match.room);
    this.first = match;
    this.offs = [];
  }

  avatarOf(id) { return this.room.players.find((p) => p.id === id)?.av || 0; }

  metaFor(room) {
    const series = room.bestOf > 1 ? ` · Game ${room.gameNo}` : '';
    return { title: room.label, sub: `${room.rules === 'hard' ? 'Hard' : 'Normal'} · Stake ${fmt(room.stake)} · Win ${fmt(room.payout)}${series}` };
  }

  mount(container, opts) {
    this.view = new GameView(container, this, opts);
    this.view.update({ state: this.first.state, events: [], deadline: this.first.deadline });
    this.offs.push(
      socket.on('match', (m) => {
        this.room = m.room;
        this.myColors = new Set(m.you ? [m.you] : []);
        this.view.setMeta(this.metaFor(m.room));
        this.view.state = null; // rebuild cards for the new game
        this.view.update({ state: m.state, events: [], deadline: m.deadline });
      }),
      socket.on('state', (m) => this.view.update({ state: m.state, events: m.events, deadline: m.deadline })),
      socket.on('emote', (m) => this.view.emoteFrom(m.color, m.e)),
      socket.on('chat', (m) => this.onChat(m)),
      socket.on('me', (m) => this.view.setCoins(m.me.coins)),
      socket.on('gameOver', (m) => this.view.queue.then(() => {
        const mine = this.myColors.has(m.winner);
        toast(`${mine ? 'You' : m.winnerName} won game ${m.room.gameNo}. Next game starting…`, mine ? 'ok' : 'info', 4500);
      })),
      socket.on('seriesOver', (m) => this.view.queue.then(() => this.showResult(m))),
      socket.on('error', (m) => toast(m.msg, 'error')),
    );
  }

  showResult(m) {
    const won = m.winnerId === this.me.id;
    resultModal({
      won,
      title: won ? 'You won!' : `${m.winnerName} wins`,
      lines: won
        ? [{ text: `+${fmt(m.payout)} coins`, cls: 'payout' }, { text: `+${m.points} season points` }]
        : [{ text: `You lost your ${fmt(m.room.stake)} coin stake. +1 season point for playing.` }],
      primary: { label: 'Back to lobby', onClick: () => { this.destroy(); this.onExit(); } },
    });
  }

  roll() { socket.send({ t: 'roll' }); }
  move(i) { socket.send({ t: 'move', token: i }); }
  emote(e) { socket.send({ t: 'emote', e }); }

  /* ---- Text chat ---- */
  onChat(m) {
    const mine = m.from === this.me.id;
    this.chat.log.push({ name: m.name, text: m.text, color: m.color, mine });
    if (this.chat.log.length > 100) this.chat.log.shift();
    if (this.chat.open) this.renderChat(); else if (!mine) { this.chat.unread++; this.updateBadge(); }
    if (!mine) this.view.chatBubble?.(m.color, m.text);
  }

  updateBadge() {
    document.querySelectorAll('.chat-badge').forEach((b) => { b.hidden = !this.chat.unread; b.textContent = this.chat.unread > 9 ? '9+' : this.chat.unread; });
  }

  toggleChat() {
    if (this.chat.open) return this.closeChat();
    this.chat.open = true;
    this.chat.unread = 0;
    this.updateBadge();
    const el = document.createElement('div');
    el.className = 'chat-sheet';
    el.innerHTML = `<div class="chat-head"><b>Chat</b><button type="button" data-x aria-label="Close">✕</button></div>
      <div class="chat-log"></div>
      <form class="chat-form"><input type="text" maxlength="140" placeholder="Type a message…" autocomplete="off" enterkeyhint="send"><button type="submit">Send</button></form>`;
    el.querySelector('[data-x]').onclick = () => this.closeChat();
    el.querySelector('form').onsubmit = (ev) => {
      ev.preventDefault();
      const inp = el.querySelector('input');
      const text = inp.value.trim();
      if (text) socket.send({ t: 'chat', text });
      inp.value = '';
      inp.focus();
    };
    document.body.append(el);
    this.chatEl = el;
    this.renderChat();
    el.querySelector('input').focus();
  }

  closeChat() {
    this.chat.open = false;
    this.chatEl?.remove();
    this.chatEl = null;
  }

  renderChat() {
    const log = this.chatEl?.querySelector('.chat-log');
    if (!log) return;
    log.innerHTML = this.chat.log.length
      ? this.chat.log.map((m) => `<div class="chat-msg${m.mine ? ' mine' : ''}"><span class="who" style="color:${HEX[m.color] || 'var(--gold)'}">${m.mine ? 'You' : esc(m.name)}</span> ${esc(m.text)}</div>`).join('')
      : '<p class="muted chat-empty">Say hi to your opponent 👋</p>';
    log.scrollTop = log.scrollHeight;
  }

  async requestLeave() {
    if (this.view.state?.phase !== 'over') {
      const ok = await confirmModal({ title: 'Forfeit match?', body: `Leaving now forfeits your ${fmt(this.room.stake)} coin stake.`, ok: 'Forfeit' });
      if (!ok) return;
      socket.send({ t: 'leave' });
      // In 3–4 player games the match continues without you.
      if (this.room.players.length > 2) { this.destroy(); this.onExit(); }
      return;
    }
    this.destroy();
    this.onExit();
  }

  destroy() {
    this.chatEl?.remove();
    this.offs.forEach((off) => off());
    this.view?.destroy();
  }
}
