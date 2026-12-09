import { api } from './api.js';
import { socket } from './socket.js';
import { bio } from './bio.js';
import * as perms from './perms.js';
import { esc, $, fmt, toast, modal, confirmModal, countdown, avatarHtml } from './ui.js';
import { loginScreen, registerScreen, verifyScreen, forgotScreen } from './auth.js';
import { OfflineController, OnlineController, setFullscreen } from './game.js';
import { pickTeams } from './teams.js';
import { chatsScreen, chatScreen } from './chats.js';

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
  loggedIn(user) { ctx.user = user; ctx.serverDown = false; cacheUser(user); startRealtime(); ctx.go('home'); },
  retryServer: () => retryServer(),
  unread: 0,
  setUnread(n) { ctx.unread = Math.max(0, n | 0); paintBadges(); },
  async refreshUnread() { try { ctx.setUnread((await api.get('/api/chats')).unread); } catch { /* offline */ } },
};

function paintBadges() {
  document.querySelectorAll('.nav-badge').forEach((b) => { b.hidden = !ctx.unread; b.textContent = ctx.unread > 99 ? '99+' : ctx.unread; });
}

/* Last signed-in user, remembered so the offline home can greet them by name. */
const LAST_USER_KEY = 'll_last_user';
function cacheUser(u) {
  if (!u?.username) return;
  try { localStorage.setItem(LAST_USER_KEY, JSON.stringify({ username: u.username, fullName: u.fullName || '' })); } catch { /* storage unavailable */ }
}
function readCachedUser() {
  try {
    const v = JSON.parse(localStorage.getItem(LAST_USER_KEY) || 'null');
    return v && typeof v.username === 'string' && v.username ? v : null;
  } catch { return null; }
}
function clearCachedUser() {
  try { localStorage.removeItem(LAST_USER_KEY); } catch { /* storage unavailable */ }
}
const displayName = (u) => (u?.fullName || u?.username || '').trim();

/* ------------------------------------------------------------------ */
/* Theme                                                               */
/* ------------------------------------------------------------------ */
const THEMES = [
  { id: 'day', name: 'Ludo Day', sw: ['#eef2f4', '#ffffff', '#22c55e', '#f7c531'] },
  { id: 'night', name: 'Stadium Night', sw: ['#05080c', '#101820', '#22c55e', '#f7c531'] },
  { id: 'royal', name: 'Royal Gold', sw: ['#070d1f', '#101a38', '#f7c531', '#3b82f6'] },
  { id: 'neon', name: 'Neon Arcade', sw: ['#0d0618', '#1a1030', '#a855f7', '#22d3ee'] },
];
const THEME_IDS = THEMES.map((t) => t.id);
function applyTheme(id) {
  if (!THEME_IDS.includes(id)) id = 'day';
  document.documentElement.dataset.theme = id;
  try { localStorage.setItem('ll_theme', id); } catch { /* storage unavailable */ }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', { day: '#eef2f4', night: '#05080c', royal: '#070d1f', neon: '#0d0618' }[id]);
}
try { applyTheme(localStorage.getItem('ll_theme')); } catch { applyTheme('day'); }   // old theme names fall back to Ludo Day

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
    if (m.stake) ctx.myStake = m.stake;
    ctx.refreshUnread();
    m.ticker.forEach((t) => pushTicker(t.text));
    if (!m.ticker.length) pushTicker('Welcome to Ludo League — pick a player or open a Party table!');
    refreshChrome();
  });
  socket.on('me', (m) => { ctx.user = m.me; refreshChrome(); });
  socket.on('chat', (m) => {
    if (ctx.onChat?.(m)) return;           // the open chat shows it
    if (m.echo) return;
    ctx.setUnread(ctx.unread + 1);
    if (m.kind === 'dm' && ctx.route !== 'game') {
      const who = m.peer?.fullName || m.peer?.username || 'Player';
      const t = m.msg.kind === 'voice' ? '🎤 Voice message' : m.msg.kind === 'video' ? '🎥 Video message' : m.msg.kind === 'sticker' ? `${m.msg.text} Sticker` : m.msg.text;
      toast(`💬 ${who}: ${t.slice(0, 60)}`, 'info', 4000);
    }
  });
  socket.on('chatUpdate', (m) => { ctx.onChatUpdate?.(m); });
  socket.on('presence', (m) => { ctx.presence = m; announceTables(m.tables || []); refreshChrome(); });
  socket.on('kicked', (m) => {
    // Another device logged in to this account.
    socket.disconnect();
    clearCachedUser();
    ctx.user = null;
    ctx.activeGame?.destroy?.();
    ctx.activeGame = null;
    document.querySelectorAll('#modal-root .modal-backdrop').forEach((el) => el.remove());
    ctx.route = null;
    ctx.go('login');
    toast(m.msg || 'Signed in on another device', 'error', 6000);
  });
  socket.on('stake', (m) => { ctx.myStake = m.stake; refreshChrome(); });
  socket.on('ticker', (m) => pushTicker(m.item.text));
  socket.on('queued', (m) => { ctx.queued = m; refreshChrome(); });
  socket.on('unqueued', () => { ctx.queued = null; refreshChrome(); });
  socket.on('error', (m) => { if (ctx.route !== 'game') toast(m.msg, 'error'); });
  socket.on('challengeIn', showChallenge);
  socket.on('challengeOut', showWaiting);
  socket.on('challengeClosed', (m) => {
    challengeModal?.close();
    waitingModal?.close();
    if (m.reason === 'declined') toast('Challenge declined', 'error');
    if (m.reason === 'expired') toast('No reply — challenge expired');
    if (m.reason === 'offline') toast('That player is not available', 'error');
  });
  socket.on('match', (m) => {
    ctx.queued = null;
    if (ctx.route === 'game' && ctx.activeGame instanceof OnlineController) return; // handled by controller
    challengeModal?.close();
    waitingModal?.close();
    openOnlineGame(m);
  });
}

/** Pop-up when someone opens a Party table (the full banner lives at the top of the Play Online menu). */
const seenTables = new Set();
function announceTables(tables) {
  const keys = new Set(tables.map((t) => `${t.key}:${t.host}`));
  for (const t of tables) {
    const k = `${t.key}:${t.host}`;
    if (seenTables.has(k)) continue;
    seenTables.add(k);
    if (t.members.includes(ctx.user?.id) || ctx.route === 'online' || ctx.route === 'game') continue;
    toast(`${t.hostName} opened a Party table (${t.size} players · ${fmt(t.stake)} coins) — open Play Online to join`, 'info', 6000);
  }
  for (const k of [...seenTables]) if (!keys.has(k)) seenTables.delete(k);
}

window.addEventListener('ll:unauthorized', () => {
  if (!ctx.user) return;
  socket.disconnect(); clearCachedUser(); ctx.user = null; ctx.activeGame = null; ctx.route = null;
  document.querySelectorAll('#modal-root .modal-backdrop').forEach((el) => el.remove());
  ctx.go('login');
  toast('You were signed out — this account may be open on another device', 'error', 6000);
});

