import { api } from './api.js';
import { socket } from './socket.js';
import { esc, $, fmt, toast, modal, confirmModal, countdown } from './ui.js';
import { loginScreen, registerScreen, verifyScreen, forgotScreen } from './auth.js';
import { OfflineController, OnlineController, setFullscreen } from './game.js';
import { pickTeams } from './teams.js';

const app = document.getElementById('app');

const ctx = {
  user: null,
  config: null,
  presence: { online: 0, playing: 0, players: [] },
  pending: null,
  queued: null,
  cleanup: null,
  route: null,
  go(route) { if (location.hash !== `#/${route}`) location.hash = `#/${route}`; else render(); },
  loggedIn(user) { ctx.user = user; startRealtime(); ctx.go('home'); },
};

/* ------------------------------------------------------------------ */
/* Theme                                                               */
/* ------------------------------------------------------------------ */
const THEMES = [
  { id: 'matatu', name: 'Matatu Red', sw: ['#111', '#1b1b1b', '#e3262f', '#f5b82e'] },
  { id: 'midnight', name: 'Midnight Blue', sw: ['#0b0f1a', '#131b2e', '#3b82f6', '#f5b82e'] },
  { id: 'emerald', name: 'Emerald', sw: ['#0b1210', '#13201c', '#10b981', '#f5b82e'] },
  { id: 'royal', name: 'Royal Purple', sw: ['#120d18', '#1e1629', '#a855f7', '#f5b82e'] },
];
function applyTheme(id) {
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem('ll_theme', id); } catch { /* storage unavailable */ }
}
try { applyTheme(localStorage.getItem('ll_theme') || 'matatu'); } catch { applyTheme('matatu'); }

/* ------------------------------------------------------------------ */
/* Ticker                                                              */
/* ------------------------------------------------------------------ */
const tickerItems = [];
function pushTicker(text) {
  tickerItems.push(text);
  if (tickerItems.length > 6) tickerItems.shift();
  const bar = document.getElementById('ticker');
  document.getElementById('ticker-text').textContent = tickerItems.slice().reverse().join('     •     ');
  bar.hidden = false;
  document.body.classList.add('has-ticker');
}

/* ------------------------------------------------------------------ */
/* Realtime                                                            */
/* ------------------------------------------------------------------ */
let realtimeStarted = false;
function startRealtime() {
  socket.connect();
  if (realtimeStarted) return;
  realtimeStarted = true;
  socket.on('hello', (m) => {
    ctx.user = m.me;
    ctx.presence = m.presence;
    m.ticker.forEach((t) => pushTicker(t.text));
    if (!m.ticker.length) pushTicker(`Season ends ${new Date(m.season.endsAt).toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit' })} — climb the standings for UGX prizes!`);
    refreshChrome();
  });
  socket.on('me', (m) => { ctx.user = m.me; refreshChrome(); });
  socket.on('presence', (m) => { ctx.presence = m; refreshChrome(); });
  socket.on('ticker', (m) => pushTicker(m.item.text));
  socket.on('queued', (m) => { ctx.queued = m; refreshChrome(); });
  socket.on('unqueued', () => { ctx.queued = null; refreshChrome(); });
  socket.on('error', (m) => { if (ctx.route !== 'game') toast(m.msg, 'error'); });
  socket.on('challengeIn', showChallenge);
  socket.on('challengeOut', (m) => toast(`Challenge sent to ${m.to.username} — waiting for reply…`));
  socket.on('challengeClosed', (m) => {
    challengeModal?.close();
    if (m.reason === 'declined') toast('Challenge declined', 'error');
    if (m.reason === 'expired') toast('Challenge expired');
  });
  socket.on('match', (m) => {
    ctx.queued = null;
    if (ctx.route === 'game' && ctx.activeGame instanceof OnlineController) return; // handled by controller
    challengeModal?.close();
    openOnlineGame(m);
  });
}

