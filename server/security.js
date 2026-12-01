import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { config } from './config.js';
import { one, run, now } from './db.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw, stored) {
  try {
    const [alg, N, r, p, saltB64, keyB64] = stored.split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(keyB64, 'base64');
    const key = await scrypt(pw, Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p });
    return crypto.timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (s) => crypto.createHmac('sha256', config.secret).update(s).digest('base64url');

/** Compact signed token: base64url(json).signature */
export function signToken(payload, ttlMs) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + ttlMs })).toString('base64url');
  return `${body}.${hmac(body)}`;
}

export function readToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const good = hmac(body);
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

/* ---------------- one-time codes ---------------- */

const CODE_TTL_MS = 10 * 60_000;
const RESEND_COOLDOWN_MS = 60_000;
const MAX_ATTEMPTS = 5;

const codeHash = (userId, channel, purpose, code) => sha256(`${config.secret}:${userId}:${channel}:${purpose}:${code}`);

/** Create a fresh 6-digit code (invalidates earlier ones). Returns { code } or { error, retryIn }. */
export async function issueCode(userId, channel, purpose) {
  const last = await one(
    'SELECT created_at FROM verification_codes WHERE user_id=? AND channel=? AND purpose=? ORDER BY id DESC LIMIT 1',
    [userId, channel, purpose],
  );
  const t = Date.now();
  if (last && t - last.created_at < RESEND_COOLDOWN_MS) {
    return { error: 'Please wait before requesting another code', retryIn: Math.ceil((RESEND_COOLDOWN_MS - (t - last.created_at)) / 1000) };
  }
  await run('UPDATE verification_codes SET consumed=1 WHERE user_id=? AND channel=? AND purpose=? AND consumed=0', [userId, channel, purpose]);
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await run('INSERT INTO verification_codes (user_id, channel, purpose, code_hash, expires_at, created_at) VALUES (?,?,?,?,?,?)',
    [userId, channel, purpose, codeHash(userId, channel, purpose, code), t + CODE_TTL_MS, t]);
  return { code };
}

/** Check a code. Returns null on success, or an error string. */
export async function checkCode(userId, channel, purpose, code, { consume = true } = {}) {
  const row = await one(
    'SELECT * FROM verification_codes WHERE user_id=? AND channel=? AND purpose=? AND consumed=0 ORDER BY id DESC LIMIT 1',
    [userId, channel, purpose],
  );
  const label = channel === 'email' ? 'email' : 'SMS';
  if (!row || row.expires_at < Date.now()) return `Your ${label} code has expired — request a new one`;
  if (row.attempts >= MAX_ATTEMPTS) return `Too many wrong ${label} codes — request a new one`;
  const ok = typeof code === 'string' && /^\d{6}$/.test(code.trim())
    && crypto.timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(codeHash(userId, channel, purpose, code.trim())));
  if (!ok) {
    await run('UPDATE verification_codes SET attempts = attempts + 1 WHERE id=?', [row.id]);
    return `Wrong ${label} code`;
  }
  if (consume) await run('UPDATE verification_codes SET consumed=1 WHERE id=?', [row.id]);
  return null;
}

/* ---------------- sessions ---------------- */

export const SESSION_COOKIE = 'll_session';

export async function createSession(userId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const t = Date.now();
  await run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, ip, user_agent) VALUES (?,?,?,?,?,?)', [
    sha256(token), userId, t, t + config.sessionDays * 86_400_000,
    clientIp(req), String(req.headers['user-agent'] || '').slice(0, 200),
  ]);
  await run('UPDATE users SET last_login_at = ? WHERE id=?', [now(), userId]);
  return token;
}

export async function sessionUserId(token) {
  if (!token) return null;
  const row = await one('SELECT user_id, expires_at FROM sessions WHERE token_hash=?', [sha256(token)]);
  return row && row.expires_at > Date.now() ? row.user_id : null;
}

export async function destroySession(token) {
  if (token) await run('DELETE FROM sessions WHERE token_hash=?', [sha256(token)]);
}

export function sessionCookie(token, maxAgeSec) {
  const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (config.isProd) parts.push('Secure');
  return parts.join('; ');
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  return (typeof fwd === 'string' && fwd.split(',')[0].trim()) || req.socket.remoteAddress || '';
}

/* ---------------- rate limiting (fixed window, in memory) ---------------- */

const buckets = new Map();
export function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset < now) { b = { count: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.count++;
  return b.count <= limit ? null : Math.ceil((b.reset - now) / 1000);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset < now) buckets.delete(k);
}, 60_000).unref();
