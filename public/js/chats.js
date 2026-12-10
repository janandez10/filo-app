/**
 * Messages: chat list (Global Chat + direct chats) and the chat screen
 * (text, stickers, voice notes, video notes, replies, edit, delete, select).
 * Live updates arrive as socket events wired in app.js (ctx.onChat / ctx.onChatUpdate).
 */
import { api } from './api.js';
import { esc, avatarHtml, toast } from './ui.js';
import * as perms from './perms.js';

const GLOBAL_ICON = '🎲';
const QUICK = ['GG 👍', 'Rematch?', 'Nice move ✨', 'Good luck 🍀', 'Well played'];
const STICKERS = ['😂', '😎', '🔥', '👏', '😭', '💪', '🎲', '🏆', '👑', '🤝', '😡', '🥳', '💀', '🙏', '❤️', '👍', '🤣', '😤', '🍀', '⚡', '🎯', '🤯', '😴', '🫡'];
const MAX_UPLOAD = 10_000_000; // videos and audio files: 10 MB each
const VOICE_MAX = 120;
const VIDEO_MAX = 45;

const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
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
const whoColor = (id) => `hsl(${(id * 47 + 20) % 360} 68% var(--who-l, 66%))`;
const preview = (m) => (m.deleted ? '🚫 Message deleted' : m.kind === 'image' ? '📷 Photo' : m.kind === 'clip' ? '🎥 Video' : m.kind === 'location' ? '📍 Location' : m.kind === 'voice' ? '🎤 Voice message' : m.kind === 'video' ? '🎥 Video message' : m.kind === 'sticker' ? `${m.text} Sticker` : m.text);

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
  ctx.onChatUpdate = () => load();
  load();
  return () => { ctx.onChat = null; ctx.onChatUpdate = null; clearTimeout(searchTimer); };
}

/* ------------------------------------------------------------------ */
/* Recording helpers (MediaRecorder)                                   */
/* ------------------------------------------------------------------ */
const pickMime = (list) => list.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';

async function openRecorder({ video, maxSec, onTick, onAuto }) {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Recording is not supported on this device');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(video
      ? { audio: true, video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 } } }
      : { audio: true });
  } catch (e) {
    throw new Error(e?.name === 'NotAllowedError' ? 'Allow the microphone/camera to record' : 'Could not start the recorder');
  }
  const mime = pickMime(video ? ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']);
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), ...(video ? { videoBitsPerSecond: 280_000, audioBitsPerSecond: 32_000 } : { audioBitsPerSecond: 28_000 }) });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  let t0 = 0;
  let timer = null;
  let done = false;
  const release = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); };
  const finish = () => new Promise((resolve) => {
    if (done) return resolve(null);
    done = true;
    rec.onstop = () => {
      release();
      const type = rec.mimeType || mime || (video ? 'video/webm' : 'audio/webm');
      resolve({ blob: new Blob(chunks, { type }), mime: type, dur: Math.max(1, Math.round((Date.now() - t0) / 1000)) });
    };
    try { rec.stop(); } catch { release(); resolve(null); }
  });
  return {
    stream,
    start() {
      t0 = Date.now();
      rec.start(500);
      timer = setInterval(() => {
        const s = (Date.now() - t0) / 1000;
        onTick?.(s);
        if (s >= maxSec) { clearInterval(timer); onAuto?.(); }
      }, 250);
    },
    stop: finish,
    cancel() { done = true; try { rec.stop(); } catch { /* not started */ } release(); },
  };
}

const toBase64 = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => { const r = String(fr.result); resolve(r.slice(r.indexOf(';base64,') + 8)); }; // the mime itself may contain a comma (codecs=vp8,opus)
  fr.onerror = () => reject(new Error('Could not read the recording'));
  fr.readAsDataURL(blob);
});

/* ------------------------------------------------------------------ */
/* Chat screen                                                         */
/* ------------------------------------------------------------------ */
let playing = null; // the voice/video element currently playing