let challengeModal = null;
function showChallenge(m) {
  if (ctx.route === 'game') { socket.send({ t: 'challengeReply', id: m.id, accept: false }); return; }
  challengeModal?.close();
  challengeModal = modal(`<h2>Challenge!</h2>
    <p><b class="gold">${esc(m.from.username)}</b> challenges you to <b>${esc(m.label)}</b> for <b>${fmt(m.stake)}</b> coins.</p>
    <p class="muted" data-left>Expires in 30s</p>
    <div class="modal-actions"><button class="btn" data-no>Decline</button><button class="btn btn-red" data-yes>Accept</button></div>`,
  { onClose: () => { clearInterval(t); challengeModal = null; } });
  const end = Date.now() + 30_000;
  const t = setInterval(() => {
    const el = challengeModal?.el.querySelector('[data-left]');
    if (el) el.textContent = `Expires in ${Math.max(0, Math.ceil((end - Date.now()) / 1000))}s`;
  }, 500);
  challengeModal.el.querySelector('[data-yes]').onclick = () => { socket.send({ t: 'challengeReply', id: m.id, accept: true }); challengeModal.close(); };
  challengeModal.el.querySelector('[data-no]').onclick = () => { socket.send({ t: 'challengeReply', id: m.id, accept: false }); challengeModal.close(); };
}

let chromeRefreshers = [];
function refreshChrome() { chromeRefreshers.forEach((f) => f()); }

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */
/* ------------------------------------------------------------------ */
const topbar = () => `
  <header class="topbar">
    <div class="brand"><h1>Ludo League</h1><small>Online board game</small></div>
    <button class="whoami" data-profile aria-label="Account"><b>${esc(ctx.user.username)}</b><small>Ranked account</small></button>
  </header>`;

function wireTopbar() {
  $('[data-profile]', app)?.addEventListener('click', profileModal);
}

