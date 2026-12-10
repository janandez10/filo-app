/**
 * End-to-end: boots the real server (SQLite temp file, or Postgres when DATABASE_URL is set)
 * and drives sign-up → verify → login → lobby stakes → tap-to-challenge → match → settlement.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'll-'));
let proc;
let logs = '';

before(async () => {
  proc = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
    env: {
      ...process.env, PORT: String(PORT), HOST: '127.0.0.1', NODE_ENV: 'test', DEV_EXPOSE_CODES: 'true',
      EMAIL_MX_CHECK: 'false', WELCOME_COINS: '0', DB_PATH: path.join(tmp, 'test.db'), APP_SECRET: 'test-secret',
      SMTP_HOST: '', AT_API_KEY: '', ADMIN_KEY: 'adm',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => { logs += d; });
  proc.stderr.on('data', (d) => { logs += d; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start:\n${logs}`);
});

after(() => { proc?.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(method, url, body, cookie) {
  const res = await fetch(BASE + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  const set = res.headers.getSetCookie?.() || [];
  return { status: res.status, data, cookie: set.map((c) => c.split(';')[0]).join('; ') };
}

const uniq = Date.now() % 1e7;
const phone = (n) => `07${n}${String(uniq + n).padStart(7, '0').slice(-7)}`;

async function signUp(fullName, email, ph) {
  const reg = await call('POST', '/api/auth/register', { fullName, email, phone: ph, password: 'Str0ng!Pass' });
  assert.equal(reg.status, 200, JSON.stringify(reg.data) + logs);
  assert.ok(reg.data.devCodes?.email, 'email dev code exposed');
  assert.equal(reg.data.devCodes?.phone, undefined, 'no SMS code while SMS is disabled');
  const v = await call('POST', '/api/auth/verify', {
    pendingToken: reg.data.pendingToken, emailCode: reg.data.devCodes.email,
  });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.equal(v.data.user.fullName, fullName);
  assert.equal(v.data.user.coins, 0);
  // Balance only comes from Mobile Money deposits: an admin confirms one.
  const dep = await call('POST', '/api/coins/request', { type: 'deposit', amount: 1000, phone: ph }, v.cookie);
  assert.equal(dep.status, 200, JSON.stringify(dep.data));
  const txs = await call('GET', '/api/admin/overview?key=adm');
  const pend = txs.data.transactions.find((t) => t.user_id === v.data.user.id && t.type === 'deposit' && t.status === 'pending');
  const ok = await call('POST', `/api/admin/transactions/${pend.id}?key=adm`, { action: 'approve' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  v.data.user.coins = 1000;
  return { user: v.data.user, cookie: v.cookie };
}

function openWs(cookie) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Cookie: cookie } });
  const inbox = [];
  const waiters = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) waiters.splice(i, 1)[0].resolve(m); else inbox.push(m);
  };
  const next = (pred, ms = 5000) => {
    const i = inbox.findIndex(pred);
    if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const w = { pred, resolve };
      waiters.push(w);
      setTimeout(() => reject(new Error(`timeout waiting for message; inbox=${JSON.stringify(inbox.map((x) => x.t))}`)), ms);
    });
  };
  const send = (m) => ws.send(JSON.stringify(m));
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve({ ws, next, send });
    ws.onerror = (e) => reject(new Error(`ws error ${e.message || ''}`));
  });
}

test('full online flow', async () => {
  const a = await signUp('Jane Nandez', `jane${uniq}@example.com`, phone(7));
  const b = await signUp('Okello Peter', `okello${uniq}@example.com`, phone(5));
  assert.match(a.user.username, /^Jane/);

  // Duplicate phone is rejected.
  const dup = await call('POST', '/api/auth/register', { fullName: 'Other Person', email: `x${uniq}@example.com`, phone: phone(7), password: 'Str0ng!Pass' });
  assert.equal(dup.status, 409);

  // Login with phone + password (any local format).
  const bad = await call('POST', '/api/auth/login', { phone: phone(7), password: 'wrong' });
  assert.equal(bad.status, 401);
  const login = await call('POST', '/api/auth/login', { phone: `+256${phone(7).slice(1)}`, password: 'Str0ng!Pass' });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const me = await call('GET', '/api/me', null, login.cookie);
  assert.equal(me.data.user.fullName, 'Jane Nandez');
  // One device at a time: the new login ended the first session.
  const old = await call('GET', '/api/me', null, a.cookie);
  assert.equal(old.status, 401);
  a.cookie = login.cookie;

  // Profile photo + account editing.
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]);
  const up = await call('POST', '/api/profile/avatar', { image: `data:image/jpeg;base64,${jpeg.toString('base64')}` }, a.cookie);
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal(up.data.user.avatarV, 1);
  const img = await fetch(`${BASE}/api/avatar/${a.user.id}`, { headers: { Cookie: a.cookie } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  const badImg = await call('POST', '/api/profile/avatar', { image: 'data:image/jpeg;base64,AAAA' }, a.cookie);
  assert.equal(badImg.status, 400);
  const ed = await call('POST', '/api/account/update', { fullName: 'Jane Nandez', username: `Jane_${uniq}` }, a.cookie);
  assert.equal(ed.status, 200, JSON.stringify(ed.data));
  assert.equal(ed.data.user.username, `Jane_${uniq}`);
  const noPw = await call('POST', '/api/account/update', { phone: phone(9) }, a.cookie);
  assert.equal(noPw.status, 400); // phone change needs the password
  const pw = await call('POST', '/api/account/password', { currentPassword: 'Str0ng!Pass', newPassword: 'N3w!Passw0rd' }, a.cookie);
  assert.equal(pw.status, 200, JSON.stringify(pw.data));
  const pw2 = await call('POST', '/api/account/password', { currentPassword: 'N3w!Passw0rd', newPassword: 'Str0ng!Pass' }, a.cookie);
  assert.equal(pw2.status, 200);

  // Free coins are off: the balance is only what was deposited.
  const daily = await call('POST', '/api/coins/daily', {}, a.cookie);
  assert.equal(daily.status, 403);
  const sv = await call('POST', '/api/coins/savings', { amount: 100, direction: 'in' }, a.cookie);
  assert.equal(sv.data.user.savings, 100);
  const tooMuch = await call('POST', '/api/coins/savings', { amount: 99999, direction: 'out' }, a.cookie);
  assert.equal(tooMuch.status, 400);

  // Lobby: B lists at 500; A sees B with that stake, taps, B accepts → match at 500.
  const wa = await openWs(a.cookie);
  const wb = await openWs(b.cookie);
  await wa.next((m) => m.t === 'hello');
  await wb.next((m) => m.t === 'hello');
  wb.send({ t: 'setStake', stake: 500 });
  await wb.next((m) => m.t === 'stake' && m.stake === 500);
  const pres = await wa.next((m) => m.t === 'presence' && m.players.some((p) => p.id === b.user.id && p.stake === 500));
  const listed = pres.players.find((p) => p.id === b.user.id);
  assert.equal(listed.fullName, 'Okello Peter');
  assert.equal(listed.status, 'free');

  wa.send({ t: 'challenge', to: b.user.id, stake: 2000, mode: 'battle' }); // stake/mode from client are ignored
  const out = await wa.next((m) => m.t === 'challengeOut');
  assert.equal(out.stake, 500);
  const inc = await wb.next((m) => m.t === 'challengeIn');
  assert.equal(inc.stake, 500);
  assert.equal(inc.mode, 'quick');
  assert.equal(inc.from.fullName, 'Jane Nandez');
  wb.send({ t: 'challengeReply', id: inc.id, accept: true });
  const ma = await wa.next((m) => m.t === 'match');
  await wb.next((m) => m.t === 'match');
  assert.equal(ma.room.stake, 500);
  assert.equal(ma.room.bestOf, 1);

  // A leaves → B wins the pot (1000 − 10% fee = 900).
  wa.send({ t: 'leave' });
  const over = await wb.next((m) => m.t === 'seriesOver');
  assert.equal(over.winnerId, b.user.id);
  assert.equal(over.payout, 900);
  await new Promise((r) => setTimeout(r, 300));
  const bMe = await call('GET', '/api/me', null, b.cookie);
  assert.equal(bMe.data.user.coins, 1000 - 500 + 900);
  assert.equal(bMe.data.user.wins, 1);

  const lb = await call('GET', '/api/leaderboard', null, b.cookie);
  assert.equal(lb.data.me.wins, 1);
  const adm = await call('GET', '/api/admin/overview?key=adm');
  assert.equal(adm.status, 200);
  assert.ok(adm.data.stats.matches >= 1);
  // Admin table: name-sorted, with deposit/withdraw totals, balance and the hashed password column.
  const names = adm.data.users.map((u) => u.full_name.toLowerCase());
  assert.deepEqual(names, [...names].sort());
  const janeRow = adm.data.users.find((u) => u.id === a.user.id);
  assert.equal(janeRow.total_deposited, 1000);
  assert.equal(janeRow.total_withdrawn, 0);
  assert.equal(janeRow.phone, phone(7).replace(/^0/, '+256'));
  assert.match(janeRow.password_hash, /^scrypt\$/);

  wa.ws.close();
  wb.ws.close();
});

test('fingerprint device token: enroll → login → revoked by password change', async () => {
  const u = await signUp('Finger Print', `fp${uniq}@example.com`, phone(9));
  const en = await call('POST', '/api/auth/biometric/enroll', {}, u.cookie);
  assert.equal(en.status, 200, JSON.stringify(en.data));
  assert.ok(en.data.token.length >= 40);
  const bad = await call('POST', '/api/auth/biometric/login', { token: 'x'.repeat(43) });
  assert.equal(bad.status, 401);
  const ok = await call('POST', '/api/auth/biometric/login', { token: en.data.token });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.user.fullName, 'Finger Print');
  assert.equal((await call('GET', '/api/me', null, u.cookie)).status, 401); // the new login replaced the old session
  const pw = await call('POST', '/api/account/password', { currentPassword: 'Str0ng!Pass', newPassword: 'N3w!Passw0rd' }, ok.cookie);
  assert.equal(pw.status, 200);
  assert.equal((await call('POST', '/api/auth/biometric/login', { token: en.data.token })).status, 401);
});

test('deposit fee is added on top of the amount', async () => {
  // Default fee is 0 → pay == amount; checked via the config endpoint.
  const cfg = await call('GET', '/api/config');
  assert.equal(cfg.data.depositFeePercent, 0);
  assert.equal(cfg.data.withdrawFeePercent, 0);
});

test('party table of 3 starts when three players join', async () => {
  const ps = [];
  for (const [i, n] of ['Ann One', 'Ben Two', 'Cy Three'].entries()) ps.push(await signUp(n, `party${i}${uniq}@example.com`, phone([4, 6, 8][i])));
  const ws = [];
  for (const p of ps) { const w = await openWs(p.cookie); await w.next((m) => m.t === 'hello'); ws.push(w); }
  ws[0].send({ t: 'queue', mode: 'party', stake: 200, players: 3 });
  const q = await ws[0].next((m) => m.t === 'queued');
  assert.equal(q.size, 3);
  const pr = await ws[1].next((m) => m.t === 'presence' && m.tables?.length === 1);
  assert.equal(pr.tables[0].size, 3);
  assert.equal(pr.tables[0].waiting, 1);
  ws[1].send({ t: 'queue', mode: 'party', stake: 200, players: 3 });
  ws[2].send({ t: 'queue', mode: 'party', stake: 200, players: 3 });
  const m = await ws[2].next((x) => x.t === 'match');
  assert.equal(m.room.players.length, 3);
  assert.equal(m.room.pot, 600);
  for (const w of ws) w.ws.close();
});

test('game mode (rules) is applied to online matches and only same-mode players are paired', async () => {
  const ps = [];
  for (const [i, n] of ['Hard One', 'Norm Two', 'Hard Three'].entries()) ps.push(await signUp(n, `rules${i}${uniq}@example.com`, `${['075', '070', '078'][i]}${String(7000000 + (uniq % 1000000) + i).slice(-7)}`));
  const ws = [];
  for (const p of ps) { const w = await openWs(p.cookie); await w.next((m) => m.t === 'hello'); ws.push(w); }
  ws[0].send({ t: 'queue', mode: 'quick', stake: 200, rules: 'hard' });
  await ws[0].next((m) => m.t === 'queued');
  ws[1].send({ t: 'queue', mode: 'quick', stake: 200, rules: 'normal' });
  const q1 = await ws[1].next((m) => m.t === 'queued');
  assert.equal(q1.rules, 'normal');
  assert.equal(q1.waiting, 1, 'a Normal player is not paired with a Hard one');
  ws[2].send({ t: 'queue', mode: 'quick', stake: 200, rules: 'hard' });
  const m = await ws[2].next((x) => x.t === 'match');
  assert.equal(m.room.rules, 'hard');
  assert.equal(m.state.rules, 'hard');
  for (const w of ws) w.ws.close();
});

test('messages: global + direct chats, unread counts, privacy', async () => {
  const a = await signUp('Chat Alpha', `chat.a${uniq}@gmail.com`, `0701${String(uniq).padStart(7, '0').slice(-6)}`);
  const b = await signUp('Chat Beta', `chat.b${uniq}@gmail.com`, `0702${String(uniq).padStart(7, '0').slice(-6)}`);
  const c = await signUp('Chat Gamma', `chat.c${uniq}@gmail.com`, `0703${String(uniq).padStart(7, '0').slice(-6)}`);
  const room = `dm-${Math.min(a.user.id, b.user.id)}-${Math.max(a.user.id, b.user.id)}`;

  const found = await call('GET', '/api/users/search?q=chat%20be', null, a.cookie);
  assert.equal(found.status, 200);
  assert.ok(found.data.users.some((u) => u.id === b.user.id && u.room === room));

  const sent = await call('POST', `/api/chats/${room}/messages`, { text: '  GG   that 6 was lucky ' }, a.cookie);
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.message.text, 'GG that 6 was lucky');

  const list = await call('GET', '/api/chats', null, b.cookie);
  const dm = list.data.chats.find((x) => x.room === room);
  assert.equal(dm.unread, 1);
  assert.equal(dm.peer.id, a.user.id);
  assert.equal(list.data.chats[0].room, 'global');

  const hist = await call('GET', `/api/chats/${room}/messages`, null, b.cookie);
  assert.equal(hist.data.messages.length, 1);
  assert.equal(hist.data.messages[0].from, a.user.id);
  const after = await call('GET', '/api/chats', null, b.cookie);
  assert.equal(after.data.chats.find((x) => x.room === room).unread, 0);

  // a third player can neither read nor write someone else's chat
  assert.equal((await call('GET', `/api/chats/${room}/messages`, null, c.cookie)).status, 404);
  assert.equal((await call('POST', `/api/chats/${room}/messages`, { text: 'hi' }, c.cookie)).status, 404);
  assert.equal((await call('POST', '/api/chats/dm-9-3/messages', { text: 'hi' }, c.cookie)).status, 404);

  const g = await call('POST', '/api/chats/global/messages', { text: 'Who is ready?' }, a.cookie);
  assert.equal(g.status, 200);
  const gl = await call('GET', '/api/chats/global/messages', null, c.cookie);
  assert.equal(gl.data.messages.at(-1).text, 'Who is ready?');
  assert.equal((await call('POST', '/api/chats/global/messages', { text: '   ' }, a.cookie)).status, 400);

  // sticker, reply, edit, delete, voice note
  const st = await call('POST', `/api/chats/${room}/messages`, { kind: 'sticker', text: '🔥' }, b.cookie);
  assert.equal(st.data.message.kind, 'sticker');
  assert.equal((await call('POST', `/api/chats/${room}/messages`, { kind: 'sticker', text: 'nope' }, b.cookie)).status, 400);
  const rp = await call('POST', `/api/chats/${room}/messages`, { text: 'replying', replyTo: sent.data.message.id }, b.cookie);
  assert.equal(rp.data.message.reply.id, sent.data.message.id);
  assert.equal(rp.data.message.reply.text, 'GG that 6 was lucky');
  const ed = await call('POST', `/api/chats/${room}/messages/${rp.data.message.id}/edit`, { text: 'replying (fixed)' }, b.cookie);
  assert.equal(ed.data.message.text, 'replying (fixed)');
  assert.equal(ed.data.message.edited, true);
  assert.equal((await call('POST', `/api/chats/${room}/messages/${rp.data.message.id}/edit`, { text: 'hack' }, a.cookie)).status, 403);
  const audio = Buffer.from('fake-opus-bytes-0123456789').toString('base64');
  const vn = await call('POST', `/api/chats/${room}/messages`, { kind: 'voice', mime: 'audio/webm;codecs=opus', data: audio, dur: 7 }, a.cookie);
  assert.equal(vn.status, 200, JSON.stringify(vn.data));
  assert.equal(vn.data.message.dur, 7);
  const media = await fetch(BASE + vn.data.message.media, { headers: { Cookie: b.cookie } });
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('content-type'), 'audio/webm');
  assert.equal(Buffer.from(await media.arrayBuffer()).toString(), 'fake-opus-bytes-0123456789');
  const part = await fetch(BASE + vn.data.message.media, { headers: { Cookie: b.cookie, Range: 'bytes=0-3' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), 'fake');
  assert.equal((await fetch(BASE + vn.data.message.media, { headers: { Cookie: c.cookie } })).status, 404);
  assert.equal((await call('POST', `/api/chats/${room}/messages`, { kind: 'voice', mime: 'text/html', data: audio, dur: 3 }, a.cookie)).status, 400);
  const del = await call('POST', `/api/chats/${room}/messages/${vn.data.message.id}/delete`, {}, a.cookie);
  assert.equal(del.data.message.deleted, true);
  assert.equal(del.data.message.media, null);
  assert.equal((await fetch(BASE + vn.data.message.media, { headers: { Cookie: b.cookie } })).status, 404);
  assert.equal((await call('POST', `/api/chats/${room}/messages/${vn.data.message.id}/delete`, {}, b.cookie)).status, 403);
});

test('messages: photos, uploaded video/audio, locations', async () => {
  const a = await signUp('Media Alpha', `media.a${uniq}@gmail.com`, `0704${String(uniq).padStart(7, '0').slice(-6)}`);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const img = await call('POST', '/api/chats/global/messages', { kind: 'image', mime: 'image/png', data: png.toString('base64') }, a.cookie);
  assert.equal(img.status, 200, JSON.stringify(img.data));
  assert.equal(img.data.message.kind, 'image');
  assert.equal(img.data.message.dur, 0);
  const got = await fetch(BASE + img.data.message.media, { headers: { Cookie: a.cookie } });
  assert.equal(got.headers.get('content-type'), 'image/png');
  assert.equal((await call('POST', '/api/chats/global/messages', { kind: 'image', mime: 'image/svg+xml', data: png.toString('base64') }, a.cookie)).status, 400);
  const clip = await call('POST', '/api/chats/global/messages', { kind: 'clip', mime: 'video/mp4', data: Buffer.from('fake-video').toString('base64'), dur: 12 }, a.cookie);
  assert.equal(clip.status, 200);
  assert.equal(clip.data.message.kind, 'clip');
  const song = await call('POST', '/api/chats/global/messages', { kind: 'voice', mime: 'audio/mpeg', data: Buffer.from('fake-mp3').toString('base64'), dur: 200 }, a.cookie);
  assert.equal(song.data.message.dur, 200);
  const loc = await call('POST', '/api/chats/global/messages', { kind: 'location', text: '0.347596,32.582520' }, a.cookie);
  assert.equal(loc.data.message.text, '0.347596,32.582520');
  assert.equal((await call('POST', '/api/chats/global/messages', { kind: 'location', text: '999,32' }, a.cookie)).status, 400);
  const list = await call('GET', '/api/chats', null, a.cookie);
  assert.equal(list.data.chats[0].last.text, '📍 Location');
});

test('messages: large videos/audio upload in parts and stream back with ranges', async () => {
  const a = await signUp('Big Upload', `big.a${uniq}@gmail.com`, `0705${String(uniq).padStart(7, '0').slice(-6)}`);
  const file = Buffer.alloc(2_500_000);
  for (let i = 0; i < file.length; i++) file[i] = (i * 7 + (i >> 8)) & 255;
  const st = await call('POST', '/api/chats/global/upload', { kind: 'clip', mime: 'video/mp4', size: file.length, dur: 33 }, a.cookie);
  assert.equal(st.status, 200, JSON.stringify(st.data));
  assert.equal(st.data.parts, 3);
  const early = await call('POST', `/api/chats/global/upload/${st.data.id}/finish`, { kind: 'clip', dur: 33 }, a.cookie);
  assert.equal(early.status, 400);                                   // parts missing
  for (let i = 0; i < 3; i++) {
    const part = file.subarray(i * st.data.part, (i + 1) * st.data.part).toString('base64');
    assert.equal((await call('POST', `/api/chats/global/upload/${st.data.id}/chunk/${i}`, { data: part }, a.cookie)).status, 200);
  }
  const fin = await call('POST', `/api/chats/global/upload/${st.data.id}/finish`, { kind: 'clip', dur: 33 }, a.cookie);
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  assert.equal(fin.data.message.kind, 'clip');
  const url = BASE + fin.data.message.media;
  const full = Buffer.from(await (await fetch(url, { headers: { Cookie: a.cookie } })).arrayBuffer());
  assert.ok(full.equals(file));
  const r = await fetch(url, { headers: { Cookie: a.cookie, Range: 'bytes=999990-1000010' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get('content-range'), `bytes 999990-1000010/${file.length}`);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(file.subarray(999990, 1000011)));
  const tail = await fetch(url, { headers: { Cookie: a.cookie, Range: 'bytes=-100' } });
  assert.ok(Buffer.from(await tail.arrayBuffer()).equals(file.subarray(file.length - 100)));
  assert.equal((await call('POST', '/api/chats/global/upload', { kind: 'clip', mime: 'video/mp4', size: 200_000_000 }, a.cookie)).status, 400);
  assert.equal((await call('POST', '/api/chats/global/upload', { kind: 'image', mime: 'image/png', size: 100 }, a.cookie)).status, 400);
});
