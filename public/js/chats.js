/**
 * Messages: chat list (Global Chat + direct chats) and the bubble chat screen.
 * Live updates arrive as socket 'chat' events (wired in app.js → ctx.onChat).
 */
import { api } from './api.js';
import { esc, avatarHtml, toast } from './ui.js';

const GLOBAL_ICON = '⚽';
const QUICK = ['GG 👍', 'Rematch?', 'Nice move ✨', 'Good luck 🍀', 'Well played'];

const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'Yesterday' : `${d}d ago`;
}

const nameOf = (p) => p.fullName || p.username;
const avaOf = (c) => (c.kind === 'global'
  ? `<span class="ch-ava global">${GLOBAL_ICON}</span>`
  : `<span class="ch-ava">${avatarHtml({ id: c.peer.id, av: c.peer.avatarV, name: nameOf(c.peer) })}${c.online ? '<i class="on-dot"></i>' : ''}</span>`);
const titleOf = (c) => (c.kind === 'global' ? 'Global Chat' : nameOf(c.peer));

/* ------------------------------------------------------------------ */
/* Chat list                                                           */
/* ------------------------------------------------------------------ */
export function chatsScreen(app, ctx, { navBar, wireNav }) {
  let chats = [];
  let found = [];
  let q = '';
  let searchTimer = null;

  app.innerHTML = `
    <section class="msgs">
      <header class="msgs-hdr glass">
        <button class="icon-btn" data-back aria-label="Back">‹</button>
        <h1>MESSAGES</h1>
        <span class="icon-btn ghost"></span>
      </header>
      <label class="msgs-search glass"><span>🔍</span><input type="search" placeholder="Search chats or find a player…" autocomplete="off" maxlength="30"></label>
      <div class="msgs-list" data-list><p class="muted center">Loading…</p></div>
    </section>
    ${navBar(true, 'messages')}`;
  wireNav();
  app.querySelector('[data-back]').onclick = () => ctx.go('home');
  const list = app.querySelector('[data-list]');
  const input = app.querySelector('input');

  const row = (c) => {
    const who = c.last ? `${c.last.mine ? 'You' : (c.kind === 'global' ? c.last.name : '')}${c.last.mine || c.kind === 'global' ? ': ' : ''}` : '';
    return `<button class="chat-row glass" data-room="${esc(c.room)}">
      ${avaOf(c)}
      <span class="cr-main"><b>${esc(titleOf(c))}</b>
        <small>${c.last ? esc(who + c.last.text) : (c.kind === 'global' ? 'Say hello to everyone' : 'No messages yet')}</small></span>
      <span class="cr-side">${c.last ? `<em>${ago(c.last.at)}</em>` : ''}${c.unread ? `<i class="cr-badge">${c.unread}</i>` : ''}</span>
    </button>`;
  };
  const userRow = (u) => `<button class="chat-row glass" data-room="${esc(u.room)}">
      ${avaOf({ kind: 'dm', peer: u, online: u.online })}
      <span class="cr-main"><b>${esc(nameOf(u))}</b><small>@${esc(u.username)} · tap to message</small></span></button>`;

  const draw = () => {
    const needle = q.toLowerCase();
    const mine = chats.filter((c) => !needle || titleOf(c).toLowerCase().includes(needle) || (c.last?.text || '').toLowerCase().includes(needle));
    const have = new Set(chats.map((c) => c.room));
    const extra = found.filter((u) => !have.has(u.room));
    list.innerHTML = (mine.map(row).join('') || (needle ? '' : '<p class="muted center">No chats yet</p>'))
      + (extra.length ? `<h3 class="sec-title small">Players</h3>${extra.map(userRow).join('')}` : '')
      + (needle.length >= 2 && !mine.length && !extra.length ? '<p class="muted center">No chats or players found</p>' : '');
  };

  const load = async () => {
    try {
      const r = await api.get('/api/chats');
      chats = r.chats;
      ctx.setUnread?.(r.unread);
      draw();
    } catch (e) { list.innerHTML = `<p class="muted center">${esc(e.message)}</p>`; }
  };

  list.onclick = (e) => {
    const b = e.target.closest('[data-room]');
    if (b) ctx.go(`chat/${b.dataset.room}`);
  };
  input.oninput = () => {
    q = input.value.trim();
    draw();
    clearTimeout(searchTimer);
    if (q.length < 2) { found = []; return; }
    searchTimer = setTimeout(async () => {
      try { found = (await api.get(`/api/users/search?q=${encodeURIComponent(q)}`)).users; draw(); } catch { /* ignore */ }
    }, 250);
  };

  ctx.onChat = () => load();
  load();
  return () => { ctx.onChat = null; clearTimeout(searchTimer); };
}