/* ------------------------------------------------------------------ */
/* Home (Matatu League layout)                                         */
/* ------------------------------------------------------------------ */
function homeScreen() {
  const ends = ctx.config.season.endsAt;
  app.innerHTML = `${topbar()}
    <section class="home-grid">
      <div class="card panel is-button" data-online role="button" tabindex="0">
        <span class="art">🎲</span>
        <span class="tag tag-live">Live &nbsp; Multi player</span>
        <h2>Play Online</h2>
        <p>Real players — live coin stakes</p>
        <div class="card-foot">
          <div><div class="muted" style="font-size:13px;letter-spacing:.08em">SEASON ENDS IN</div>
            <div class="countdown" data-countdown>${countdown(ends - Date.now())}</div>
            <div class="muted" style="font-size:13px">ENDS ${esc(new Date(ends).toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' }).toUpperCase())} EAT</div></div>
          <button class="btn btn-red" data-online>Play now</button>
        </div>
      </div>
      <div class="card panel edge-purple">
        <span class="art">🏆</span>
        <span class="tag tag-team">Online &nbsp; Team</span>
        <h2>Team Cups</h2>
        <p>Fund a prize, invite your team</p>
        <div class="card-foot" style="display:grid;grid-template-columns:1fr 1fr">
          <button class="btn btn-red btn-hatch" data-soon="Team Cups">Create</button>
          <button class="btn btn-teal btn-hatch" data-soon="Team Cups">Join</button>
        </div>
      </div>
    </section>
    <section class="home-offline">
      <button class="card panel edge-gold is-button" data-offline="quick"><span class="tag tag-off">Offline</span><h3>Quick Play</h3><p>One game vs the computer</p></button>
      <button class="card panel edge-gold is-button" data-offline="battle"><span class="tag tag-off">Offline</span><h3>Battle AI</h3><p>Best-of-3 vs the computer</p></button>
      <button class="card panel edge-gold is-button" data-offline="party"><span class="tag tag-off">Offline</span><h3>4-Player AI</h3><p>You vs three computers</p></button>
      <button class="card panel edge-gold is-button" data-offline="pass"><span class="tag tag-off">Offline</span><h3>Pass &amp; Play</h3><p>2–4 friends, one device</p></button>
    </section>
    <nav class="bottom-nav">
      <button class="btn" data-modal="rules">Rules</button>
      <button class="btn" data-modal="coins">Buy coins/withdraw</button>
      <button class="btn" data-modal="earn">Earn free coins</button>
      <button class="btn" data-modal="theme">Theme</button>
      <button class="btn" data-modal="contact">Contact</button>
      <button class="btn" data-modal="profile">Account</button>
    </nav>`;
  wireTopbar();
  app.querySelectorAll('[data-online]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); ctx.go('online'); }));
  app.querySelectorAll('[data-soon]').forEach((b) => { b.onclick = () => toast(`${b.dataset.soon} are coming soon`); });
  app.querySelectorAll('[data-offline]').forEach((b) => { b.onclick = () => startOffline(b.dataset.offline); });
  app.querySelectorAll('[data-modal]').forEach((b) => { b.onclick = () => MODALS[b.dataset.modal](); });
  const cd = $('[data-countdown]', app);
  const iv = setInterval(() => { cd.textContent = countdown(ends - Date.now()); }, 1000);
  return () => clearInterval(iv);
}

/* ------------------------------------------------------------------ */
/* Offline guest mode (server unreachable — e.g. the Android app       */
/* without internet). Games vs the computer still work.                */
/* ------------------------------------------------------------------ */
const OFFLINE_CONFIG = {
  appName: 'Ludo League', stakes: [200, 500, 1000, 2000], turnSeconds: 20, houseFeePercent: 10,
  season: { id: 'offline', endsAt: Date.now() }, prizes: [], devMode: false,
};

function enterOfflineMode() {
  ctx.offline = true;
  ctx.config = ctx.config || OFFLINE_CONFIG;
  ctx.user = { username: 'Guest', coins: null, offline: true };
}

function offlineHomeScreen() {
  app.innerHTML = `
    <header class="topbar">
      <div class="brand"><h1>Ludo League</h1><small>Online board game</small></div>
      <div class="whoami"><b>Guest</b><small>Offline</small></div>
    </header>
    <section class="home-grid">
      <div class="card panel">
        <span class="art">📡</span>
        <span class="tag tag-live">Offline</span>
        <h2>Play Online</h2>
        <p>Can't reach the Ludo League server. Check your internet connection to log in and play real players.</p>
        <div class="card-foot"><span></span><button class="btn btn-red" data-retry>Retry</button></div>
      </div>
      <div class="card panel edge-purple">
        <span class="art">⚽</span>
        <span class="tag tag-team">Offline</span>
        <h2>Practice</h2>
        <p>Sharpen your game against the computer while you're offline.</p>
      </div>
    </section>
    <section class="home-offline">
      <button class="card panel edge-gold is-button" data-offline="quick"><span class="tag tag-off">Offline</span><h3>Quick Play</h3><p>One game vs the computer</p></button>
      <button class="card panel edge-gold is-button" data-offline="battle"><span class="tag tag-off">Offline</span><h3>Battle AI</h3><p>Best-of-3 vs the computer</p></button>
      <button class="card panel edge-gold is-button" data-offline="party"><span class="tag tag-off">Offline</span><h3>4-Player AI</h3><p>You vs three computers</p></button>
      <button class="card panel edge-gold is-button" data-offline="pass"><span class="tag tag-off">Offline</span><h3>Pass &amp; Play</h3><p>2–4 friends, one device</p></button>
    </section>
    <nav class="bottom-nav">
      <button class="btn" data-modal="rules">Rules</button>
      <button class="btn" data-modal="theme">Theme</button>
      <button class="btn" data-retry>Go online</button>
      ${window.LudoApp ? '<button class="btn" data-server>Server settings</button>' : ''}
    </nav>`;
  app.querySelectorAll('[data-retry]').forEach((b) => {
    b.onclick = () => {
      if (window.LudoApp) {
        if (!window.LudoApp.serverUrl()) return openServerSettings();
        return window.LudoApp.reconnect();
      }
      location.hash = '';
      location.reload();
    };
  });
  $('[data-server]', app)?.addEventListener('click', openServerSettings);
  app.querySelectorAll('[data-offline]').forEach((b) => { b.onclick = () => startOffline(b.dataset.offline); });
  app.querySelectorAll('[data-modal]').forEach((b) => { b.onclick = () => MODALS[b.dataset.modal](); });
  return null;
}

/** Server address dialog for the app shells (Android uses its native dialog). */
function openServerSettings() {
  const shell = window.LudoApp;
  if (!shell) return;
  if (!shell.setServerUrl) return shell.openSettings();
  const m = modal(`<h2>Server address</h2>
    <p class="muted">Enter the address of your Ludo League server to log in and play online.</p>
    <form data-f class="field"><input name="url" type="url" inputmode="url" placeholder="https://your-ludo-league-server.com" value="${esc(shell.serverUrl() || '')}">
    <div class="modal-actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn btn-red">Save</button></div></form>`);
  $('[data-f]', m.el).onsubmit = (e) => {
    e.preventDefault();
    let v = e.target.url.value.trim();
    if (v && !/^https?:\/\//i.test(v)) v = `https://${v}`;
    m.close();
    shell.setServerUrl(v);
  };
}

/* ------------------------------------------------------------------ */
/* Online lobby                                                        */
/* ------------------------------------------------------------------ */
function lobbyScreen() {
  let stake = ctx.config.stakes[0];
  let tab = 'quick';
  let board = null;
  const prizes = ctx.config.prizes;
  app.innerHTML = `
    <section class="lobby">
      <div class="lobby-col col-left">
        <div class="panel">
          <div class="ptitle"><span>Standings</span><span class="gold" data-mypos></span></div>
          <table class="table"><thead><tr><th>Position</th><th>Player</th><th class="num">Points</th></tr></thead><tbody data-around><tr><td colspan="3" class="empty">Loading…</td></tr></tbody></table>
        </div>
        <div class="chain"></div>
        <div class="panel">
          <div class="ptitle"><span>Season bonuses</span><span class="gold" data-cd></span></div>
          <table class="table prize"><thead><tr><th>Rank</th><th class="num">Prize (UGX)</th></tr></thead>
          <tbody>${prizes.map((p) => `<tr class="prize-row"><td>${esc(p.rank)}</td><td class="num">${fmt(p.prize)}</td></tr>`).join('')}</tbody></table>
        </div>
        <p class="muted" style="text-align:center;margin:0;font-size:14px">Get more points to rank high</p>
        <button class="btn btn-block" data-back>Back to lobby</button>
      </div>

      <div class="lobby-col col-mid">
        <div class="panel">
          <div class="tabs"><button class="tab active" data-tab="quick">Quick Play</button><button class="tab" data-tab="grounds">Battle Grounds</button></div>
          <div data-tabbody></div>
        </div>
      </div>

      <div class="lobby-col col-right">
        <div class="panel profile">
          <div class="avatar">${esc(ctx.user.username[0].toUpperCase())}</div>
          <div><div class="uname">${esc(ctx.user.username)}</div><div class="muted" style="font-size:13px">${esc(ctx.user.network)} · ${esc(ctx.user.phone)}</div></div>
          <div class="stat-grid">
            <div class="stat"><span class="lbl">BAL.</span><b data-bal></b></div>
            <div class="stat"><span class="lbl">PTS.</span><b data-pts></b></div>
            <div class="stat wide"><span class="lbl green">SAVINGS BAL</span><span style="display:flex;gap:8px;align-items:center"><b data-sav></b><button class="icon-btn" style="width:28px;height:28px" data-modal="coins" aria-label="Savings">+</button></span></div>
          </div>
        </div>
        <button class="btn btn-red btn-block btn-hatch" data-modal="coins">Buy coins/withdraw</button>
        <div class="panel">
          <div class="mode-row"><span class="ico">⚔️</span><div><b>Battle</b><small>Best of 3 <em>500</em></small></div><button class="btn btn-red btn-sm" data-queue="battle" data-stake="500">Play</button></div>
          <div class="mode-row"><span class="ico">🆚</span><div><b>Knockout</b><small>1st home wins <em>1,000</em></small></div><button class="btn btn-red btn-sm" data-queue="knockout" data-stake="1000">Play</button></div>
          <div class="mode-row"><span class="ico">👥</span><div><b>Party</b><small>4 players <em>200</em></small></div><button class="btn btn-red btn-sm" data-queue="party" data-stake="200">Play</button></div>
        </div>
        <div class="panel tourney"><b>🏆 Tournaments</b><span class="badge-soon">Soon</span></div>
      </div>
    </section>`;

  const body = $('[data-tabbody]', app);
  const renderTab = () => {
    app.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    if (tab === 'quick') {
      const others = ctx.presence.players.filter((p) => p.id !== ctx.user.id);
      body.innerHTML = `
        <div class="stakes">${ctx.config.stakes.map((s) => `<button class="stake ${s === stake ? 'active' : ''}" data-stake-pick="${s}"><span class="coin"></span>${fmt(s)}</button>`).join('')}</div>
        <div class="players">${others.length ? others.map((p) => `
          <button class="player-row" data-challenge="${p.id}" data-name="${esc(p.username)}" ${p.status !== 'free' ? 'disabled' : ''}>
            <span>${esc(p.username)}</span>
            <span class="${p.status === 'free' ? 'free' : 'busy'}">${p.status === 'free' ? 'FREE' : p.status === 'playing' ? 'PLAYING' : 'SEARCHING'}</span>
          </button>`).join('') : '<div class="empty">No other players online right now.<br>Tap <b>Find match</b> and we\'ll pair you as soon as someone joins.</div>'}</div>
        ${ctx.queued ? `<div class="searching"><span class="spinner"></span><span>Searching ${esc(ctx.queued.mode)} · ${fmt(ctx.queued.stake)} coins (${ctx.queued.waiting}/${ctx.queued.size})…</span><button class="btn btn-sm" style="margin-left:auto" data-cancel>Cancel</button></div>` : ''}
        <div class="players-foot">
          <button class="btn btn-red" data-queue="quick" ${ctx.queued ? 'disabled' : ''}>Find match · ${fmt(stake)}</button>
          <span style="display:flex;gap:8px"><span class="chip chip-green"><span class="dot"></span>${fmt(ctx.presence.online)} ONLINE</span><span class="chip chip-red"><span class="dot"></span>${fmt(ctx.presence.playing)} PLAYING</span></span>
        </div>`;
    } else {
      const rows = board?.top || [];
      body.innerHTML = `<div class="players"><table class="table"><thead><tr><th>#</th><th>Player</th><th class="num">Wins</th><th class="num">Points</th></tr></thead><tbody>
        ${rows.length ? rows.map((r) => `<tr class="${r.id === ctx.user.id ? 'me' : ''}"><td>${r.rank}</td><td>${esc(r.username)}</td><td class="num">${r.wins}</td><td class="num">${fmt(r.points)}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">No ranked players yet this season.</td></tr>'}
        </tbody></table></div>`;
    }
  };

  const renderSide = () => {
    $('[data-bal]', app).textContent = fmt(ctx.user.coins);
    $('[data-pts]', app).textContent = fmt(board?.me?.points ?? 0);
    $('[data-sav]', app).textContent = fmt(ctx.user.savings);
    if (board) {
      $('[data-mypos]', app).textContent = board.me ? `YOUR POSITION #${board.me.rank}` : '';
      $('[data-around]', app).innerHTML = board.around.map((r) => `<tr class="${r.id === ctx.user.id ? 'me' : ''}"><td>#${r.rank}</td><td>${r.id === ctx.user.id ? 'YOU' : esc(r.username.toUpperCase())}</td><td class="num">${fmt(r.points)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">—</td></tr>';
    }
  };

  const loadBoard = () => api.get('/api/leaderboard').then((b) => { board = b; renderSide(); if (tab === 'grounds') renderTab(); }).catch(() => {});
  loadBoard();
  renderTab();
  renderSide();

  app.addEventListener('click', onClick);
  function onClick(e) {
    const t = e.target.closest('button');
    if (!t || !app.contains(t)) return;
    if (t.dataset.tab) { tab = t.dataset.tab; renderTab(); }
    else if (t.dataset.stakePick) { stake = Number(t.dataset.stakePick); renderTab(); }
    else if (t.dataset.queue) {
      const s = Number(t.dataset.stake || stake);
      if (ctx.user.coins < s) return toast(`You need ${fmt(s)} coins — claim free coins or buy more`, 'error');
      socket.send({ t: 'queue', mode: t.dataset.queue, stake: s });
    } else if (t.hasAttribute('data-cancel')) socket.send({ t: 'cancelQueue' });
    else if (t.dataset.challenge) challengePlayer(Number(t.dataset.challenge), t.dataset.name, stake);
    else if (t.hasAttribute('data-back')) ctx.go('home');
    else if (t.dataset.modal) MODALS[t.dataset.modal]();
  }

  const cd = $('[data-cd]', app);
  const tickCd = () => { cd.textContent = `${countdown(ctx.config.season.endsAt - Date.now())} LEFT`; };
  tickCd();
  const iv = setInterval(tickCd, 1000);
  const boardIv = setInterval(loadBoard, 30_000);
  const refresher = () => { if (ctx.route === 'online') { renderSide(); if (tab === 'quick') renderTab(); } };
  chromeRefreshers.push(refresher);
  return () => {
    clearInterval(iv); clearInterval(boardIv);
    app.removeEventListener('click', onClick);
    chromeRefreshers = chromeRefreshers.filter((f) => f !== refresher);
  };
}

function challengePlayer(id, name, stake) {
  const m = modal(`<h2>Challenge ${esc(name)}</h2>
    <p class="muted">Stake <b class="gold">${fmt(stake)}</b> coins each. Winner takes ${fmt(Math.floor(stake * 2 * (1 - ctx.config.houseFeePercent / 100)))}.</p>
    <div class="modal-actions"><button class="btn" data-mode="battle">Battle (best of 3)</button><button class="btn btn-red" data-mode="quick">Quick Play</button></div>`);
  m.el.querySelectorAll('[data-mode]').forEach((b) => {
    b.onclick = () => { socket.send({ t: 'challenge', to: id, stake, mode: b.dataset.mode }); m.close(); };
  });
}

/* ------------------------------------------------------------------ */
/* Games                                                               */
/* ------------------------------------------------------------------ */
function mountGame(controller) {
  ctx.cleanup?.();
  ctx.cleanup = null;
  ctx.route = 'game';
  ctx.activeGame = controller;
  if (location.hash !== '#/game') history.replaceState(null, '', '#/game');
  document.body.classList.add('in-game');
  if (!window.LudoApp && matchMedia('(pointer: coarse)').matches) setFullscreen(true); // phones in a browser: board fills the screen
  controller.mount(app, { coins: ctx.user?.coins });
  ctx.cleanup = () => { controller.destroy(); ctx.activeGame = null; document.body.classList.remove('in-game'); };
}

function startOffline(kind) {
  const me = ctx.user.username;
  const exit = () => ctx.go('home');
  if (kind === 'pass') {
    const m = modal(`<h2>Pass &amp; Play</h2><p class="muted">How many players on this device?</p>
      <div class="modal-actions" style="justify-content:center">${[2, 3, 4].map((n) => `<button class="btn btn-red" data-n="${n}">${n} players</button>`).join('')}</div>`);
    m.el.querySelectorAll('[data-n]').forEach((b) => {
      b.onclick = () => {
        m.close();
        const n = Number(b.dataset.n);
        const names = [me, 'Player 2', 'Player 3', 'Player 4'].slice(0, n);
        mountGame(new OfflineController({ title: 'Pass & Play', players: names.map((name) => ({ name, isBot: false })), onExit: exit }));
      };
    });
    return;
  }
  const bots = pickTeams(3).map((t) => ({ name: t.name, team: t.id, isBot: true }));
  const cfg = {
    quick: { title: 'Quick Play', players: [{ name: me }, bots[0]] },
    battle: { title: 'Battle AI', bestOf: 3, players: [{ name: me }, bots[0]] },
    party: { title: '4-Player AI', players: [{ name: me }, ...bots] },
  }[kind];
  mountGame(new OfflineController({ ...cfg, onExit: exit }));
}

function openOnlineGame(match) {
  mountGame(new OnlineController({ match, me: ctx.user, onExit: () => ctx.go('online') }));
}

/* ------------------------------------------------------------------ */
/* Modals                                                              */
/* ------------------------------------------------------------------ */
const MODALS = {
  rules() {
    modal(`<h2>Rules</h2><div class="rules">
      <h4>Goal</h4><p>Be the first to move all four tokens from your yard, around the board and into the centre.</p>
      <h4>Turns</h4><ul>
        <li>You have <b>20 seconds</b> per turn. If time runs out, your turn is auto-played. Three timeouts in a row forfeit an online match.</li>
        <li>Roll a <b>6</b> to bring a token out onto your start square.</li>
        <li>Rolling a 6, capturing a token, or getting a token home earns another roll.</li>
        <li>Three 6s in a row — you lose the turn.</li></ul>
      <h4>Capturing</h4><ul>
        <li>Land exactly on an opponent to send it back to their yard.</li>
        <li>Start squares and ★ star squares are safe — no captures there.</li></ul>
      <h4>Finishing</h4><p>You need the exact number to reach home.</p>
      <h4>Online play</h4><ul>
        <li>Each player stakes coins. The winner takes the pot minus a ${ctx.config.houseFeePercent}% house fee.</li>
        <li><b>Quick Play</b>: one game. <b>Battle</b>: best of 3. <b>Knockout</b>: the first player to get one token home wins. <b>Party</b>: four players, winner takes all.</li>
        <li>Wins earn season points (10 + stake/100). Losses still earn 1 point.</li>
        <li>Seasons end every Wednesday at 12:00 PM EAT. Top 50 share the season bonuses.</li></ul>
      </div>`);
  },

  coins() {
    let type = 'deposit';
    const m = modal(`<h2>Coins</h2>
      <p class="muted">Balance <b class="gold">${fmt(ctx.user.coins)}</b> · Savings <b class="gold">${fmt(ctx.user.savings)}</b></p>
      <div class="seg"><button class="active" data-type="deposit">Buy coins</button><button data-type="withdraw">Withdraw</button></div>
      <form data-req novalidate>
        <div class="field"><label>Amount (UGX = coins)</label><input class="input" name="amount" type="number" min="500" step="100" placeholder="e.g. 5000" required></div>
        <div class="field"><label>Mobile money number (MTN MoMo / Airtel Money)</label><input class="input" name="phone" type="tel" value="${esc(ctx.user.phone)}"></div>
        <button class="btn btn-red btn-block" type="submit" data-submit>Request deposit</button>
        <p class="muted" style="font-size:13px">Requests are processed by the Ludo League team. Withdrawals hold the coins until paid out.</p>
      </form>
      <h4 class="display" style="font-size:24px;margin:16px 0 6px">Savings</h4>
      <p class="muted" style="font-size:14px;margin-top:0">Coins in savings can't be staked — keep some aside.</p>
      <form data-sav style="display:grid;grid-template-columns:1fr auto auto;gap:8px">
        <input class="input" name="amount" type="number" min="1" placeholder="Amount">
        <button class="btn btn-sm" data-dir="in" type="submit">Save</button>
        <button class="btn btn-sm" data-dir="out" type="button">Unsave</button>
      </form>
      <div class="tx-list" data-tx><div class="muted">Loading history…</div></div>`);
    const el = m.el;
    el.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => {
        type = b.dataset.type;
        el.querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('active', x === b));
        el.querySelector('[data-submit]').textContent = type === 'deposit' ? 'Request deposit' : 'Request withdrawal';
      };
    });
    el.querySelector('[data-req]').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api.post('/api/coins/request', { type, amount: Number(f.amount), phone: f.phone });
        ctx.user = r.user; refreshChrome(); toast(r.message, 'ok', 5000); m.close();
      } catch (err) { toast(err.message, 'error'); }
    };
    const sav = el.querySelector('[data-sav]');
    const doSave = async (direction) => {
      try {
        const r = await api.post('/api/coins/savings', { amount: Number(sav.amount.value), direction });
        ctx.user = r.user; refreshChrome(); toast('Savings updated', 'ok'); m.close();
      } catch (err) { toast(err.message, 'error'); }
    };
    sav.onsubmit = (e) => { e.preventDefault(); doSave('in'); };
    sav.querySelector('[data-dir="out"]').onclick = () => doSave('out');
    api.get('/api/coins/transactions').then(({ transactions }) => {
      el.querySelector('[data-tx]').innerHTML = transactions.length
        ? transactions.map((t) => `<div><span>${esc(t.note || t.type)} <span class="muted">· ${esc(t.status)}</span></span><b>${fmt(t.amount)}</b></div>`).join('')
        : '<div class="muted">No transactions yet</div>';
    }).catch(() => {});
  },

  earn() {
    const last = ctx.user.lastDailyClaim ? Date.parse(`${ctx.user.lastDailyClaim}Z`) : 0;
    const next = last + 86_400_000;
    const ready = Date.now() >= next;
    const m = modal(`<h2>Earn free coins</h2>
      <p class="muted">Claim free coins every 24 hours. Win online matches to earn more and climb the season standings.</p>
      <div class="panel" style="padding:16px;text-align:center;margin-top:10px">
        <div style="font-size:48px">🎁</div>
        <div class="display" style="font-size:34px">Daily bonus</div>
        <p class="muted" data-wait>${ready ? 'Ready to claim!' : `Next claim in ${countdown(next - Date.now())}`}</p>
        <button class="btn btn-red" data-claim ${ready ? '' : 'disabled'}>Claim coins</button>
      </div>`);
    m.el.querySelector('[data-claim]').onclick = async () => {
      try {
        const r = await api.post('/api/coins/daily');
        ctx.user = r.user; refreshChrome(); toast(`+${fmt(r.amount)} coins!`, 'ok'); m.close();
      } catch (err) { toast(err.message, 'error'); }
    };
  },

  theme() {
    const cur = document.documentElement.dataset.theme;
    const m = modal(`<h2>Theme</h2><div class="theme-grid">${THEMES.map((t) => `
      <button class="theme-opt ${t.id === cur ? 'active' : ''}" data-theme-id="${t.id}"><b>${t.name}</b>
      <div class="sw">${t.sw.map((c) => `<i style="background:${c}"></i>`).join('')}</div></button>`).join('')}</div>`);
    m.el.querySelectorAll('[data-theme-id]').forEach((b) => {
      b.onclick = () => {
        applyTheme(b.dataset.themeId);
        m.el.querySelectorAll('.theme-opt').forEach((x) => x.classList.toggle('active', x === b));
      };
    });
  },

  contact() {
    modal(`<h2>Contact</h2><div class="rules">
      <p>Need help with your account, coins or a match?</p>
      <ul><li>Email: <a href="mailto:support@ludoleague.ug">support@ludoleague.ug</a></li>
      <li>WhatsApp / Call: <a href="tel:+256700000000">+256 700 000 000</a></li>
      <li>Hours: Mon–Sat, 8:00 AM – 8:00 PM EAT</li></ul>
      <p class="muted">Include your username (<b>${esc(ctx.user.username)}</b>) so we can help faster.</p></div>`);
  },

  profile: () => profileModal(),
};

function profileModal() {
  const u = ctx.user;
  const m = modal(`<h2>${esc(u.username)}</h2>
    <div class="stat-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:10px 0">
      <div class="stat"><span class="lbl">Coins</span><b>${fmt(u.coins)}</b></div>
      <div class="stat"><span class="lbl">Points</span><b>${fmt(u.points)}</b></div>
      <div class="stat"><span class="lbl">Wins</span><b>${fmt(u.wins)}</b></div>
      <div class="stat"><span class="lbl">Games</span><b>${fmt(u.games)}</b></div>
      <div class="stat wide"><span class="lbl">Email</span><span>${esc(u.email)} ✓</span></div>
      <div class="stat wide"><span class="lbl">Phone</span><span><span class="net-badge net-${esc(u.network)}">${esc(u.network)}</span> ${esc(u.phone)} ✓</span></div>
    </div>
    <div class="modal-actions"><button class="btn btn-red" data-logout>Log out</button></div>`);
  m.el.querySelector('[data-logout]').onclick = async () => {
    if (!(await confirmModal({ title: 'Log out?', body: 'You can log back in with your username, phone and password.', ok: 'Log out' }))) return;
    await api.post('/api/auth/logout').catch(() => {});
    socket.disconnect();
    ctx.user = null;
    m.close();
    ctx.go('login');
  };
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */
const PUBLIC_ROUTES = { login: loginScreen, register: registerScreen, verify: verifyScreen, forgot: forgotScreen };
const PRIVATE_ROUTES = { home: homeScreen, online: lobbyScreen };

function render() {
  let route = location.hash.replace(/^#\/?/, '') || (ctx.user ? 'home' : 'login');
  if (route === 'game' && ctx.route === 'game' && ctx.activeGame) return; // already in game
  ctx.cleanup?.();
  ctx.cleanup = null;
  if (route === 'game') route = 'home'; // refresh during an offline game
  if (ctx.offline) {
    ctx.route = 'home';
    if (location.hash !== '#/home') history.replaceState(null, '', '#/home');
    ctx.cleanup = offlineHomeScreen();
    return;
  }
  if (!ctx.user && !PUBLIC_ROUTES[route]) route = 'login';
  if (ctx.user && PUBLIC_ROUTES[route]) route = 'home';
  ctx.route = route;
  if (location.hash !== `#/${route}`) history.replaceState(null, '', `#/${route}`);
  window.scrollTo(0, 0);
  const screen = PUBLIC_ROUTES[route] || PRIVATE_ROUTES[route];
  ctx.cleanup = screen(app, ctx) || null;
}

window.addEventListener('hashchange', render);

/** Android Back button (called by the app shell). Returns true when handled. */
window.__llBack = () => {
  const close = document.querySelector('#modal-root .modal-backdrop:last-child [data-close]');
  if (close) { close.click(); return true; }
  if (document.querySelector('#modal-root .modal-backdrop')) return true; // non-dismissible dialog
  if (ctx.route === 'game' && ctx.activeGame) { ctx.activeGame.requestLeave(); return true; }
  if (ctx.route && !['home', 'login'].includes(ctx.route)) { ctx.go(ctx.user ? 'home' : 'login'); return true; }
  return false;
};

(async function boot() {
  app.innerHTML = '<div style="min-height:100dvh;display:grid;place-items:center"><span class="spinner"></span></div>';
  try {
    ctx.config = await api.get('/api/config');
  } catch {
    enterOfflineMode();
    render();
    return;
  }
  try {
    const { user } = await api.get('/api/me');
    ctx.user = user;
    startRealtime();
  } catch { /* not logged in */ }
  render();
})();
