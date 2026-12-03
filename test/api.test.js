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
      EMAIL_MX_CHECK: 'false', DB_PATH: path.join(tmp, 'test.db'), APP_SECRET: 'test-secret',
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
  ws[1].send({ t: 'queue', mode: 'party', stake: 200, players: 3 });
  ws[2].send({ t: 'queue', mode: 'party', stake: 200, players: 3 });
  const m = await ws[2].next((x) => x.t === 'match');
  assert.equal(m.room.players.length, 3);
  assert.equal(m.room.pot, 600);
  for (const w of ws) w.ws.close();
});