/* ------------------------------------------------------------------ */
/* Chat screen                                                         */
/* ------------------------------------------------------------------ */
export function chatScreen(app, ctx, room) {
  let lastId = 0;
  let peer = null;
  const seen = new Set();
  const isGlobal = room === 'global';

  app.innerHTML = `
    <section class="chat-screen">
      <header class="cs-hdr glass">
        <button class="icon-btn" data-back aria-label="Back">‹</button>
        <span data-ava>${isGlobal ? `<span class="ch-ava global">${GLOBAL_ICON}</span>` : '<span class="ch-ava"></span>'}</span>
        <div class="cs-title"><b data-name>${isGlobal ? 'Global Chat' : '…'}</b><small data-sub>${isGlobal ? 'Everyone online' : ''}</small></div>
        <span class="cs-tag">${isGlobal ? 'Public' : 'Private'} ⚽</span>
      </header>
      <div class="cs-log" data-log><p class="muted center">Loading…</p></div>
      <div class="cs-quick" data-quick>${QUICK.map((t) => `<button type="button" data-q="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <form class="cs-form glass" data-form>
        <input type="text" maxlength="300" placeholder="Type a message…" autocomplete="off" enterkeyhint="send">
        <button type="submit" class="cs-send" aria-label="Send">➤</button>
      </form>
    </section>`;
  document.body.classList.add('in-chat');
  ctx.chatRoom = room;
  const log = app.querySelector('[data-log]');
  const input = app.querySelector('input');
  app.querySelector('[data-back]').onclick = () => ctx.go('messages');

  const bubble = (m) => `<div class="bub ${m.mine ? 'mine' : 'theirs'}">
      ${isGlobal && !m.mine ? `<span class="bub-who">${esc(m.name)}</span>` : ''}${esc(m.text)}
      <time>${hhmm(m.at)}${m.mine ? ' ✓✓' : ''}</time></div>`;
  const add = (msgs) => {
    const fresh = msgs.filter((m) => !seen.has(m.id));
    if (!fresh.length) return;
    if (!seen.size) log.innerHTML = '';
    log.querySelector('.empty')?.remove();
    const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
    for (const m of fresh) { seen.add(m.id); lastId = Math.max(lastId, m.id); log.insertAdjacentHTML('beforeend', bubble(m)); }
    if (stick || fresh.some((m) => m.mine)) log.scrollTop = log.scrollHeight;
  };
  const empty = () => { if (!seen.size) log.innerHTML = `<p class="muted center empty">${isGlobal ? 'Be the first to say hello 👋' : 'Say hi 👋'}</p>`; };

  (async () => {
    try {
      const r = await api.get(`/api/chats/${room}/messages`);
      if (r.peer) {
        peer = r.peer;
        app.querySelector('[data-name]').textContent = nameOf(peer);
        app.querySelector('[data-ava]').innerHTML = `<span class="ch-ava">${avatarHtml({ id: peer.id, av: peer.avatarV, name: nameOf(peer) })}${r.online ? '<i class="on-dot"></i>' : ''}</span>`;
        app.querySelector('[data-sub]').innerHTML = r.online ? '<span class="ok">Online ●</span>' : 'Away';
      }
      add(r.messages);
      empty();
      ctx.refreshUnread?.();
    } catch (e) { log.innerHTML = `<p class="muted center">${esc(e.message)}</p>`; }
  })();

  const send = async (text) => {
    text = text.trim();
    if (!text) return;
    input.value = '';
    try {
      const r = await api.post(`/api/chats/${room}/messages`, { text });
      add([r.message]);
    } catch (e) { input.value = text; toast(e.message, 'error'); }
  };
  app.querySelector('[data-form]').onsubmit = (e) => { e.preventDefault(); send(input.value); input.focus(); };
  app.querySelector('[data-quick]').onclick = (e) => { const b = e.target.closest('[data-q]'); if (b) send(b.dataset.q); };

  ctx.onChat = (m) => {
    if (m.room !== room) return false;
    if (!m.echo) {
      add([{ ...m.msg, mine: false }]);
      api.get(`/api/chats/${room}/messages?after=${m.msg.id}`).catch(() => {}); // mark read
    }
    return true; // handled — no unread / toast
  };
  return () => { ctx.onChat = null; ctx.chatRoom = null; document.body.classList.remove('in-chat'); };
}