let challengeModal = null;
function showChallenge(m) {
  if (ctx.route === 'game') { socket.send({ t: 'challengeReply', id: m.id, accept: false }); return; }
  challengeModal?.close();
  challengeModal = modal(`<h2>Challenge!</h2>
    <p><b class="gold">${esc(m.from.fullName || m.from.username)}</b> wants to play you for <b>${fmt(m.stake)}</b> coins in <b>${m.rules === 'hard' ? 'Hard' : 'Normal'}</b> mode.</p>
    <p class="muted">Winner takes <b class="gold">${fmt(Math.floor(m.stake * 2 * (1 - ctx.config.houseFeePercent / 100)))}</b>.</p>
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

/** Sent a challenge: show who we're waiting on, with a countdown and Cancel. */
let waitingModal = null;
function showWaiting(m) {
  waitingModal?.close();
  const end = Date.now() + (m.expiresIn || 30) * 1000;
  waitingModal = modal(`<h2>Waiting…</h2>
    <div class="searching" style="margin:6px 0 10px"><span class="spinner"></span>
      <span>Waiting for <b class="gold">${esc(m.to.fullName || m.to.username)}</b> to accept · ${fmt(m.stake)} coins</span></div>
    <p class="muted" data-left>Expires in 30s</p>
    <div class="modal-actions"><button class="btn" data-cancel>Cancel</button></div>`,
  { onClose: () => { clearInterval(t); waitingModal = null; } });
  const t = setInterval(() => {
    const el = waitingModal?.el.querySelector('[data-left]');
    if (el) el.textContent = `Expires in ${Math.max(0, Math.ceil((end - Date.now()) / 1000))}s`;
  }, 500);
  waitingModal.el.querySelector('[data-cancel]').onclick = () => { socket.send({ t: 'cancelChallenge' }); waitingModal.close(); };
}

let chromeRefreshers = [];
function refreshChrome() { chromeRefreshers.forEach((f) => f()); }

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */
/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */
/* Home (Matatu League layout)                                         */
/* ------------------------------------------------------------------ */
const pip = (cx, cy) => `<circle cx="${cx}" cy="${cy}" r="4.2" fill="#1b2430"/>`;
const DICE_SVG = `<svg viewBox="0 0 120 84" width="120" height="84"><g transform="rotate(-12 38 50)"><rect x="8" y="22" width="54" height="54" rx="11" fill="#e53935"/><rect x="8" y="22" width="54" height="54" rx="11" fill="url(#dg)" opacity=".35"/><g fill="#fff"><circle cx="22" cy="36" r="4.6"/><circle cx="48" cy="36" r="4.6"/><circle cx="35" cy="49" r="4.6"/><circle cx="22" cy="62" r="4.6"/><circle cx="48" cy="62" r="4.6"/></g></g>
<g transform="rotate(14 86 40)"><rect x="62" y="6" width="50" height="50" rx="10" fill="#fff" stroke="#cfd6dc"/>${pip(76, 20)}${pip(98, 20)}${pip(76, 42)}${pip(98, 42)}</g>
<defs><linearGradient id="dg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient></defs></svg>`;
const BOARD_SVG = `<svg viewBox="0 0 300 70" preserveAspectRatio="xMidYMax slice"><rect width="300" height="70" fill="#f4f6f8"/>
<rect x="0" y="0" width="100" height="70" fill="#e53935"/><rect x="100" y="0" width="100" height="70" fill="#fbc02d"/><rect x="200" y="0" width="100" height="70" fill="#1e88e5"/>
<g fill="#fff" opacity=".92"><rect x="10" y="10" width="80" height="50" rx="6"/><rect x="110" y="10" width="80" height="50" rx="6"/><rect x="210" y="10" width="80" height="50" rx="6"/></g>
<g><circle cx="30" cy="35" r="9" fill="#e53935"/><circle cx="70" cy="35" r="9" fill="#e53935"/><circle cx="130" cy="35" r="9" fill="#fbc02d"/><circle cx="170" cy="35" r="9" fill="#fbc02d"/><circle cx="230" cy="35" r="9" fill="#1e88e5"/><circle cx="270" cy="35" r="9" fill="#1e88e5"/></g></svg>`;
const ICON = {
  group: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="17" r="6"/><path d="M12 38c0-7 5-12 12-12s12 5 12 12"/><circle cx="10" cy="21" r="4"/><circle cx="38" cy="21" r="4"/></svg>',
  robot: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="10" y="16" width="28" height="22" rx="7"/><circle cx="19" cy="27" r="3"/><circle cx="29" cy="27" r="3"/><path d="M24 16V9"/><circle cx="24" cy="7" r="2"/><path d="M6 25v6M42 25v6"/></svg>',
  trophy: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M15 8h18v12a9 9 0 0 1-18 0z"/><path d="M15 12H8c0 6 3 9 7 9M33 12h7c0 6-3 9-7 9M24 29v7M17 40h14"/></svg>',
  home: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="14" height="14" rx="3"/><rect x="26" y="8" width="14" height="14" rx="3"/><rect x="8" y="26" width="14" height="14" rx="3"/><rect x="26" y="26" width="14" height="14" rx="3"/></svg>',
  rules: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8h22a4 4 0 0 1 4 4v28H16a4 4 0 0 1-4-4z"/><path d="M19 17h13M19 24h13M19 31h8"/></svg>',
  wallet: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14h30a3 3 0 0 1 3 3v21a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V17a3 3 0 0 1 3-3z"/><path d="M12 14l24-6v6"/><circle cx="34" cy="28" r="2.5"/></svg>',
  theme: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M24 6a18 18 0 1 0 0 36c3 0 4-2 3-4-1-3 1-5 4-5h4c4 0 7-3 7-7 0-10-8-20-18-20z"/><circle cx="15" cy="22" r="2"/><circle cx="22" cy="14" r="2"/><circle cx="32" cy="16" r="2"/></svg>',
  contact: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10h32a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3H22l-9 8v-8H8a3 3 0 0 1-3-3V13a3 3 0 0 1 3-3z"/><path d="M16 22h.1M24 22h.1M32 22h.1"/></svg>',
  account: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="17" r="8"/><path d="M8 41c1-9 7-14 16-14s15 5 16 14"/></svg>',
};

const getRules = () => { try { return localStorage.getItem('ll_rules') === 'hard' ? 'hard' : 'normal'; } catch { return 'normal'; } };
const setRules = (r) => { try { localStorage.setItem('ll_rules', r); } catch { /* private mode */ } };

/** The two fixed game-mode buttons. One choice changes every game: offline, online matches, party tables and challenges. */
const rulesBar = () => {
  const cur = getRules();
  const opt = (id, name, hint) => `<button class="rule-opt ${cur === id ? 'on' : ''}" data-rules="${id}" aria-pressed="${cur === id}"><b>${name}</b><small>${hint}</small></button>`;
  return `<div class="rule-bar glass" role="group" aria-label="Game mode">
    ${opt('normal', 'Normal', 'Classic · ★ safe squares')}
    ${opt('hard', 'Hard', 'No safe squares · jail · blocks')}
  </div>`;
};

document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-rules]');
  if (!b) return;
  const next = b.dataset.rules === 'hard' ? 'hard' : 'normal';
  if (getRules() === next) return;
  setRules(next);
  document.querySelectorAll('[data-rules]').forEach((x) => { const on = x.dataset.rules === next; x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
  if (ctx.queued && ctx.queued.rules !== next) { socket.send({ t: 'cancelQueue' }); toast(`Switched to ${next === 'hard' ? 'Hard' : 'Normal'} mode — queue cancelled`); }
  else toast(`${next === 'hard' ? 'Hard' : 'Normal'} mode`);
  if (ctx.route === 'online') refreshChrome();
});

const offlineTiles = () => `
  <h3 class="sec-title"><span>✦</span> Quick games</h3>
  <section class="home-offline">
    <button class="tile" data-offline="vs"><i class="tile-ico">${ICON.robot}</i><b>Vs Computer</b><small>You vs 1, 2 or 3 computers</small></button>
    <button class="tile" data-offline="pass"><i class="tile-ico">${ICON.group}</i><b>Pass &amp; Play</b><small>2–4 friends · one device</small></button>
  </section>`;

function homeScreen() {
  const u = ctx.user;
  const name = displayName(u);
  app.innerHTML = `
    <header class="hdr glass">
      <button class="hdr-who" data-profile aria-label="Account">
        <span class="hdr-ava">${avatarHtml({ id: u.id, av: u.avatarV, name })}</span>
        <span class="hdr-txt"><b>Hi, ${esc(name)}!</b><small>${fmt(u.wins)} wins · ${fmt(u.games)} games</small></span>
      </button>
      <span class="chip-coin"><i class="coin"></i>${fmt(u.coins)}</span>
      <span class="chip-cup">${ICON.trophy}${fmt(u.wins)}</span>
    </header>
    ${rulesBar()}
    <section class="glass hero is-button" data-online role="button" tabindex="0">
      <div class="hero-board" aria-hidden="true">${BOARD_SVG}</div>
      <h2 class="hero-title">${ICON.group}<span>Play Online</span></h2>
      <p>Real players · live coin stakes · winner takes the pot</p>
      <div class="hero-row">
        <button class="pill" data-online>Play now</button>
        <span class="dice-art" aria-hidden="true">${DICE_SVG}</span>
      </div>
    </section>
    <section class="glass cups">
      <h3 class="cups-title">${ICON.trophy}<span>Team Cups</span></h3>
      <p>Fund a prize, invite your team</p>
      <div class="cups-btns">
        <button class="btn-neo" data-soon="Team Cups">Create +</button>
        <button class="btn-neo alt" data-soon="Team Cups">Join</button>
      </div>
    </section>
    ${offlineTiles()}
    <p class="home-links"><button class="link-btn" data-modal="theme">Theme</button><span>·</span><button class="link-btn" data-modal="contact">Contact us</button></p>
    ${navBar(true)}`;
  wireHome();
  return () => {};
}

function navBar(online, active = 'home') {
  const item = (ico, label, attr, cls = '', extra = '') => `<button class="nav-it ${cls}" ${attr}><i>${ICON[ico]}${extra}</i><span>${label}</span></button>`;
  const on = (k) => (active === k ? 'on' : '');
  const badge = `<b class="nav-badge" ${ctx.unread ? '' : 'hidden'}>${ctx.unread > 99 ? '99+' : ctx.unread}</b>`;
  return `<nav class="bottom-nav glass">
    ${item('home', 'Home', 'data-go="home"', on('home'))}
    ${online ? item('contact', 'Messages', 'data-go="messages"', on('messages'), badge) : ''}
    ${online ? item('wallet', 'Wallet', 'data-modal="coins"') : ''}
    ${online && ctx.config.freeCoins ? item('trophy', 'Earn', 'data-modal="earn"') : ''}
    ${item('rules', 'Rules', 'data-modal="rules"')}
    ${online ? item('account', 'Account', 'data-modal="profile"') : item('home', 'Go online', 'data-retry')}
  </nav>`;
}

function wireNav() {
  app.querySelectorAll('[data-modal]').forEach((b) => { b.onclick = () => MODALS[b.dataset.modal](); });
  app.querySelectorAll('[data-retry]').forEach((b) => { b.onclick = retryServer; });
  app.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => ctx.go(b.dataset.go); });
}

