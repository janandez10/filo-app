/** MTN MoMo flow against a local mock of the MoMo API (no real money, no credentials). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3800 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-'));
let proc; let mock; let mockPort; let logs = '';
const payments = new Map(); // ref -> { body, status }
const transfers = new Map();

before(async () => {
  mock = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      const ref = req.headers['x-reference-id'];
      if (!req.headers['ocp-apim-subscription-key']) return json(401, {});
      if (req.method === 'POST' && req.url === '/v1_0/apiuser') return json(201, {});
      if (req.method === 'POST' && /\/v1_0\/apiuser\/[\w-]+\/apikey$/.test(req.url)) return json(201, { apiKey: 'generated-key' });
      if (req.url.endsWith('/token/')) return json(200, { access_token: 'tok', expires_in: 3600 });
      if (req.method === 'POST' && req.url.endsWith('/requesttopay')) { payments.set(ref, { body: JSON.parse(b), status: 'PENDING' }); return json(202, {}); }
      if (req.method === 'POST' && req.url.endsWith('/transfer')) { transfers.set(ref, { body: JSON.parse(b), status: 'PENDING' }); return json(202, {}); }
      const m = /\/(requesttopay|transfer)\/([\w-]+)$/.exec(req.url);
      if (m) { const o = (m[1] === 'transfer' ? transfers : payments).get(m[2]); return o ? json(200, { status: o.status }) : json(404, {}); }
      json(404, {});
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  mockPort = mock.address().port;
  proc = spawn(process.execPath, ['--no-warnings', 'server/index.js'], {
    env: {
      ...process.env, PORT: String(PORT), HOST: '127.0.0.1', NODE_ENV: 'test', DEV_EXPOSE_CODES: 'true', EMAIL_MX_CHECK: 'false', WELCOME_COINS: '0',
      DB_PATH: path.join(tmp, 't.db'), APP_SECRET: 's', ADMIN_KEY: 'adm', SMTP_HOST: '', BREVO_API_KEY: '', DATABASE_URL: '',
      MOMO_ENV: 'sandbox', MOMO_BASE_URL: `http://127.0.0.1:${mockPort}`,
      MOMO_COLLECTION_SUB_KEY: 'k', MOMO_COLLECTION_USER: 'u', MOMO_COLLECTION_KEY: 'a',
      MOMO_DISBURSEMENT_SUB_KEY: 'k', MOMO_DISBURSEMENT_USER: 'u', MOMO_DISBURSEMENT_KEY: 'a',
      DEPOSIT_FEE_PERCENT: '3',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout.on('data', (d) => { logs += d; });
  proc.stderr.on('data', (d) => { logs += d; });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not start:\n${logs}`);
});
after(() => { proc?.kill(); mock?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(method, url, body, cookie) {
  const res = await fetch(BASE + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ') };
}

async function signUp(name, email, ph) {
  const reg = await call('POST', '/api/auth/register', { fullName: name, email, phone: ph, password: 'Str0ng!Pass' });
  const v = await call('POST', '/api/auth/verify', { pendingToken: reg.data.pendingToken, emailCode: reg.data.devCodes.email });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  return { user: v.data.user, cookie: v.cookie };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('MTN deposit: PIN prompt → success credits coins; failure credits nothing', async () => {
  const a = await signUp('Mtn Payer', `mtn${Date.now()}@example.com`, '0772123456');
  const d = await call('POST', '/api/coins/request', { type: 'deposit', amount: 1000, phone: '0772123456' }, a.cookie);
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.ok(d.data.txId);
  assert.equal(d.data.pay, 1030); // 3% fee on top
  const [ref, p] = [...payments.entries()].pop();
  assert.equal(p.body.amount, '1030');
  assert.equal(p.body.payer.partyId, '256772123456');

  let st = await call('GET', `/api/coins/transactions/${d.data.txId}`, null, a.cookie);
  assert.equal(st.data.status, 'pending');
  assert.equal(st.data.user.coins, 0);

  payments.get(ref).status = 'SUCCESSFUL';
  st = await call('GET', `/api/coins/transactions/${d.data.txId}`, null, a.cookie);
  assert.equal(st.data.status, 'completed');
  assert.equal(st.data.user.coins, 1000);
  // Checking again must not credit twice.
  st = await call('GET', `/api/coins/transactions/${d.data.txId}`, null, a.cookie);
  assert.equal(st.data.user.coins, 1000);

  const d2 = await call('POST', '/api/coins/request', { type: 'deposit', amount: 500, phone: '0772123456' }, a.cookie);
  [...payments.values()].pop().status = 'FAILED';
  const st2 = await call('GET', `/api/coins/transactions/${d2.data.txId}`, null, a.cookie);
  assert.equal(st2.data.status, 'failed');
  assert.equal(st2.data.user.coins, 1000);
});

test('background sweeper credits a deposit the player never polled', async () => {
  const a = await signUp('Sweep Payer', `sw${Date.now()}@example.com`, '0782123457');
  const d = await call('POST', '/api/coins/request', { type: 'deposit', amount: 2000, phone: '0782123457' }, a.cookie);
  [...payments.values()].pop().status = 'SUCCESSFUL';
  await wait(11_500);
  const me = await call('GET', '/api/me', null, a.cookie);
  assert.equal(me.data.user.coins, 2000);
  assert.ok(d.data.txId);
});

test('Airtel deposit still goes to manual approval; MTN withdrawal pays out through MoMo', async () => {
  const air = await signUp('Air Tel', `air${Date.now()}@example.com`, '0702123458');
  const r = await call('POST', '/api/coins/request', { type: 'deposit', amount: 1000, phone: '0702123458' }, air.cookie);
  assert.equal(r.status, 200);
  assert.equal(r.data.txId, undefined);

  const a = await signUp('Mtn Cashout', `co${Date.now()}@example.com`, '0792123459');
  await call('POST', '/api/coins/request', { type: 'deposit', amount: 3000, phone: '0792123459' }, a.cookie);
  [...payments.values()].pop().status = 'SUCCESSFUL';
  await wait(11_500);
  const w = await call('POST', '/api/coins/request', { type: 'withdraw', amount: 1000, phone: '0792123459' }, a.cookie);
  assert.equal(w.status, 200, JSON.stringify(w.data));
  const ov = await call('GET', '/api/admin/overview?key=adm');
  const pend = ov.data.transactions.find((t) => t.user_id === a.user.id && t.type === 'withdraw');
  const ok = await call('POST', `/api/admin/transactions/${pend.id}?key=adm`, { action: 'approve' });
  assert.equal(ok.data.sent, true, JSON.stringify(ok.data));
  const [, t] = [...transfers.entries()].pop();
  assert.equal(t.body.amount, '1000');
  assert.equal(t.body.payee.partyId, '256792123459');
  [...transfers.values()].pop().status = 'SUCCESSFUL';
  await wait(11_500);
  const row = (await call('GET', '/api/admin/overview?key=adm')).data.transactions.find((x) => x.id === pend.id);
  assert.equal(row.status, 'completed');
  const me = await call('GET', '/api/me', null, a.cookie);
  assert.equal(me.data.user.coins, 2000);
});

test('admin sandbox setup creates an API user and key from a subscription key', async () => {
  const r = await call('POST', '/api/admin/momo/sandbox-setup?key=adm', { subKey: 'abc123', product: 'collection' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.env.MOMO_COLLECTION_SUB_KEY, 'abc123');
  assert.equal(r.data.env.MOMO_COLLECTION_KEY, 'generated-key');
  assert.match(r.data.env.MOMO_COLLECTION_USER, /^[0-9a-f-]{36}$/);
  const st = await call('GET', '/api/admin/momo?key=adm');
  assert.equal(st.data.collection, true);
});