export function chatScreen(app, ctx, room) {
  const isGlobal = room === 'global';
  const meId = ctx.user?.id;
  const msgs = new Map();      // id → message
  const order = [];            // ids in display order
  let peer = null;
  let replyTo = null;          // message being replied to
  let editing = null;          // message being edited
  let selected = new Set();    // ids in selection mode
  let rec = null;              // active recorder {kind, handle}
  let hidden = new Set();
  try { hidden = new Set(JSON.parse(localStorage.getItem(`ll_hide_${room}`) || '[]')); } catch { /* ignore */ }
  const saveHidden = () => { try { localStorage.setItem(`ll_hide_${room}`, JSON.stringify([...hidden].slice(-400))); } catch { /* ignore */ } };

  app.innerHTML = `
    <section class="chat-screen">
      <header class="cs-hdr glass" data-hdr>
        <button class="icon-btn" data-back aria-label="Back">‹</button>
        <span data-ava>${isGlobal ? `<span class="ch-ava global">${GLOBAL_ICON}</span>` : '<span class="ch-ava"></span>'}</span>
        <div class="cs-title"><b data-name>${isGlobal ? 'Global Chat' : '…'}</b><small data-sub>${isGlobal ? 'Everyone online · Ludo League' : ''}</small></div>
        <span class="cs-tag">${isGlobal ? 'Public' : 'Private'} 🎲</span>
      </header>
      <header class="cs-hdr glass cs-sel" data-selbar hidden>
        <button class="icon-btn" data-sel-x aria-label="Cancel selection">✕</button>
        <b class="cs-selcount" data-selcount>0</b>
        <button class="sel-act" data-sel-reply title="Reply">↩</button>
        <button class="sel-act" data-sel-copy title="Copy">⧉</button>
        <button class="sel-act" data-sel-del title="Delete">🗑</button>
      </header>
      <div class="cs-log" data-log><p class="muted center">Loading…</p></div>
      <button class="cs-down" data-down hidden aria-label="Jump to latest">⌄</button>
      ${isGlobal ? '' : `<div class="cs-quick" data-quick>${QUICK.map((t) => `<button type="button" data-q="${esc(t)}">${esc(t)}</button>`).join('')}</div>`}
      <div class="cs-ctx" data-ctx hidden></div>
      <div class="cs-stickers" data-stickers hidden>${STICKERS.map((s) => `<button type="button" data-stk="${s}">${s}</button>`).join('')}</div>
      <form class="cs-form glass" data-form>
        <button type="button" class="cs-ico" data-stk-toggle aria-label="Stickers">😊</button>
        <input type="text" maxlength="300" placeholder="Message" autocomplete="off" enterkeyhint="send" data-input>
        <button type="button" class="cs-ico" data-attach aria-label="Attach">📎</button>
        <button type="button" class="cs-ico" data-camera aria-label="Take a photo">📷</button>
        <button type="submit" class="cs-send" data-send aria-label="Voice message">🎤</button>
      </form>
      <div class="cs-rec glass" data-rec hidden>
        <button type="button" class="cs-ico" data-rec-cancel aria-label="Discard">🗑</button>
        <i class="rec-dot"></i><span class="rec-time" data-rec-time>0:00</span><span class="rec-hint">Recording… tap ➤ to send</span>
        <button type="button" class="cs-send" data-rec-send aria-label="Send voice message">➤</button>
      </div>
    </section>`;
  document.body.classList.add('in-chat');
  ctx.chatRoom = room;

  const $ = (sel) => app.querySelector(sel);
  const log = $('[data-log]');
  const input = $('[data-input]');
  const form = $('[data-form]');
  const sendBtn = $('[data-send]');
  const ctxBar = $('[data-ctx]');
  const stickersEl = $('[data-stickers]');
  const recBar = $('[data-rec]');
  const down = $('[data-down]');
  $('[data-back]').onclick = () => ctx.go('messages');

  /* ---------- rendering ---------- */
  const find = (id) => msgs.get(Number(id));
  const mineOf = (m) => m.from === meId;
  const bodyHtml = (m) => {
    if (m.deleted) return '<span class="txt gone">🚫 This message was deleted</span>';
    if (m.kind === 'sticker') return `<div class="stk">${esc(m.text)}</div>`;
    if (m.kind === 'image') return `<img class="pic" src="${esc(m.media)}" alt="Photo" loading="lazy" data-pic draggable="false">`;
    if (m.kind === 'clip') return `<video class="clipv" controls playsinline preload="metadata" src="${esc(m.media)}#t=0.1"></video>`;
    if (m.kind === 'location') {
      const [la, lo] = m.text.split(',');
      return `<a class="loc" href="https://www.google.com/maps?q=${esc(la)},${esc(lo)}" target="_blank" rel="noopener"><span class="loc-ico">📍</span><span><b>Location</b><small>${esc(Number(la).toFixed(5))}, ${esc(Number(lo).toFixed(5))}</small><u>Open in maps</u></span></a>`;
    }
    if (m.kind === 'voice') {
      return `<div class="vn" data-vn><button type="button" class="vn-play" data-play aria-label="Play">▶</button>
        <input type="range" class="vn-bar" min="0" max="1000" value="0" data-bar aria-label="Seek"><span class="vn-dur" data-dur>${mmss(m.dur)}</span>
        <audio preload="none" src="${esc(m.media)}"></audio></div>`;
    }
    if (m.kind === 'video') {
      return `<div class="vdn" data-vdn><video playsinline preload="metadata" src="${esc(m.media)}#t=0.1"></video>
        <span class="vdn-play" data-vplay>▶</span><span class="vdn-dur">${mmss(m.dur)}</span></div>`;
    }
    return `<span class="txt">${esc(m.text)}</span>`;
  };
  const rowHtml = (m, first) => {
    const mine = mineOf(m);
    const showWho = isGlobal && !mine;
    const quote = m.reply && !m.deleted
      ? `<div class="quote" data-quote="${m.reply.id}"><b style="color:${m.reply.id ? 'inherit' : 'inherit'}">${esc(m.reply.name || 'Message')}</b><span>${esc(m.reply.text || '')}</span></div>` : '';
    return `<div class="row ${mine ? 'mine' : 'theirs'}${first ? ' first' : ''}${selected.has(m.id) ? ' sel' : ''}" data-id="${m.id}">
      ${showWho ? (first ? `<span class="ch-ava sm" data-prof>${avatarHtml({ id: m.from, av: m.av, name: m.name })}</span>` : '<span class="ch-ava sm ghost"></span>') : ''}
      <div class="bub ${m.kind === 'sticker' && !m.deleted ? 'sticker' : ''}${(m.kind === 'image' || m.kind === 'clip') && !m.deleted ? ' media' : ''}${m.deleted ? ' deleted' : ''}">
        ${showWho && first ? `<span class="bub-who" style="color:${whoColor(m.from)}">${esc(m.name)}</span>` : ''}
        ${quote}${bodyHtml(m)}
        <time>${m.edited && !m.deleted ? 'edited ' : ''}${hhmm(m.at)}${mine && !m.deleted ? ' ✓✓' : ''}</time>
      </div></div>`;
  };
  const firstOfGroup = (idx) => idx === 0 || msgs.get(order[idx - 1])?.from !== msgs.get(order[idx])?.from || msgs.get(order[idx - 1])?.deleted;
  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 140;
  const toBottom = () => { log.scrollTop = log.scrollHeight; };

  const add = (list) => {
    const fresh = list.filter((m) => !msgs.has(m.id) && !hidden.has(m.id));
    if (!fresh.length) return;
    if (!order.length) log.innerHTML = '';
    const stick = nearBottom() || fresh.some(mineOf);
    for (const m of fresh) {
      msgs.set(m.id, m);
      order.push(m.id);
      log.insertAdjacentHTML('beforeend', rowHtml(m, firstOfGroup(order.length - 1)));
    }
    if (stick) toBottom(); else down.hidden = false;
  };
  const update = (m) => {
    if (hidden.has(m.id)) return;
    if (!msgs.has(m.id)) return add([m]);
    msgs.set(m.id, m);
    const el = log.querySelector(`[data-id="${m.id}"]`);
    if (!el) return;
    if (playing && el.contains(playing)) { playing.pause(); playing = null; }
    const first = el.classList.contains('first');
    el.outerHTML = rowHtml(m, first);
    // quotes of this message elsewhere
    log.querySelectorAll(`[data-quote="${m.id}"] span`).forEach((s) => { s.textContent = preview(m); });
  };
  const emptyNote = () => { if (!order.length) log.innerHTML = `<p class="muted center empty">${isGlobal ? 'Be the first to say hello 👋' : 'Say hi 👋'}</p>`; };

  /* ---------- load ---------- */
  (async () => {
    try {
      const r = await api.get(`/api/chats/${room}/messages`);
      if (r.peer) {
        peer = r.peer;
        $('[data-name]').textContent = nameOf(peer);
        $('[data-ava]').innerHTML = `<span class="ch-ava">${avatarHtml({ id: peer.id, av: peer.avatarV, name: nameOf(peer) })}${r.online ? '<i class="on-dot"></i>' : ''}</span>`;
        $('[data-sub]').innerHTML = r.online ? '<span class="ok">Online ●</span>' : 'Away';
      }
      add(r.messages);
      emptyNote();
      toBottom();
      ctx.refreshUnread?.();
    } catch (e) { log.innerHTML = `<p class="muted center">${esc(e.message)}</p>`; }
  })();

  /* ---------- sending ---------- */
  const post = async (payload) => {
    try {
      const r = await api.post(`/api/chats/${room}/messages`, { ...payload, replyTo: replyTo?.id });
      clearCtx();
      add([r.message]);
      return true;
    } catch (e) { toast(e.message, 'error'); return false; }
  };
  const sendText = async () => {
    const text = input.value.trim();
    if (!text) return;
    if (editing) {
      const target = editing;
      input.value = '';
      clearCtx();
      syncSend();
      try {
        const r = await api.post(`/api/chats/${room}/messages/${target.id}/edit`, { text });
        update(r.message);
        toast('Message edited', 'info');
      } catch (e) { toast(e.message, 'error'); }
      return;
    }
    input.value = '';
    syncSend();
    if (!(await post({ kind: 'text', text }))) { input.value = text; syncSend(); }
  };
  const syncSend = () => {
    const has = input.value.trim().length > 0;
    sendBtn.textContent = has ? '➤' : '🎤';
    sendBtn.dataset.mode = has ? 'text' : 'mic';
    sendBtn.setAttribute('aria-label', has ? 'Send' : 'Voice message');
  };
  input.addEventListener('input', syncSend);
  syncSend();

  form.onsubmit = (e) => {
    e.preventDefault();
    if (sendBtn.dataset.mode === 'text') { sendText(); input.focus(); } else startVoice();
  };
  const quick = $('[data-quick]');
  if (quick) quick.onclick = (e) => { const b = e.target.closest('[data-q]'); if (b) post({ kind: 'text', text: b.dataset.q }); };

  /* stickers */
  $('[data-stk-toggle]').onclick = () => { stickersEl.hidden = !stickersEl.hidden; };
  stickersEl.onclick = async (e) => {
    const b = e.target.closest('[data-stk]');
    if (!b) return;
    stickersEl.hidden = true;
    await post({ kind: 'sticker', text: b.dataset.stk });
  };

  /* reply / edit context bar */
  const showCtx = (kind, m) => {
    ctxBar.hidden = false;
    ctxBar.className = `cs-ctx ${kind}`;
    ctxBar.innerHTML = `<div><b>${kind === 'edit' ? '✏️ Editing message' : `↩ ${esc(mineOf(m) ? 'You' : m.name)}`}</b><span>${esc(preview(m))}</span></div><button type="button" data-ctx-x aria-label="Cancel">✕</button>`;
    ctxBar.querySelector('[data-ctx-x]').onclick = () => { if (editing) input.value = ''; clearCtx(); syncSend(); };
  };
  const clearCtx = () => { replyTo = null; editing = null; ctxBar.hidden = true; ctxBar.innerHTML = ''; };
  const startReply = (m) => { editing = null; replyTo = { id: m.id }; showCtx('reply', m); input.focus(); };
  const startEdit = (m) => { replyTo = null; editing = m; showCtx('edit', m); input.value = m.text; syncSend(); input.focus(); };

  /* ---------- voice note ---------- */
  const tickRec = (s) => { $('[data-rec-time]').textContent = mmss(s); };
  async function startVoice() {
    if (rec) return;
    if (!(await ensurePerm('mic'))) return;
    try {
      const handle = await openRecorder({ video: false, maxSec: VOICE_MAX, onTick: tickRec, onAuto: () => finishVoice(true) });
      rec = { kind: 'voice', handle };
      form.hidden = true;
      recBar.hidden = false;
      tickRec(0);
      handle.start();
    } catch (e) { toast(e.message, 'error'); }
  }
  async function finishVoice(send) {
    if (!rec || rec.kind !== 'voice') return;
    const { handle } = rec;
    rec = null;
    recBar.hidden = true;
    form.hidden = false;
    if (!send) { handle.cancel(); return; }
    const out = await handle.stop();
    if (!out || out.dur < 1 || !out.blob.size) return;
    toast('Sending voice message…', 'info', 1500);
    try { await post({ kind: 'voice', mime: out.mime, data: await toBase64(out.blob), dur: out.dur }); } catch (e) { toast(e.message, 'error'); }
  }
  $('[data-rec-send]').onclick = () => finishVoice(true);
  $('[data-rec-cancel]').onclick = () => finishVoice(false);

  /* ---------- video note ---------- */
  async function openVideoRecorder() {
    if (rec) return;
    if (!(await ensurePerm('camera')) || !(await ensurePerm('mic'))) return;
    const ov = document.createElement('div');
    ov.className = 'vrec';
    ov.innerHTML = `<div class="vrec-box"><div class="vrec-ring" data-ring><video muted playsinline autoplay></video></div>
      <div class="vrec-time" data-vtime>Tap the red button to record</div>
      <div class="vrec-btns"><button type="button" class="vrec-x" data-vx aria-label="Cancel">✕</button>
      <button type="button" class="vrec-rec" data-vrec aria-label="Record"></button><span class="vrec-sp"></span></div></div>`;
    document.body.append(ov);
    let handle = null;
    let state = 'preview';
    const close = () => { handle?.cancel(); handle = null; ov.remove(); rec = null; };
    try {
      handle = await openRecorder({
        video: true, maxSec: VIDEO_MAX,
        onTick: (s) => { ov.querySelector('[data-vtime]').textContent = `● ${mmss(s)} / ${mmss(VIDEO_MAX)}`; },
        onAuto: () => stopAndSend(),
      });
    } catch (e) { ov.remove(); toast(e.message, 'error'); return; }
    rec = { kind: 'video', handle };
    ov.querySelector('video').srcObject = handle.stream;
    async function stopAndSend() {
      if (state !== 'recording') return;
      state = 'sending';
      const h = handle;
      handle = null;
      ov.querySelector('[data-vtime]').textContent = 'Sending…';
      const out = await h.stop();
      ov.remove();
      rec = null;
      if (!out || !out.blob.size) return;
      try { await post({ kind: 'video', mime: out.mime, data: await toBase64(out.blob), dur: out.dur }); } catch (e) { toast(e.message, 'error'); }
    }
    ov.querySelector('[data-vx]').onclick = close;
    ov.querySelector('[data-vrec]').onclick = (e) => {
      if (state === 'preview') {
        state = 'recording';
        e.currentTarget.classList.add('on');
        ov.querySelector('[data-ring]').classList.add('on');
        handle.start();
      } else stopAndSend();
    };
  }

  /* ---------- permissions, attachments, camera ---------- */
  async function ensurePerm(kind) {
    if (perms.appNeedsUpdate()) { toast('Install the latest Ludo League app to use this', 'error', 4000); return false; }
    const st = await perms.status();
    if (st[kind] === true) return true;
    const ok = await perms.ask(kind);
    if (!ok) toast('Not allowed. Turn it on in Account → Permissions', 'error', 4000);
    return ok;
  }
  const readB64 = toBase64;
  const mediaDuration = (file, tag) => new Promise((resolve) => {
    const el = document.createElement(tag);
    const url = URL.createObjectURL(file);
    const done = (d) => { URL.revokeObjectURL(url); resolve(isFinite(d) && d > 0 ? Math.round(d) : 1); };
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(1);
    setTimeout(() => done(1), 4000);
    el.src = url;
  });
  async function compressImage(file) {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch { throw new Error('That picture format is not supported'); }
    const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    let q = 0.78; let blob;
    do { blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q)); q -= 0.12; } while (blob && blob.size > 2_700_000 && q > 0.3);
    if (!blob) throw new Error('Could not prepare the picture');
    return blob;
  }
  /** Videos / audio up to 10 MB: sent in 1 MB parts with a progress bar. */
  async function uploadLarge(file, kind, dur, label) {
    if (file.size > MAX_UPLOAD) throw new Error(`That ${label} is ${(file.size / 1e6).toFixed(1)} MB — the limit is 10 MB`);
    const bar = document.createElement('div');
    bar.className = 'up-bar';
    bar.innerHTML = `<span data-t>Uploading ${label}… 0%</span><i><b></b></i><button type="button" aria-label="Cancel">✕</button>`;
    app.querySelector('.chat-screen').append(bar);
    let cancelled = false;
    bar.querySelector('button').onclick = () => { cancelled = true; };
    const set = (p) => { bar.querySelector('[data-t]').textContent = `Uploading ${label}… ${p}%`; bar.querySelector('b').style.width = `${p}%`; };
    try {
      const st = await api.post(`/api/chats/${room}/upload`, { kind, mime: file.type || 'application/octet-stream', size: file.size, dur });
      for (let i = 0; i < st.parts; i++) {
        if (cancelled) throw new Error('Upload cancelled');
        const data = await toBase64(file.slice(i * st.part, (i + 1) * st.part));
        for (let tries = 0; ; tries++) {
          try { await api.post(`/api/chats/${room}/upload/${st.id}/chunk/${i}`, { data }); break; } catch (e) { if (tries >= 3 || cancelled) throw e; await new Promise((r) => setTimeout(r, 800 * (tries + 1))); }
        }
        set(Math.round(((i + 1) / st.parts) * 100));
      }
      const r = await api.post(`/api/chats/${room}/upload/${st.id}/finish`, { kind, dur, replyTo: replyTo?.id });
      clearCtx();
      add([r.message]);
    } finally { bar.remove(); }
  }
  async function sendFile(file) {
    if (!file) return;
    try {
      if (file.type.startsWith('image/')) {
        toast('Sending photo…', 'info', 1500);
        const blob = await compressImage(file);
        await post({ kind: 'image', mime: 'image/jpeg', data: await readB64(blob) });
      } else if (file.type.startsWith('video/')) {
        await uploadLarge(file, 'clip', await mediaDuration(file, 'video'), 'video');
      } else if (file.type.startsWith('audio/')) {
        await uploadLarge(file, 'voice', await mediaDuration(file, 'audio'), 'audio');
      } else throw new Error('Only photos, videos and audio can be sent');
    } catch (e) { toast(e.message, 'error', 4000); }
  }
  function pickFile(accept, capture) {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    if (capture) inp.setAttribute('capture', 'environment');
    inp.style.display = 'none';
    document.body.append(inp);
    inp.onchange = () => { const f = inp.files?.[0]; inp.remove(); sendFile(f); };
    inp.click();
    setTimeout(() => inp.remove(), 120_000);
  }
  async function sendLocation() {
    if (!(await ensurePerm('location'))) return;
    toast('Getting your location…', 'info', 2500);
    navigator.geolocation.getCurrentPosition(
      (pos) => post({ kind: 'location', text: `${pos.coords.latitude.toFixed(6)},${pos.coords.longitude.toFixed(6)}` }),
      () => toast('Could not get your location — is GPS on?', 'error', 4000),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
    );
  }
  $('[data-camera]').onclick = async () => { if (await ensurePerm('camera')) pickFile('image/*', true); };
  $('[data-attach]').onclick = (e) => {
    closeMenu();
    const r = e.currentTarget.getBoundingClientRect();
    menuEl = document.createElement('div');
    menuEl.className = 'msg-menu attach';
    menuEl.innerHTML = [['gal', '🖼️', 'Photos & videos'], ['aud', '🎵', 'Audio file'], ['vid', '🎥', 'Video message'], ['loc', '📍', 'My location']]
      .map(([k, ic, t]) => `<button type="button" data-att="${k}"><i>${ic}</i>${t}</button>`).join('');
    document.body.append(menuEl);
    const w = menuEl.offsetWidth; const h = menuEl.offsetHeight;
    menuEl.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
    menuEl.style.top = `${Math.max(8, r.top - h - 10)}px`;
    menuEl.onclick = async (ev) => {
      const b = ev.target.closest('[data-att]');
      if (!b) return;
      closeMenu();
      if (b.dataset.att === 'gal') { if (await ensurePerm('storage')) pickFile('image/*,video/*'); }
      else if (b.dataset.att === 'aud') { if (await ensurePerm('storage')) pickFile('audio/*'); }
      else if (b.dataset.att === 'vid') openVideoRecorder();
      else sendLocation();
    };
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  };
  const viewer = (src) => {
    const v = document.createElement('div');
    v.className = 'pic-viewer';
    v.innerHTML = `<img src="${esc(src)}" alt="Photo"><button type="button" aria-label="Close">✕</button>`;
    v.onclick = () => v.remove();
    document.body.append(v);
  };

  /* ---------- playback ---------- */
  const playMedia = (el) => {
    if (playing && playing !== el) playing.pause();
    if (el.paused) { el.play().catch(() => toast('Could not play this recording', 'error')); playing = el; } else el.pause();
  };
  log.addEventListener('click', (e) => {
    if (swallow) { swallow = false; return; }
    const row = e.target.closest('.row');
    if (selected.size && row) { toggleSel(Number(row.dataset.id)); return; }
    const q = e.target.closest('[data-quote]');
    if (q) {
      const target = log.querySelector(`[data-id="${q.dataset.quote}"]`);
      if (target) { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); target.classList.add('flash'); setTimeout(() => target.classList.remove('flash'), 1200); }
      return;
    }
    const pic = e.target.closest('[data-pic]');
    if (pic) { viewer(pic.getAttribute('src')); return; }
    const vn = e.target.closest('[data-vn]');
    if (vn && e.target.closest('[data-play]')) { playMedia(vn.querySelector('audio')); return; }
    const vd = e.target.closest('[data-vdn]');
    if (vd) { const v = vd.querySelector('video'); v.muted = false; playMedia(v); }
  });
  const wirePlayers = (root) => {
    root.querySelectorAll('[data-vn]:not([data-w])').forEach((vn) => {
      vn.dataset.w = '1';
      const a = vn.querySelector('audio'); const bar = vn.querySelector('[data-bar]'); const btn = vn.querySelector('[data-play]'); const dur = vn.querySelector('[data-dur]');
      const total = Number(dur.textContent.split(':')[0]) * 60 + Number(dur.textContent.split(':')[1]);
      a.addEventListener('timeupdate', () => { const d = isFinite(a.duration) ? a.duration : total; bar.value = (a.currentTime / d) * 1000; dur.textContent = mmss(a.paused && !a.currentTime ? total : a.currentTime); });
      a.addEventListener('play', () => { btn.textContent = '❚❚'; });
      a.addEventListener('pause', () => { btn.textContent = '▶'; });
      a.addEventListener('ended', () => { btn.textContent = '▶'; bar.value = 0; a.currentTime = 0; dur.textContent = mmss(total); });
      bar.addEventListener('input', () => { const d = isFinite(a.duration) ? a.duration : total; a.currentTime = (bar.value / 1000) * d; });
    });
    root.querySelectorAll('[data-vdn]:not([data-w])').forEach((vd) => {
      vd.dataset.w = '1';
      const v = vd.querySelector('video'); const ic = vd.querySelector('[data-vplay]');
      v.addEventListener('play', () => { ic.hidden = true; });
      v.addEventListener('pause', () => { ic.hidden = false; });
      v.addEventListener('ended', () => { ic.hidden = false; v.currentTime = 0; });
    });
  };
  new MutationObserver(() => wirePlayers(log)).observe(log, { childList: true, subtree: true });

  /* ---------- long-press menu ---------- */
  let swallow = false;
  let menuEl = null;
  const closeMenu = () => { menuEl?.remove(); menuEl = null; document.removeEventListener('pointerdown', outside, true); };
  const outside = (e) => { if (menuEl && !menuEl.contains(e.target)) { closeMenu(); swallow = true; setTimeout(() => { swallow = false; }, 300); } };

  function openMenu(id, x, y) {
    const m = find(id);
    if (!m) return;
    closeMenu();
    const mine = mineOf(m);
    const items = [];
    if (!m.deleted) items.push(['reply', '↩', 'Reply']);
    if (!m.deleted && m.kind === 'text') items.push(['copy', '⧉', 'Copy']);
    if (mine && !m.deleted && m.kind === 'text') items.push(['edit', '✏️', 'Edit']);
    items.push(['select', '☑', 'Select']);
    items.push(['delete', '🗑', mine && !m.deleted ? 'Delete' : 'Delete for me']);
    menuEl = document.createElement('div');
    menuEl.className = 'msg-menu';
    menuEl.innerHTML = items.map(([k, ic, t]) => `<button type="button" data-act="${k}"><i>${ic}</i>${t}</button>`).join('');
    document.body.append(menuEl);
    const w = menuEl.offsetWidth; const h = menuEl.offsetHeight;
    menuEl.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2))}px`;
    menuEl.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, y - h - 12 < 8 ? y + 12 : y - h - 12))}px`;
    menuEl.onclick = async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      closeMenu();
      const act = b.dataset.act;
      if (act === 'reply') startReply(m);
      else if (act === 'copy') copyText([m]);
      else if (act === 'edit') startEdit(m);
      else if (act === 'select') { toggleSel(m.id); }
      else if (act === 'delete') deleteMessages([m]);
    };
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  }

  let pressTimer = null;
  let pressStart = null;
  log.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('input,[data-play],.clipv,a.loc')) return;
    const row = e.target.closest('.row');
    if (!row || e.pointerType === 'mouse') return;
    pressStart = { x: e.clientX, y: e.clientY };
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      pressTimer = null;
      swallow = true;
      if (navigator.vibrate) navigator.vibrate(15);
      if (selected.size) toggleSel(Number(row.dataset.id)); else openMenu(row.dataset.id, pressStart.x, pressStart.y);
    }, 420);
  });
  const cancelPress = () => { clearTimeout(pressTimer); pressTimer = null; };
  log.addEventListener('pointermove', (e) => { if (pressTimer && pressStart && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) > 10) cancelPress(); });
  log.addEventListener('pointerup', () => { cancelPress(); setTimeout(() => { swallow = false; }, 350); });
  log.addEventListener('pointercancel', cancelPress);
  log.addEventListener('scroll', cancelPress, { passive: true });
  log.addEventListener('contextmenu', (e) => {           // right click on PC / long press on some phones
    const row = e.target.closest('.row');
    if (!row) return;
    e.preventDefault();
    if (e.pointerType === 'touch' || pressTimer === null && swallow) return;
    openMenu(row.dataset.id, e.clientX, e.clientY);
  });
  log.addEventListener('scroll', () => { down.hidden = nearBottom(); });
  down.onclick = () => { toBottom(); down.hidden = true; };

  /* ---------- selection ---------- */
  const syncSelUI = () => {
    const n = selected.size;
    $('[data-hdr]').hidden = n > 0;
    $('[data-selbar]').hidden = n === 0;
    $('[data-selcount]').textContent = `${n} selected`;
    $('[data-sel-reply]').hidden = n !== 1 || find([...selected][0])?.deleted;
    log.querySelectorAll('.row').forEach((r) => r.classList.toggle('sel', selected.has(Number(r.dataset.id))));
  };
  function toggleSel(id) {
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    syncSelUI();
  }
  const clearSel = () => { selected = new Set(); syncSelUI(); };
  $('[data-sel-x]').onclick = clearSel;
  const selMsgs = () => [...selected].map(find).filter(Boolean);
  $('[data-sel-reply]').onclick = () => { const m = selMsgs()[0]; clearSel(); if (m) startReply(m); };
  $('[data-sel-copy]').onclick = () => { copyText(selMsgs()); clearSel(); };
  $('[data-sel-del]').onclick = () => deleteMessages(selMsgs());

  /* ---------- copy / delete ---------- */
  async function copyText(list) {
    const text = list.filter((m) => m.kind === 'text' && !m.deleted).map((m) => (list.length > 1 ? `${mineOf(m) ? 'You' : m.name}: ${m.text}` : m.text)).join('\n');
    if (!text) { toast('Nothing to copy', 'info'); return; }
    try { await navigator.clipboard.writeText(text); } catch {
      const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
    }
    toast('Copied', 'info', 1500);
  }

  const askDelete = ({ count, mineCount }) => new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'del-ov';
    const partial = mineCount > 0 && mineCount < count;
    ov.innerHTML = `<div class="del-box"><h3>Delete ${count > 1 ? `${count} messages` : 'message'}?</h3>
      ${partial ? `<p class="del-note">"Delete for everyone" only removes your own ${mineCount} message${mineCount > 1 ? 's' : ''}. Other people's messages are removed for you only.</p>` : ''}
      ${mineCount ? '<button type="button" class="del-all" data-d="all">Delete for everyone</button>' : ''}
      <button type="button" class="del-me" data-d="me">Delete for me</button>
      <button type="button" class="del-no" data-d="no">Cancel</button></div>`;
    ov.onclick = (e) => {
      const b = e.target.closest('[data-d]');
      if (b || e.target === ov) { ov.remove(); resolve(b && b.dataset.d !== 'no' ? b.dataset.d : null); }
    };
    document.body.append(ov);
  });

  async function deleteMessages(list) {
    list = list.filter(Boolean);
    if (!list.length) return;
    const mineList = list.filter((m) => mineOf(m) && !m.deleted);
    const choice = await askDelete({ count: list.length, mineCount: mineList.length });
    if (!choice) return;
    clearSel();
    if (choice === 'me' || (choice === 'all' && !mineList.length)) {
      for (const m of list) { hidden.add(m.id); log.querySelector(`[data-id="${m.id}"]`)?.remove(); msgs.delete(m.id); const i = order.indexOf(m.id); if (i >= 0) order.splice(i, 1); }
      saveHidden();
      toast(list.length > 1 ? 'Messages deleted for you' : 'Message deleted for you', 'info', 1800);
      emptyNote();
      return;
    }
    let ok = 0;
    for (const m of list) {
      if (!mineList.includes(m)) { // someone else's message: it can only disappear for you
        hidden.add(m.id); log.querySelector(`[data-id="${m.id}"]`)?.remove(); msgs.delete(m.id); const i = order.indexOf(m.id); if (i >= 0) order.splice(i, 1);
        continue;
      }
      try { const r = await api.post(`/api/chats/${room}/messages/${m.id}/delete`, {}); update(r.message); ok++; } catch (e) { toast(e.message, 'error'); }
    }
    saveHidden();
    emptyNote();
    if (ok) toast(ok > 1 ? `${ok} messages deleted` : 'Message deleted', 'info', 1800);
  }

  /* ---------- live events ---------- */
  ctx.onChat = (m) => {
    if (m.room !== room) return false;
    if (!m.echo) {
      add([m.msg]);
      api.get(`/api/chats/${room}/messages?after=${m.msg.id}`).catch(() => {}); // mark read
    }
    return true;
  };
  ctx.onChatUpdate = (m) => {
    if (m.room !== room) return false;
    update(m.msg);
    return true;
  };

  return () => {
    ctx.onChat = null; ctx.onChatUpdate = null; ctx.chatRoom = null;
    document.body.classList.remove('in-chat');
    closeMenu();
    if (rec) { rec.handle.cancel(); rec = null; }
    document.querySelectorAll('.vrec,.del-ov').forEach((e) => e.remove());
    if (playing) { playing.pause(); playing = null; }
  };
}