function wireHome() {
  $('[data-profile]', app)?.addEventListener('click', profileModal);
  app.querySelectorAll('[data-online]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); ctx.go('online'); }));
  app.querySelectorAll('[data-soon]').forEach((b) => { b.onclick = () => toast(`${b.dataset.soon} are coming soon`); });
  app.querySelectorAll('[data-offline]').forEach((b) => { b.onclick = () => startOffline(b.dataset.offline); });
  wireNav();
}

/* ------------------------------------------------------------------ */
/* Offline guest mode (server unreachable — e.g. the Android app       */
/* without internet). Games vs the computer still work.                */
/* ------------------------------------------------------------------ */
const OFFLINE_CONFIG = {
  appName: 'Ludo League', stakes: [200, 500, 1000, 2000], turnSeconds: 20, houseFeePercent: 10,
  season: { id: 'offline', endsAt: Date.now() }, prizes: [], devMode: false,
};

/** Server unreachable: returning players get the offline home under their own name; everyone else must log in. */
function enterOfflineMode() {
  ctx.config = ctx.config || OFFLINE_CONFIG;
  const last = readCachedUser();
  if (last) {
    ctx.offline = true;
    ctx.user = { username: last.username, fullName: last.fullName, coins: null, offline: true };
  } else {
    ctx.serverDown = true;
    ctx.user = null;
  }
}

function retryServer() {
  if (window.LudoApp) return window.LudoApp.reconnect();
  location.hash = '';
  location.reload();
}

function offlineHomeScreen() {
  app.innerHTML = `
    <header class="hdr glass">
      <span class="hdr-who"><span class="hdr-ava">${esc((displayName(ctx.user) || '?')[0].toUpperCase())}</span>
        <span class="hdr-txt"><b>Hi, ${esc(displayName(ctx.user))}!</b><small>Ready to play</small></span></span>
    </header>
    <section class="glass hero">
      <h2 class="hero-title">${ICON.group}<span>Play Online</span></h2>
      <p>Can't reach the Ludo League server. Check your internet connection to log in and play real players.</p>
      <div class="hero-row"><button class="pill" data-retry>Retry</button></div>
    </section>
    ${rulesBar()}
    ${offlineTiles()}
    <p class="home-links"><button class="link-btn" data-modal="theme">Theme</button></p>
    ${navBar(false)}`;
  wireHome();
  return null;
}

function lobbyScreen() {
  let filter = 'all';        // 'all' or a stake amount
  let tab = 'players';
  let board = null;
  const myStake = () => ctx.myStake || ctx.config.stakes[0];
  const initial = (n) => esc((n || '?').trim()[0].toUpperCase());
  app.innerHTML = `
    ${rulesBar()}
    <section class="lobby">
      <div class="lobby-col col-left">
        <button class="btn btn-block" data-back>Back to lobby</button>
      </div>

      <div class="lobby-col col-mid">
        <div class="party-calls" data-calls></div>
        <div class="panel">
          <div class="tabs"><button class="tab active" data-tab="players">Online players</button><button class="tab" data-tab="top">Top players</button></div>
          <div data-tabbody></div>
        </div>
      </div>

      <div class="lobby-col col-right">
        <div class="panel profile">
          <button class="avatar" data-modal="profile" aria-label="Edit profile" data-ava></button>
          <div><div class="uname">${esc(displayName(ctx.user))}</div><div class="muted" style="font-size:13px">${esc(ctx.user.network)} · ${esc(ctx.user.phone)}</div></div>
          <div class="stat-grid">
            <div class="stat"><span class="lbl">BAL.</span><b data-bal></b></div>
            <div class="stat"><span class="lbl">PTS.</span><b data-pts></b></div>
            <div class="stat wide"><span class="lbl green">SAVINGS BAL</span><span style="display:flex;gap:8px;align-items:center"><b data-sav></b><button class="icon-btn" style="width:28px;height:28px" data-modal="coins" aria-label="Savings">+</button></span></div>
          </div>
        </div>
        <button class="btn btn-red btn-block btn-hatch" data-modal="coins">Deposit / Withdraw</button>
        <div class="panel">
          <div class="mode-row"><span class="ico">🆚</span><div><b>Knockout</b><small>1st home wins <em>1,000</em></small></div><button class="btn btn-red btn-sm" data-queue="knockout" data-stake="1000">Play</button></div>
          <div class="mode-row party"><span class="ico">👥</span><div><b>Party</b><small>2, 3 or 4 players <em>${fmt(myStake())}</em></small></div>
            <span class="party-btns">${[2, 3, 4].map((n) => `<button class="btn btn-red btn-sm" data-queue="party" data-players="${n}" ${ctx.queued ? 'disabled' : ''}>${n}</button>`).join('')}</span></div>
        </div>
        <div class="panel tourney"><b>🏆 Tournaments</b><span class="badge-soon">Soon</span></div>
      </div>
    </section>`;

  const body = $('[data-tabbody]', app);
  const renderTab = () => {
    app.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    if (tab === 'players') {
      const others = ctx.presence.players.filter((p) => p.id !== ctx.user.id);
      const shown = filter === 'all' ? others : others.filter((p) => p.stake === filter);
      body.innerHTML = `
        <div class="stakes">
          <button class="stake ${filter === 'all' ? 'active' : ''}" data-filter="all">All</button>
          ${ctx.config.stakes.map((s) => `<button class="stake ${s === filter ? 'active' : ''}" data-filter="${s}"><span class="coin"></span>${fmt(s)}</button>`).join('')}
        </div>
        <div class="my-stake">Your stake <b class="gold">${fmt(myStake())}</b> <span class="muted">— others see this next to your name</span></div>
        <div class="players">${shown.length ? shown.map((p) => {
          const free = p.status === 'free';
          const name = p.fullName || p.username;
          return `<button class="player-row" data-challenge="${p.id}" ${free ? '' : 'disabled'} aria-label="Play ${esc(name)} for ${fmt(p.stake)} coins">
            <span class="pr-ava">${avatarHtml({ id: p.id, av: p.av, name })}</span>
            <span class="pr-name"><b>${esc(name)}</b><small>@${esc(p.username)}</small></span>
            <span class="pr-stake"><span class="coin"></span>${fmt(p.stake)}</span>
            <span class="${free ? 'free' : 'busy'}">${free ? 'PLAY' : p.status === 'playing' ? 'PLAYING' : 'SEARCHING'}</span>
          </button>`;
        }).join('') : `<div class="empty">${others.length ? `Nobody online at ${fmt(filter)} coins right now.<br>Tap <b>All</b> to see everyone.` : 'No other players online right now.<br>Tap <b>Find match</b> and we\'ll pair you as soon as someone joins.'}</div>`}</div>
        ${ctx.queued ? `<div class="searching"><span class="spinner"></span><span>Waiting for players · ${fmt(ctx.queued.stake)} coins (${ctx.queued.waiting}/${ctx.queued.size})…</span><button class="btn btn-sm" style="margin-left:auto" data-cancel>Cancel</button></div>` : ''}
        <div class="players-foot">
          <button class="btn btn-red" data-queue="quick" ${ctx.queued ? 'disabled' : ''}>Find match · ${fmt(myStake())}</button>
          <span style="display:flex;gap:8px"><span class="chip chip-green"><span class="dot"></span>${fmt(ctx.presence.online)} ONLINE</span><span class="chip chip-red"><span class="dot"></span>${fmt(ctx.presence.playing)} PLAYING</span></span>
        </div>`;
    } else {
      const rows = board?.top || [];
      body.innerHTML = `<div class="players"><table class="table"><thead><tr><th>#</th><th>Player</th><th class="num">Wins</th><th class="num">Points</th></tr></thead><tbody>
        ${rows.length ? rows.map((r) => `<tr class="${r.id === ctx.user.id ? 'me' : ''}"><td>${r.rank}</td><td>${esc(r.fullName || r.username)}</td><td class="num">${r.wins}</td><td class="num">${fmt(r.points)}</td></tr>`).join('') : '<tr><td colspan="4" class="empty">No ranked players yet this season.</td></tr>'}
        </tbody></table></div>`;
    }
  };

  const renderCalls = () => {
    const box = $('[data-calls]', app);
    if (!box) return;
    const tables = (ctx.presence.tables || []).filter((t) => !t.members.includes(ctx.user.id));
    box.innerHTML = ctx.queued ? '' : tables.map((t) => `<button class="party-call" data-join-table="${esc(t.key)}">
        <span class="pc-ava">${avatarHtml({ id: t.host, av: t.hostAv, name: t.hostName })}</span>
        <span><b>${esc(t.hostName)} needs players</b><small>Party · ${t.rules === 'hard' ? 'Hard' : 'Normal'} · ${t.size} players · ${fmt(t.stake)} coins · ${t.waiting}/${t.size} joined</small></span>
        <span class="go">JOIN</span></button>`).join('');
  };

  const renderSide = () => {
    renderCalls();
    const ava = $('[data-ava]', app);
    if (ava) ava.innerHTML = avatarHtml({ id: ctx.user.id, av: ctx.user.avatarV, name: displayName(ctx.user) });
    $('[data-bal]', app).textContent = fmt(ctx.user.coins);
    $('[data-pts]', app).textContent = fmt(board?.me?.points ?? 0);
    $('[data-sav]', app).textContent = fmt(ctx.user.savings);
  };

  const loadBoard = () => api.get('/api/leaderboard').then((b) => { board = b; renderSide(); if (tab === 'top') renderTab(); }).catch(() => {});
  loadBoard();
  renderTab();
  renderSide();

  app.addEventListener('click', onClick);
  function onClick(e) {
    const t = e.target.closest('button');
    if (!t || !app.contains(t)) return;
    if (t.dataset.tab) { tab = t.dataset.tab; renderTab(); }
    else if (t.dataset.filter) {
      filter = t.dataset.filter === 'all' ? 'all' : Number(t.dataset.filter);
      // Picking a stake tab also makes it your stake, so players at that stake can tap you.
      if (filter !== 'all' && filter !== myStake()) { ctx.myStake = filter; socket.send({ t: 'setStake', stake: filter }); }
      renderTab();
    } else if (t.dataset.queue) {
      const s = Number(t.dataset.stake || myStake());
      if (ctx.user.coins < s) return toast(`You need ${fmt(s)} coins — deposit with Mobile Money to play`, 'error');
      socket.send({ t: 'queue', mode: t.dataset.queue, stake: s, players: Number(t.dataset.players) || undefined, rules: getRules() });
    } else if (t.dataset.joinTable) {
      const tb = (ctx.presence.tables || []).find((x) => x.key === t.dataset.joinTable);
      if (!tb) return toast('That table has already started', 'error');
      if (ctx.user.coins < tb.stake) return toast(`You need ${fmt(tb.stake)} coins — deposit with Mobile Money to join`, 'error');
      socket.send({ t: 'queue', mode: 'party', stake: tb.stake, players: tb.size, rules: tb.rules || 'normal' });
    } else if (t.hasAttribute('data-cancel')) socket.send({ t: 'cancelQueue' });
    else if (t.dataset.challenge) {
      const p = ctx.presence.players.find((x) => x.id === Number(t.dataset.challenge));
      if (p) confirmPlay(p);
    } else if (t.hasAttribute('data-back')) ctx.go('home');
    else if (t.dataset.modal) MODALS[t.dataset.modal]();
  }

  const boardIv = setInterval(loadBoard, 30_000);
  const refresher = () => { if (ctx.route === 'online') { renderSide(); if (tab === 'players') renderTab(); } };
  chromeRefreshers.push(refresher);
  return () => {
    clearInterval(boardIv);
    app.removeEventListener('click', onClick);
    chromeRefreshers = chromeRefreshers.filter((f) => f !== refresher);
  };
}

/** Tapped a player: one game at their stake. */
function confirmPlay(p) {
  const name = p.fullName || p.username;
  const win = Math.floor(p.stake * 2 * (1 - ctx.config.houseFeePercent / 100));
  if (ctx.user.coins < p.stake) return toast(`You need ${fmt(p.stake)} coins to play ${name} — deposit with Mobile Money first`, 'error');
  const m = modal(`<h2>Play ${esc(name)}?</h2>
    <p>Stake <b class="gold">${fmt(p.stake)}</b> coins each · winner takes <b class="gold">${fmt(win)}</b>.</p>
    <p class="muted">One game · <b>${getRules() === 'hard' ? 'Hard' : 'Normal'}</b> mode. ${esc(name)} has 30 seconds to accept.</p>
    <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn btn-red" data-go>Continue</button></div>`);
  $('[data-go]', m.el).onclick = () => { socket.send({ t: 'challenge', to: p.id, rules: getRules() }); m.close(); };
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
  controller.mount(app, { coins: ctx.user?.coins, rules: controller.rules });
  ctx.cleanup = () => { controller.destroy(); ctx.activeGame = null; document.body.classList.remove('in-game'); };
}

function startOffline(kind) {
  const me = displayName(ctx.user) || 'You';
  const exit = () => ctx.go('home');
  if (kind === 'pass') {
    const m = modal(`<h2>Pass &amp; Play</h2><p class="muted">How many players on this device?</p>
      <div class="modal-actions" style="justify-content:center">${[2, 3, 4].map((n) => `<button class="btn btn-red" data-n="${n}">${n} players</button>`).join('')}</div>`);
    m.el.querySelectorAll('[data-n]').forEach((b) => {
      b.onclick = () => {
        m.close();
        const n = Number(b.dataset.n);
        const names = [me, 'Player 2', 'Player 3', 'Player 4'].slice(0, n);
        mountGame(new OfflineController({ title: 'Pass & Play', players: names.map((name) => ({ name, isBot: false })), me: ctx.user, rules: getRules(), onExit: exit }));
      };
    });
    return;
  }
  // VS COMPUTER: pick how many computers to face.
  const m = modal(`<h2>Vs Computer</h2><p class="muted">How many computers do you want to play against?</p>
    <div class="vs-pick">${[1, 2, 3].map((n) => `<button class="vs-opt" data-n="${n}"><b>${n}</b><small>${n === 1 ? 'computer' : 'computers'}</small></button>`).join('')}</div>`);
  m.el.querySelectorAll('[data-n]').forEach((b) => {
    b.onclick = () => {
      m.close();
      const n = Number(b.dataset.n);
      const bots = pickTeams(n).map((t) => ({ name: t.name, team: t.id, isBot: true }));
      mountGame(new OfflineController({ title: "Vs Computer", players: [{ name: me }, ...bots], me: ctx.user, rules: getRules(), onExit: exit }));
    };
  });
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
        <li>Three 6s in a row lose the turn.</li></ul>
      <h4>Game modes</h4>
      <p><b>Normal</b>: classic Ludo. Start squares and ★ squares are safe, a captured token goes straight back to its yard, and two tokens of one colour on a square can't be captured by a single move. Three 6s in a row lose the turn.</p>
      <p><b>Hard</b>: the same board with restrictions:</p><ul>
        <li>No square is safe — you can capture anywhere, even on a start square.</li>
        <li>A captured token goes to <b>jail</b> (the small barred square by its yard). Roll a <b>6</b> to free it back into the yard, then another <b>6</b> to bring it out.</li>
        <li>Blocks give no protection: a token can pass over two or three tokens on a square, and landing on them captures every token there at once.</li>
        <li>Three 6s in a row lose the turn.</li></ul>
      <p class="muted">The Normal / Hard buttons at the top of the home and Play Online screens apply to every game — vs computer, pass &amp; play, online matches, party tables and challenges.</p>
      <h4>Finishing</h4><p>You need the exact number to reach home.</p>
      <h4>Online play</h4><ul>
        <li>Each player stakes coins. The winner takes the pot minus a ${ctx.config.houseFeePercent}% house fee.</li>
        <li><b>Play online</b>: pick a player from the list and play one game at their stake. <b>Knockout</b>: the first player to get one token home wins. <b>Party</b>: pick a table of 2, 3 or 4 players; it starts when full and the winner takes all.</li>
        <li>Wins earn season points (10 + stake/100). Losses still earn 1 point.</li>
</ul>
      </div>`);
  },

  coins() {
    let type = 'deposit';
    const m = modal(`<h2>Deposit &amp; Withdraw</h2>
      <p class="muted">Your balance is money you deposit with MTN MoMo or Airtel Money, plus your winnings. 1 UGX = 1 coin.</p>
      <p class="muted">Balance <b class="gold">${fmt(ctx.user.coins)}</b> · Savings <b class="gold">${fmt(ctx.user.savings)}</b></p>
      <div class="seg"><button class="active" data-type="deposit">Deposit</button><button data-type="withdraw">Withdraw</button></div>
      <form data-req novalidate>
        <div class="field"><label>Amount (UGX = coins)</label><input class="input" name="amount" type="number" min="500" step="100" placeholder="e.g. 5000" required></div>
        <div class="field"><label>Mobile money number (MTN MoMo / Airtel Money)</label><input class="input" name="phone" type="tel" value="${esc(ctx.user.phone)}"></div>
        <p class="muted" data-fee style="margin:0;font-size:14px" hidden></p>
        <button class="btn btn-red btn-block" type="submit" data-submit>Deposit</button>
        <p class="muted" style="font-size:13px">Your balance is updated once the Mobile Money payment is confirmed. Withdrawals hold the coins until paid out.</p>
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
    // Shows what the player pays when the Mobile Money fee is added on top of the amount they want.
    const feePct = ctx.config.depositFeePercent || 0;
    const showFee = () => {
      const box = el.querySelector('[data-fee]');
      const amt = Math.floor(Number(el.querySelector('[data-req] [name=amount]').value));
      const wPct = ctx.config.withdrawFeePercent || 0;
      if (type === 'withdraw' && wPct && amt >= 1000) {
        const wf = Math.ceil((amt * wPct) / 100);
        box.hidden = false;
        box.innerHTML = `Balance drops by <b class="gold">${fmt(amt)}</b> · you receive <b class="gold">${fmt(amt - wf)}</b> UGX (after a ${fmt(wf)} Mobile Money fee)`;
        return;
      }
      if (type !== 'deposit' || !feePct || !(amt >= 500)) { box.hidden = true; return; }
      const fee = Math.ceil((amt * feePct) / 100);
      box.hidden = false;
      box.innerHTML = `You pay <b class="gold">${fmt(amt + fee)}</b> UGX (includes ${fmt(fee)} Mobile Money fee) · you get <b class="gold">${fmt(amt)}</b> coins`;
    };
    el.querySelector('[data-req] [name=amount]').addEventListener('input', showFee);
    el.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => {
        type = b.dataset.type;
        el.querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('active', x === b));
        el.querySelector('[data-submit]').textContent = type === 'deposit' ? 'Deposit' : 'Request withdrawal';
        showFee();
      };
    });
    el.querySelector('[data-req]').onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api.post('/api/coins/request', { type, amount: Number(f.amount), phone: f.phone });
        ctx.user = r.user; refreshChrome(); m.close();
        if (r.txId) waitForMomo(r.txId, r.pay);
        else toast(r.message, 'ok', 5000);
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

/** Pick/crop a photo to a 256px square JPEG data URL. */
async function photoToJpeg(file, size = 256) {
  let src;
  if (window.createImageBitmap) src = await createImageBitmap(file);
  else {
    src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(file); });
  }
  const w = src.width; const h = src.height; const side = Math.min(w, h);
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  c.getContext('2d').drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
  return c.toDataURL('image/jpeg', 0.85);
}

/** MTN MoMo deposit: the phone shows a PIN prompt; we wait here until MTN confirms (the server also checks in the background). */
function waitForMomo(txId, pay) {
  let stopped = false;
  const m = modal(`<div style="text-align:center">
      <div style="font-size:44px">📱</div>
      <h2>Check your phone</h2>
      <p>Approve the <b class="gold">${fmt(pay)} UGX</b> MTN MoMo request by entering your PIN.</p>
      <p class="muted" data-st><span class="spinner" style="display:inline-block;vertical-align:middle"></span> Waiting for confirmation…</p>
      <p class="muted" style="font-size:13px">You can close this — your balance updates by itself once MTN confirms.</p>
      <div class="modal-actions" style="justify-content:center"><button class="btn" data-close>Close</button></div></div>`,
  { onClose: () => { stopped = true; } });
  const started = Date.now();
  (async function poll() {
    while (!stopped && Date.now() - started < 5 * 60_000) {
      await new Promise((r) => setTimeout(r, 3000));
      if (stopped) return;
      try {
        const r = await api.get(`/api/coins/transactions/${txId}`);
        if (r.status === 'completed') { ctx.user = r.user; refreshChrome(); stopped = true; m.close(); toast('Deposit received — coins added!', 'ok', 5000); return; }
        if (r.status !== 'pending') { stopped = true; m.close(); toast(r.note || 'The payment was not completed', 'error', 6000); return; }
      } catch { /* retry */ }
    }
  })();
}

function profileModal() {
  const u = ctx.user;
  const m = modal(`<h2>My account</h2>
    <div class="photo-edit">
      <div class="avatar" data-photo></div>
      <div class="btns">
        <button class="btn btn-sm btn-red" data-cam>📷 Take photo</button>
        <button class="btn btn-sm" data-gal>🖼 Choose photo</button>
        <button class="btn btn-sm" data-rmphoto hidden>Remove</button>
      </div>
      <input type="file" accept="image/*" capture="user" data-cam-in hidden>
      <input type="file" accept="image/*" data-gal-in hidden>
    </div>
    <div class="stat-grid" style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:6px 0">
      <div class="stat"><span class="lbl">Coins</span><b>${fmt(u.coins)}</b></div>
      <div class="stat"><span class="lbl">Points</span><b>${fmt(u.points)}</b></div>
      <div class="stat"><span class="lbl">Wins</span><b>${fmt(u.wins)}</b></div>
      <div class="stat"><span class="lbl">Games</span><b>${fmt(u.games)}</b></div>
    </div>

    <div class="acct-sec"><h4>Details</h4>
      <p class="form-error" data-err hidden></p>
      <label>Full name</label><input class="input" data-f-name autocomplete="name" value="${esc(u.fullName || '')}">
      <label>Username</label><input class="input" data-f-user autocapitalize="off" value="${esc(u.username)}">
      <label>Phone (MTN / Airtel)</label><input class="input" data-f-phone inputmode="tel" value="${esc(u.phone)}">
      <label>Current password <span class="muted">(only to change phone)</span></label><input class="input" type="password" data-f-pw autocomplete="current-password">
      <button class="btn btn-red btn-sm" data-save>Save details</button>
    </div>

    <div class="acct-sec"><h4>Email</h4>
      <p class="muted" style="margin:0 0 6px">${esc(u.email)} ✓</p>
      <div data-email-step1>
        <input class="input" type="email" data-e-new placeholder="New email address" autocomplete="email">
        <input class="input" type="password" data-e-pw placeholder="Your password" autocomplete="current-password">
        <button class="btn btn-sm" data-e-send>Send code to new email</button>
      </div>
      <div data-email-step2 hidden>
        <p class="muted" style="margin:0 0 6px" data-e-note></p>
        <input class="input" inputmode="numeric" maxlength="6" data-e-code placeholder="6-digit code">
        <button class="btn btn-red btn-sm" data-e-ok>Confirm new email</button>
      </div>
    </div>

    <div class="acct-sec"><h4>Permissions</h4>
      <p class="muted" style="margin:0 0 8px;font-size:14px" data-perm-note>Allow these so chat can send voice messages, photos, videos and your location.</p>
      <div class="perm-list" data-perms></div>
      ${window.LudoApp ? '<button class="btn btn-sm" data-app-settings>Open phone settings for this app</button>' : ''}
    </div>

    ${bio.available() ? `<div class="acct-sec"><h4>Fingerprint</h4>
      <p class="muted" style="margin:0 0 8px;font-size:14px" data-fp-note></p>
      <button class="btn btn-sm" data-fp>…</button>
      <p class="muted" style="margin:12px 0 8px;font-size:14px" data-lock-note></p>
      <button class="btn btn-sm" data-lock>…</button></div>` : ''}

    <div class="acct-sec"><h4>Password</h4>
      <input class="input" type="password" data-p-old placeholder="Current password" autocomplete="current-password">
      <input class="input" type="password" data-p-new placeholder="New password (8+, Aa 1 !)" autocomplete="new-password">
      <button class="btn btn-sm" data-p-save>Change password</button>
    </div>

    <div class="modal-actions" style="margin-top:14px"><button class="btn btn-red" data-logout>Log out</button></div>`);
  m.el.classList.add('acct');
  const q = (sel) => m.el.querySelector(sel);
  const showErr = (msg) => { const e = q('[data-err]'); e.textContent = msg || ''; e.hidden = !msg; };

  const drawPhoto = () => {
    q('[data-photo]').innerHTML = avatarHtml({ id: ctx.user.id, av: ctx.user.avatarV, name: displayName(ctx.user) });
    q('[data-rmphoto]').hidden = !(ctx.user.avatarV > 0);
  };
  drawPhoto();
  const upload = async (file) => {
    if (!file) return;
    try {
      const image = await photoToJpeg(file);
      const r = await api.post('/api/profile/avatar', { image });
      ctx.user = r.user; refreshChrome(); drawPhoto(); toast('Profile photo updated', 'ok');
    } catch (err) { toast(err.message || 'Could not use that photo', 'error'); }
  };
  q('[data-cam]').onclick = () => q('[data-cam-in]').click();
  q('[data-gal]').onclick = () => q('[data-gal-in]').click();
  q('[data-cam-in]').onchange = (e) => { upload(e.target.files[0]); e.target.value = ''; };
  q('[data-gal-in]').onchange = (e) => { upload(e.target.files[0]); e.target.value = ''; };
  q('[data-rmphoto]').onclick = async () => {
    try { const r = await api.post('/api/profile/avatar/remove'); ctx.user = r.user; refreshChrome(); drawPhoto(); } catch (err) { toast(err.message, 'error'); }
  };

  q('[data-save]').onclick = async () => {
    showErr('');
    try {
      const r = await api.post('/api/account/update', {
        fullName: q('[data-f-name]').value, username: q('[data-f-user]').value,
        phone: q('[data-f-phone]').value, currentPassword: q('[data-f-pw]').value,
      });
      ctx.user = r.user; cacheUser(r.user); refreshChrome(); toast('Details saved', 'ok');
      q('[data-f-pw]').value = ''; q('[data-f-phone]').value = r.user.phone;
    } catch (err) { showErr(err.message); }
  };

  q('[data-e-send]').onclick = async () => {
    try {
      const r = await api.post('/api/account/email', { email: q('[data-e-new]').value, password: q('[data-e-pw]').value });
      q('[data-email-step1]').hidden = true; q('[data-email-step2]').hidden = false;
      q('[data-e-note]').textContent = `Code sent to ${q('[data-e-new]').value.trim()}${r.devCode ? ` (dev code ${r.devCode})` : ''}`;
    } catch (err) { toast(err.message, 'error'); }
  };
  q('[data-e-ok]').onclick = async () => {
    try {
      const r = await api.post('/api/account/email/confirm', { code: q('[data-e-code]').value });
      ctx.user = r.user; refreshChrome(); toast('Email updated', 'ok'); m.close();
    } catch (err) { toast(err.message, 'error'); }
  };

  q('[data-p-save]').onclick = async () => {
    try {
      await api.post('/api/account/password', { currentPassword: q('[data-p-old]').value, newPassword: q('[data-p-new]').value });
      q('[data-p-old]').value = ''; q('[data-p-new]').value = ''; toast('Password changed', 'ok');
    } catch (err) { toast(err.message, 'error'); }
  };

  const drawPerms = async () => {
    const st = await perms.status();
    q('[data-perms]').innerHTML = perms.KINDS.map((k) => `
      <div class="perm-row"><span class="perm-ico">${k.icon}</span>
        <span class="perm-txt"><b>${k.name}</b><small>${k.why}</small></span>
        ${st[k.id] === true ? '<span class="perm-ok">Allowed ✓</span>' : `<button class="btn btn-sm btn-red" data-perm="${k.id}">Allow</button>`}</div>`).join('');
    if (perms.appNeedsUpdate()) q('[data-perm-note]').textContent = 'This version of the app cannot ask for permissions. Install the latest Ludo League app, then come back here.';
  };
  drawPerms();
  q('[data-perms]').onclick = async (e) => {
    const b = e.target.closest('[data-perm]');
    if (!b) return;
    if (perms.appNeedsUpdate()) { toast('Please install the latest Ludo League app first', 'error'); return; }
    b.disabled = true;
    const ok = await perms.ask(b.dataset.perm);
    toast(ok ? 'Allowed' : 'Not allowed — use "Open phone settings" below to turn it on', ok ? 'ok' : 'error', 3500);
    drawPerms();
  };
  const appSet = q('[data-app-settings]');
  if (appSet) appSet.onclick = () => perms.openSettings();

  const fp = q('[data-fp]');
  if (fp) {
    const drawFp = () => {
      const on = bio.enabled();
      q('[data-fp-note]').textContent = on
        ? `On for ${bio.name() || 'this phone'}. Open the app and touch the sensor to log in. Changing your password turns it off.`
        : 'Log in by touching the fingerprint sensor instead of typing your password.';
      fp.textContent = on ? 'Turn off fingerprint login' : 'Turn on fingerprint login';
      fp.classList.toggle('btn-red', !on);
    };
    const lk = q('[data-lock]');
    const drawLock = () => {
      const on = bio.lockEnabled();
      q('[data-lock-note]').textContent = on
        ? 'App lock is on: your fingerprint is needed to open the app, or to return to it after 20 seconds away.'
        : 'App lock: ask for your fingerprint every time the app is opened, so nobody else can use it.';
      lk.textContent = on ? 'Turn off app lock' : 'Lock the app with my fingerprint';
      lk.classList.toggle('btn-red', !on);
    };
    drawLock();
    lk.onclick = async () => {
      try { await bio.setLock(!bio.lockEnabled()); toast(bio.lockEnabled() ? 'App lock is on' : 'App lock is off', 'ok'); } catch (e) { if (e.message !== 'Cancelled') toast(e.message, 'error'); }
      drawLock();
    };
    drawFp();
    fp.onclick = async () => {
      try {
        if (bio.enabled()) {
          bio.disable();
          await api.post('/api/auth/biometric/disable').catch(() => {});
          toast('Fingerprint login is off', 'ok');
        } else {
          const { token } = await api.post('/api/auth/biometric/enroll');
          try {
            await bio.enroll(token, displayName(ctx.user));
            toast('Fingerprint login is on', 'ok');
          } catch (e) {
            await api.post('/api/auth/biometric/disable').catch(() => {});
            throw e;
          }
        }
      } catch (err) { if (err.message && err.message !== 'Cancelled') toast(err.message, 'error'); }
      drawFp();
    };
  }

  q('[data-logout]').onclick = async () => {
    if (!(await confirmModal({ title: 'Log out?', body: 'You can log back in with your phone number and password.', ok: 'Log out' }))) return;
    await api.post('/api/auth/logout').catch(() => {});
    socket.disconnect();
    clearCachedUser();
    ctx.user = null;
    m.close();
    ctx.go('login');
  };
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */
const PUBLIC_ROUTES = { login: loginScreen, register: registerScreen, verify: verifyScreen, forgot: forgotScreen };
const PRIVATE_ROUTES = {
  home: homeScreen,
  online: lobbyScreen,
  messages: (el, c) => chatsScreen(el, c, { navBar, wireNav }),
  chat: (el, c, arg) => chatScreen(el, c, arg),
};

function render() {
  const [hashRoute, routeArg] = location.hash.replace(/^#\/?/, '').split('/');
  let route = hashRoute || (ctx.user ? 'home' : 'login');
  if (route === 'game' && ctx.route === 'game' && ctx.activeGame) return; // already in game
  ctx.cleanup?.();
  ctx.cleanup = null;
  if (route === 'game') route = 'home'; // refresh during an offline game
  if (ctx.offline && ctx.user) {
    ctx.route = 'home';
    if (location.hash !== '#/home') history.replaceState(null, '', '#/home');
    ctx.cleanup = offlineHomeScreen();
    return;
  }
  if (!ctx.user && !PUBLIC_ROUTES[route]) route = 'login';
  if (ctx.user && PUBLIC_ROUTES[route]) route = 'home';
  ctx.route = route;
  if (route === 'chat' && !/^(global|dm-\d+-\d+)$/.test(routeArg || '')) route = 'messages';
  const canon = route === 'chat' ? `chat/${routeArg}` : route;
  if (location.hash !== `#/${canon}`) history.replaceState(null, '', `#/${canon}`);
  window.scrollTo(0, 0);
  const screen = PUBLIC_ROUTES[route] || PRIVATE_ROUTES[route] || homeScreen;
  ctx.cleanup = screen(app, ctx, routeArg) || null;
}

window.addEventListener('hashchange', render);

/** Android Back button (called by the app shell). Returns true when handled. */
window.__llBack = () => {
  const close = document.querySelector('#modal-root .modal-backdrop:last-child [data-close]');
  if (close) { close.click(); return true; }
  if (document.querySelector('#modal-root .modal-backdrop')) return true; // non-dismissible dialog
  if (ctx.route === 'game' && ctx.activeGame) { ctx.activeGame.requestLeave(); return true; }
  if (ctx.route === 'chat') { ctx.go('messages'); return true; }
  if (ctx.route && !['home', 'login'].includes(ctx.route)) { ctx.go(ctx.user ? 'home' : 'login'); return true; }
  return false;
};

/** Fingerprint app lock: covers the app until the fingerprint is given (or the player chooses to log in with a password). */
let lockEl = null;
function showLock() {
  if (lockEl || !ctx.user || !bio.lockEnabled()) return;
  lockEl = document.createElement('div');
  lockEl.id = 'applock';
  lockEl.innerHTML = `<div class="al-box">
    <div class="al-ico">🔒</div>
    <h2>Ludo League is locked</h2>
    <p class="muted">Touch the fingerprint sensor to continue.</p>
    <button class="btn btn-red" data-unlock>👆 Unlock</button>
    <button class="lx-link" data-pw>Use password instead</button></div>`;
  document.body.append(lockEl);
  const tryUnlock = async () => {
    try { await bio.unlock(); lockEl?.remove(); lockEl = null; } catch { /* stays locked */ }
  };
  lockEl.querySelector('[data-unlock]').onclick = tryUnlock;
  lockEl.querySelector('[data-pw]').onclick = async () => {
    await api.post('/api/auth/logout').catch(() => {});
    socket.disconnect(); clearCachedUser(); ctx.user = null;
    lockEl.remove(); lockEl = null;
    ctx.go('login');
  };
  setTimeout(tryUnlock, document.getElementById('splash') ? 3000 : 300);
}
window.__llLock = showLock;

// Launch banner: stays at least ~2.8 s, then fades away revealing the app underneath.
(function splash() {
  const el = document.getElementById('splash');
  if (!el) return;
  const t0 = Date.now();
  const hide = () => { el.classList.add('out'); setTimeout(() => el.remove(), 800); };
  window.__hideSplash = () => setTimeout(hide, Math.max(0, 2800 - (Date.now() - t0)));
  setTimeout(hide, 6000); // never leave it up if the app is slow to load
})();

(async function boot() {
  app.innerHTML = '<div style="min-height:100dvh;display:grid;place-items:center"><span class="spinner"></span></div>';
  try {
    ctx.config = await api.get('/api/config');
  } catch {
    enterOfflineMode();
    render();
    window.__hideSplash?.();
    return;
  }
  try {
    const { user } = await api.get('/api/me');
    ctx.user = user;
    cacheUser(user);
    startRealtime();
  } catch { /* not logged in */ }
  render();
  showLock(); // cold start with the app lock on
  window.__hideSplash?.();
})();
