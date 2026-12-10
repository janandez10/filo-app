import { config } from './config.js';
import crypto from 'node:crypto';
import { one, all, run, tx, now, getUser, publicUser } from './db.js';
import { HttpError, Router } from './http.js';
import {
  hashPassword, verifyPassword, signToken, readToken, issueCode, checkCode,
  createSession, destroySession, sessionCookie, SESSION_COOKIE, rateLimit,
} from './security.js';
import {
  validateUsername, validatePassword, validateEmail, normalizeEmail, parseUgPhone, passwordProblems,
} from './validators.js';
import { sendMail, codeEmail, emailConfigured } from './mailer.js';
// SMS verification is switched OFF for now (codes go by email only).
// import { sendSms, smsConfigured } from './sms.js';
import { currentSeason, SEASON_PRIZES } from './season.js';
import { lobby } from './game-server.js';
import * as momo from './momo.js';

export const router = new Router();
const PENDING_TTL = 60 * 60_000;

const maskEmail = (e) => e.replace(/^(.{2})[^@]*(@.*)$/, (_, a, b) => `${a}•••${b}`);
const maskPhone = (p) => `${p.slice(0, 7)}•••${p.slice(-2)}`;

function limit(key, n, windowMs) {
  const retry = rateLimit(key, n, windowMs);
  if (retry) throw new HttpError(429, `Too many attempts. Try again in ${retry}s.`, { retryIn: retry });
}

async function requireUser(ctx) {
  if (!ctx.userId) throw new HttpError(401, 'Please log in');
  const u = await getUser(ctx.userId);
  if (!u) throw new HttpError(401, 'Please log in');
  return u;
}

/** Issue + deliver a code. Returns the code only when dev exposure is enabled. */
async function deliverCode(user, channel, purpose) {
  const r = await issueCode(user.id, channel, purpose);
  if (r.error) return { error: r.error, retryIn: r.retryIn };
  await sendMail({ to: user.email, ...codeEmail({ username: user.full_name || user.username, code: r.code, purpose }) });
  /* --- SMS verification (disabled) — restore together with the other "SMS DISABLED" blocks ---
  if (channel === 'email') {
    await sendMail({ to: user.email, ...codeEmail({ username: user.full_name || user.username, code: r.code, purpose }) });
  } else {
    await sendSms(user.phone, `Ludo League code: ${r.code}. Expires in 10 min. Never share this code.`);
  }
  const devVisible = config.devExposeCodes && !(channel === 'email' ? emailConfigured() : smsConfigured());
  --- */
  const devVisible = config.devExposeCodes && !emailConfigured();
  return { sent: true, devCode: devVisible ? r.code : undefined };
}

/** One device at a time: a new login ends every older session and closes its live socket. */
async function startSession(ctx, userId) {
  await run('DELETE FROM sessions WHERE user_id=?', [userId]);
  const token = await createSession(userId, ctx.req);
  ctx.setCookie(sessionCookie(token, config.sessionDays * 86400));
  lobby.kick(userId, 'Your account was opened on another device');
  return token;
}

function pendingPayload(user, extra = {}) {
  return {
    pendingToken: signToken({ uid: user.id, p: 'verify' }, PENDING_TTL),
    email: maskEmail(user.email),
    phone: maskPhone(user.phone),
    emailVerified: !!user.email_verified,
    phoneVerified: !!user.phone_verified,
    ...extra,
  };
}

async function pendingUser(token) {
  const data = readToken(token);
  if (!data || data.p !== 'verify') throw new HttpError(400, 'Verification session expired — please log in again');
  const u = await getUser(data.uid);
  if (!u) throw new HttpError(400, 'Account not found');
  return u;
}

async function sendVerificationCodes(user) {
  const devCodes = {};
  const errors = [];
  // SMS DISABLED: was  for (const ch of ['email', 'phone']) { ... user.phone_verified ... }
  for (const ch of ['email']) {
    if (user.email_verified) continue;
    try {
      const r = await deliverCode(user, ch, 'verify');
      if (r.devCode) devCodes[ch] = r.devCode;
      if (r.error) errors.push(r.error);
    } catch (e) {
      console.error(`[auth] ${ch} delivery failed:`, e.message);
      throw new HttpError(502, ch === 'email'
        ? 'We could not send the email code. Check the address or try again shortly.'
        : 'We could not send the SMS code. Check the number or try again shortly.');
    }
  }
  return { devCodes: Object.keys(devCodes).length ? devCodes : undefined, notice: errors[0] };
}

/* ------------------------------------------------------------------ */
/* Auth                                                                */
/* ------------------------------------------------------------------ */

router.add('GET', '/api/config', () => ({
  appName: config.appName,
  stakes: config.game.stakes,
  turnSeconds: config.game.turnMs / 1000,
  houseFeePercent: config.game.houseFeePercent,
  season: currentSeason(),
  prizes: SEASON_PRIZES,
  devMode: config.devExposeCodes,
  freeCoins: config.game.dailyCoins > 0,
  depositFeePercent: config.game.depositFeePercent,
  withdrawFeePercent: config.game.withdrawFeePercent,
}));

router.add('POST', '/api/auth/password-check', ({ body }) => ({ problems: passwordProblems(body.password, body.username) }));

const NAME_RE = /^[\p{L}][\p{L}' .-]{1,58}[\p{L}.]$/u;

function validateFullName(n) {
  if (!NAME_RE.test(n) || n.split(/\s+/).filter(Boolean).length < 2) return 'Enter your first and last name';
  return null;
}

/** A unique handle shown in lists, derived from the full name (e.g. "Jane Nandez" → "JaneN482"). */
async function makeUsername(fullName) {
  const parts = fullName.normalize('NFKD').replace(/[^\p{L}\s]/gu, '').replace(/[^A-Za-z\s]/g, '').split(/\s+/).filter(Boolean);
  let base = `${parts[0] || 'Player'}${(parts[1] || '').slice(0, 1)}`.slice(0, 14);
  if (base.length < 3) base = `Player${base}`;
  base = base[0].toUpperCase() + base.slice(1);
  for (let i = 0; i < 25; i++) {
    const name = i === 0 && base.length >= 3 ? base : `${base}${Math.floor(100 + Math.random() * 9900)}`;
    if (!(await one('SELECT 1 FROM users WHERE lower(username)=lower(?)', [name]))) return name;
  }
  return `${base}${Date.now() % 1e6}`;
}

router.add('POST', '/api/auth/register', async (ctx) => {
  limit(`reg:${ctx.ip}`, process.env.NODE_ENV === 'test' ? 1000 : 10, 3_600_000);
  const { body } = ctx;
  const fullName = String(body.fullName || '').trim().replace(/\s+/g, ' ');
  const email = normalizeEmail(body.email);
  const phone = parseUgPhone(String(body.phone || ''));

  const fields = {};
  const nErr = validateFullName(fullName); if (nErr) fields.fullName = nErr;
  const pErr = validatePassword(body.password, fullName.split(' ')[0]); if (pErr) fields.password = pErr;
  if (body.confirmPassword !== undefined && body.confirmPassword !== body.password) fields.confirmPassword = 'Passwords do not match';
  if (phone.error) fields.phone = phone.error;
  const eErr = await validateEmail(email, { mxCheck: config.emailMxCheck }); if (eErr) fields.email = eErr;
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0], { fields });

  // Free up identifiers held by stale, never-verified sign-ups (older than 30 min).
  await run(`DELETE FROM users WHERE email_verified=0 AND created_at < ?
               AND (lower(email)=? OR phone=?)`, [now(-30 * 60_000), email, phone.e164]);

  const clash = await all('SELECT email, phone FROM users WHERE lower(email)=? OR phone=?', [email, phone.e164]);
  for (const c of clash) {
    if (c.email.toLowerCase() === email) fields.email = 'An account with this email already exists';
    if (c.phone === phone.e164) fields.phone = 'An account with this phone number already exists';
  }
  if (Object.keys(fields).length) throw new HttpError(409, Object.values(fields)[0], { fields });

  const hash = await hashPassword(body.password);
  const username = await makeUsername(fullName);
  let row;
  try {
    row = await one(`INSERT INTO users (username, full_name, email, phone, network, password_hash, created_at)
                     VALUES (?,?,?,?,?,?,?) RETURNING id`, [username, fullName, email, phone.e164, phone.network, hash, now()]);
  } catch (e) {
    if (/unique|duplicate/i.test(e.message)) throw new HttpError(409, 'An account with these details already exists — try logging in');
    throw e;
  }
  const user = await getUser(row.id);
  try {
    const sent = await sendVerificationCodes(user);
    return pendingPayload(user, sent);
  } catch (e) {
    await run('DELETE FROM users WHERE id=?', [user.id]);
    throw e;
  }
});

router.add('POST', '/api/auth/resend', async (ctx) => {
  limit(`resend:${ctx.ip}`, 12, 3_600_000);
  const user = await pendingUser(ctx.body.pendingToken);
  // SMS DISABLED: was  const channel = ctx.body.channel === 'phone' ? 'phone' : 'email';
  const channel = 'email';
  if (user.email_verified) return { ok: true, alreadyVerified: true };
  const r = await deliverCode(user, channel, 'verify');
  if (r.error) throw new HttpError(429, r.error, { retryIn: r.retryIn });
  return { ok: true, devCode: r.devCode };
});

router.add('POST', '/api/auth/verify', async (ctx) => {
  limit(`verify:${ctx.ip}`, 30, 900_000);
  const user = await pendingUser(ctx.body.pendingToken);
  const fields = {};
  if (!user.email_verified) {
    const e = await checkCode(user.id, 'email', 'verify', String(ctx.body.emailCode || ''), { consume: false });
    if (e) fields.emailCode = e;
  }
  /* SMS DISABLED — phone code check
  if (!user.phone_verified) {
    const e = await checkCode(user.id, 'phone', 'verify', String(ctx.body.phoneCode || ''), { consume: false });
    if (e) fields.phoneCode = e;
  }
  */
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0], { fields });

  await tx(async (c) => {
    await c.run('UPDATE verification_codes SET consumed=1 WHERE user_id=? AND purpose=?', [user.id, 'verify']);
    // SMS DISABLED: the phone number is saved and used to log in, but is not SMS-verified.
    // phone_verified is set so login and the leaderboard keep working; remove this when SMS is switched back on.
    await c.run('UPDATE users SET email_verified=1, phone_verified=1 WHERE id=?', [user.id]);
    const first = !(await c.one("SELECT 1 FROM transactions WHERE user_id=? AND type='welcome_bonus'", [user.id]));
    if (first && config.game.welcomeCoins > 0) {
      await c.run('UPDATE users SET coins = coins + ? WHERE id=?', [config.game.welcomeCoins, user.id]);
      await c.run("INSERT INTO transactions (user_id, type, amount, note, created_at) VALUES (?, 'welcome_bonus', ?, 'Welcome to Ludo League', ?)",
        [user.id, config.game.welcomeCoins, now()]);
    }
  });
  const token = await startSession(ctx, user.id);
  return { user: publicUser(await getUser(user.id)) };
});

router.add('POST', '/api/auth/login', async (ctx) => {
  limit(`login:${ctx.ip}`, 20, 900_000);
  const phone = parseUgPhone(String(ctx.body.phone || ''));
  if (!phone.error) limit(`login-phone:${phone.e164}`, 10, 900_000);
  const user = phone.error ? null : await one('SELECT * FROM users WHERE phone=?', [phone.e164]);
  // Always run the hash to keep timing uniform.
  const pwOk = await verifyPassword(String(ctx.body.password || ''), user?.password_hash || 'scrypt$16384$8$1$AAAA$AAAA');
  if (!user || !pwOk) throw new HttpError(401, 'Phone number or password is incorrect');
  if (!user.email_verified /* SMS DISABLED: || !user.phone_verified */) {
    let sent = {};
    try { sent = await sendVerificationCodes(user); } catch { /* user can resend */ }
    throw new HttpError(403, 'Please verify your email to continue', {
      needsVerification: true, ...pendingPayload(user, sent),
    });
  }
  await startSession(ctx, user.id);
  return { user: publicUser(user) };
});

/* ---- Fingerprint login (Android app). The phone keeps a random device token locked behind the fingerprint. ---- */
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

router.add('POST', '/api/auth/biometric/enroll', async (ctx) => {
  const u = await requireUser(ctx);
  limit(`bio-enroll:${u.id}`, 10, 3_600_000);
  const token = crypto.randomBytes(32).toString('base64url');
  await tx(async (c) => {
    await c.run('DELETE FROM biometric_tokens WHERE user_id=?', [u.id]); // one phone per account, like one session
    await c.run('INSERT INTO biometric_tokens (token_hash, user_id, created_at) VALUES (?,?,?)', [sha256(token), u.id, now()]);
  });
  return { token };
});

router.add('POST', '/api/auth/biometric/login', async (ctx) => {
  limit(`bio-login:${ctx.ip}`, 30, 900_000);
  const token = String(ctx.body.token || '');
  if (token.length < 30 || token.length > 100) throw new HttpError(401, 'Fingerprint login is no longer valid — log in with your password');
  const row = await one('SELECT user_id FROM biometric_tokens WHERE token_hash=?', [sha256(token)]);
  const user = row && await getUser(row.user_id);
  if (!user || !user.email_verified) throw new HttpError(401, 'Fingerprint login is no longer valid — log in with your password');
  await run('UPDATE biometric_tokens SET last_used_at=? WHERE token_hash=?', [now(), sha256(token)]);
  await startSession(ctx, user.id);
  return { user: publicUser(user) };
});

router.add('POST', '/api/auth/biometric/disable', async (ctx) => {
  const u = await requireUser(ctx);
  await run('DELETE FROM biometric_tokens WHERE user_id=?', [u.id]);
  return { ok: true };
});

router.add('POST', '/api/auth/logout', async (ctx) => {
  await destroySession(ctx.cookies[SESSION_COOKIE]);
  ctx.setCookie(sessionCookie('', 0));
  return { ok: true };
});

router.add('POST', '/api/auth/forgot', async (ctx) => {
  limit(`forgot:${ctx.ip}`, 8, 3_600_000);
  const email = normalizeEmail(ctx.body.email);
  const user = email ? await one('SELECT * FROM users WHERE lower(email)=?', [email]) : null;
  let devCode;
  if (user) {
    try {
      const r = await deliverCode(user, 'email', 'reset');
      if (r.error) throw new HttpError(429, r.error, { retryIn: r.retryIn });
      devCode = r.devCode;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error('[auth] reset email failed:', e.message);
      throw new HttpError(502, 'Could not send the reset email. Try again shortly.');
    }
  }
  // Same response whether or not the account exists (prevents email enumeration).
  return { ok: true, message: 'If an account exists for that email, a reset code is on its way.', devCode };
});

router.add('POST', '/api/auth/reset', async (ctx) => {
  limit(`reset:${ctx.ip}`, 20, 900_000);
  const email = normalizeEmail(ctx.body.email);
  const user = email ? await one('SELECT * FROM users WHERE lower(email)=?', [email]) : null;
  if (!user) throw new HttpError(400, 'Invalid or expired code', { fields: { code: 'Invalid or expired code' } });
  const pErr = validatePassword(ctx.body.password, (user.full_name || user.username).split(' ')[0]);
  if (pErr) throw new HttpError(400, pErr, { fields: { password: pErr } });
  const cErr = await checkCode(user.id, 'email', 'reset', String(ctx.body.code || ''));
  if (cErr) throw new HttpError(400, cErr, { fields: { code: cErr } });
  const hash = await hashPassword(ctx.body.password);
  await tx(async (c) => {
    // A successful reset also proves email ownership.
    await c.run('UPDATE users SET password_hash=?, email_verified=1 WHERE id=?', [hash, user.id]);
    await c.run('DELETE FROM sessions WHERE user_id=?', [user.id]);
    await c.run('DELETE FROM biometric_tokens WHERE user_id=?', [user.id]);
  });
  return { ok: true };
});

router.add('GET', '/api/me', async (ctx) => ({ user: publicUser(await requireUser(ctx)) }));

/* ------------------------------------------------------------------ */
/* Coins                                                               */
/* ------------------------------------------------------------------ */

router.add('POST', '/api/coins/daily', async (ctx) => {
  if (config.game.dailyCoins <= 0) throw new HttpError(403, 'Free coins are switched off — deposit with Mobile Money to play');
  const u = await requireUser(ctx);
  if (u.last_daily_claim && Date.now() - Date.parse(`${u.last_daily_claim}Z`) < 86_400_000) {
    const next = Date.parse(`${u.last_daily_claim}Z`) + 86_400_000;
    throw new HttpError(429, 'Daily coins already claimed', { nextClaimAt: next });
  }
  await tx(async (c) => {
    await c.run('UPDATE users SET coins = coins + ?, last_daily_claim = ? WHERE id=?', [config.game.dailyCoins, now(), u.id]);
    await c.run("INSERT INTO transactions (user_id, type, amount, note, created_at) VALUES (?, 'daily_bonus', ?, 'Daily free coins', ?)", [u.id, config.game.dailyCoins, now()]);
  });
  lobby.refreshUser(u.id);
  return { user: publicUser(await getUser(u.id)), amount: config.game.dailyCoins };
});

router.add('POST', '/api/coins/savings', async (ctx) => {
  const u = await requireUser(ctx);
  const amount = Math.floor(Number(ctx.body.amount));
  const dir = ctx.body.direction === 'out' ? 'out' : 'in';
  if (!(amount > 0)) throw new HttpError(400, 'Enter an amount');
  if (lobby.isBusy(u.id)) throw new HttpError(409, 'Finish your current match first');
  await tx(async (c) => {
    const delta = dir === 'in' ? amount : -amount;
    // Conditional update = atomic balance check (no lost updates under concurrency).
    const r = await c.run('UPDATE users SET coins = coins - ?, savings = savings + ? WHERE id=? AND coins - ? >= 0 AND savings + ? >= 0',
      [delta, delta, u.id, delta, delta]);
    if (!r.changes) throw new HttpError(400, dir === 'in' ? 'Not enough coins' : 'Not enough savings');
    await c.run('INSERT INTO transactions (user_id, type, amount, note, created_at) VALUES (?,?,?,?,?)',
      [u.id, dir === 'in' ? 'savings_in' : 'savings_out', amount, dir === 'in' ? 'Moved to savings' : 'Moved from savings', now()]);
  });
  lobby.refreshUser(u.id);
  return { user: publicUser(await getUser(u.id)) };
});

/** Deposit / withdrawal requests via MTN MoMo or Airtel Money — processed by an admin. */
router.add('POST', '/api/coins/request', async (ctx) => {
  const u = await requireUser(ctx);
  limit(`coinreq:${u.id}`, 10, 3_600_000);
  const type = ctx.body.type === 'withdraw' ? 'withdraw' : 'deposit';
  const amount = Math.floor(Number(ctx.body.amount));
  const min = type === 'withdraw' ? 1000 : 500;
  if (!(amount >= min) || amount > 5_000_000) throw new HttpError(400, `Minimum ${type} is ${min.toLocaleString()} UGX`);
  const phone = parseUgPhone(String(ctx.body.phone || u.phone));
  if (phone.error) throw new HttpError(400, phone.error);
  if (type === 'withdraw' && lobby.isBusy(u.id)) throw new HttpError(409, 'Finish your current match first');
  // Deposits: the provider's fee is added on top, so the balance gets the full amount chosen.
  const fee = type === 'deposit' ? Math.ceil((amount * config.game.depositFeePercent) / 100) : 0;
  const pay = amount + fee;
  const wFee = type === 'withdraw' ? Math.ceil((amount * config.game.withdrawFeePercent) / 100) : 0;
  const receive = amount - wFee;
  // MTN deposits are charged straight to the player's MoMo wallet (they approve with their PIN on the phone).
  const auto = type === 'deposit' && phone.network === 'MTN' && momo.collectionReady();
  const ref = auto ? momo.newRef() : null;
  const txId = await tx(async (c) => {
    if (type === 'withdraw') {
      const r = await c.run('UPDATE users SET coins = coins - ? WHERE id=? AND coins >= ?', [amount, u.id, amount]); // held until processed
      if (!r.changes) throw new HttpError(400, 'Not enough coins');
    }
    const ins = await c.one("INSERT INTO transactions (user_id, type, amount, network, phone, status, note, ref, created_at) VALUES (?,?,?,?,?, 'pending', ?, ?, ?) RETURNING id",
      [u.id, type, amount, phone.network, phone.e164,
        fee ? `${phone.network} deposit · pay ${pay.toLocaleString()} UGX (includes ${fee.toLocaleString()} fee) → credits ${amount.toLocaleString()}`
          : wFee ? `${phone.network} withdrawal · send ${receive.toLocaleString()} UGX (${wFee.toLocaleString()} fee deducted from ${amount.toLocaleString()})`
          : `${phone.network} ${type} request`, ref, now()]);
    return Number(ins.id);
  });
  if (auto) {
    try {
      await momo.requestToPay({ ref, amount: pay, phone: phone.e164, externalId: txId, message: 'Ludo League deposit' });
    } catch (e) {
      console.error('[momo] requestToPay failed:', e.message);
      await run("UPDATE transactions SET status='failed', processed_at=?, note=? WHERE id=? AND status='pending'", [now(), 'MTN MoMo could not start the payment', txId]);
      throw new HttpError(502, 'We could not start the MTN MoMo payment. Check the number and try again.');
    }
    return { user: publicUser(await getUser(u.id)), txId, pay,
      message: `Check your phone — approve the ${pay.toLocaleString()} UGX MTN MoMo request by entering your PIN.` };
  }
  lobby.refreshUser(u.id);
  return { user: publicUser(await getUser(u.id)), message: type === 'deposit' && fee
      ? `Deposit request received. Send ${pay.toLocaleString()} UGX (includes a ${fee.toLocaleString()} fee) — you'll get ${amount.toLocaleString()} coins once it is confirmed.`
      : type === 'withdraw' && wFee
        ? `Withdrawal request received. ${amount.toLocaleString()} coins are held; you'll receive ${receive.toLocaleString()} UGX (${wFee.toLocaleString()} fee) once it is paid out.`
      : `${type === 'withdraw' ? 'Withdrawal' : 'Deposit'} request received. You'll be notified once it is processed.` };
});

/* ---- MTN MoMo: settle pending payments by asking MTN for the real status ---- */
const MOMO_EXPIRE_MS = 20 * 60_000;

async function settleMomo(row) {
  if (!row || row.status !== 'pending' || !row.ref) return row;
  try {
    if (row.type === 'deposit') {
      const st = await momo.paymentStatus(row.ref);
      if (st.status === 'SUCCESSFUL') {
        await tx(async (c) => {
          const r = await c.run("UPDATE transactions SET status='completed', processed_at=? WHERE id=? AND status='pending'", [now(), row.id]);
          if (r.changes) await c.run('UPDATE users SET coins = coins + ?, total_deposited = total_deposited + ? WHERE id=?', [row.amount, row.amount, row.user_id]);
        });
      } else if (st.status === 'FAILED' || Date.now() - Date.parse(`${row.created_at.replace(' ', 'T')}Z`) > MOMO_EXPIRE_MS) {
        await run("UPDATE transactions SET status='failed', processed_at=?, note=? WHERE id=? AND status='pending'",
          [now(), `MTN MoMo payment ${st.status === 'FAILED' ? 'was declined or failed' : 'timed out'}${st.reason ? ` (${st.reason})` : ''}`, row.id]);
      }
    } else if (row.type === 'withdraw') {
      const st = await momo.transferStatus(row.ref);
      if (st.status === 'SUCCESSFUL') {
        await tx(async (c) => {
          const r = await c.run("UPDATE transactions SET status='completed', processed_at=? WHERE id=? AND status='pending'", [now(), row.id]);
          if (r.changes) await c.run('UPDATE users SET total_withdrawn = total_withdrawn + ? WHERE id=?', [row.amount, row.user_id]);
        });
      } else if (st.status === 'FAILED') {
        await tx(async (c) => { // payout failed: give the held coins back
          const r = await c.run("UPDATE transactions SET status='failed', processed_at=?, note=? WHERE id=? AND status='pending'", [now(), `MTN MoMo payout failed${st.reason ? ` (${st.reason})` : ''} — coins returned`, row.id]);
          if (r.changes) await c.run('UPDATE users SET coins = coins + ? WHERE id=?', [row.amount, row.user_id]);
        });
      }
    }
  } catch (e) { console.error('[momo] settle', row.id, e.message); }
  const fresh = await one('SELECT * FROM transactions WHERE id=?', [row.id]);
  if (fresh && fresh.status !== 'pending') lobby.refreshUser(fresh.user_id);
  return fresh;
}

/** Background check so deposits are credited even if the player closed the app. */
export function startMomoSweeper() {
  if (!momo.collectionReady() && !momo.disbursementReady()) return;
  console.log('[momo] MTN MoMo enabled');
  setInterval(async () => {
    try {
      const rows = await all("SELECT * FROM transactions WHERE status='pending' AND ref IS NOT NULL ORDER BY id LIMIT 30");
      for (const r of rows) await settleMomo(r);
    } catch (e) { console.error('[momo] sweeper', e.message); }
  }, 10_000).unref();
}

router.add('GET', '/api/coins/transactions/:id', async (ctx) => {
  const u = await requireUser(ctx);
  let row = await one('SELECT * FROM transactions WHERE id=? AND user_id=?', [Number(ctx.params.id) || 0, u.id]);
  if (!row) throw new HttpError(404, 'Not found');
  if (row.status === 'pending' && row.ref) row = await settleMomo(row);
  return { status: row.status, note: row.note, user: publicUser(await getUser(u.id)) };
});

router.add('GET', '/api/coins/transactions', async (ctx) => {
  const u = await requireUser(ctx);
  return { transactions: await all('SELECT id, type, amount, network, status, note, created_at FROM transactions WHERE user_id=? ORDER BY id DESC LIMIT 50', [u.id]) };
});

/* ------------------------------------------------------------------ */
/* Leaderboard                                                         */
/* ------------------------------------------------------------------ */

router.add('GET', '/api/leaderboard', async (ctx) => {
  const season = currentSeason();
  const rows = await all(`SELECT u.id, u.username, u.full_name AS "fullName", COALESCE(sp.points,0) AS points, COALESCE(sp.wins,0) AS wins
                  FROM users u LEFT JOIN season_points sp ON sp.user_id=u.id AND sp.season=?
                  WHERE u.email_verified=1
                  ORDER BY points DESC, wins DESC, u.id ASC LIMIT 5000`, [season.id]);
  const ranked = rows.map((r, i) => ({ rank: i + 1, ...r }));
  const idx = ctx.userId ? ranked.findIndex((r) => r.id === ctx.userId) : -1;
  return {
    season,
    prizes: SEASON_PRIZES,
    top: ranked.slice(0, 50),
    me: idx >= 0 ? ranked[idx] : null,
    around: idx >= 0 ? ranked.slice(Math.max(0, idx - 1), idx + 2) : [],
    totalPlayers: ranked.length,
  };
});

/* ------------------------------------------------------------------ */
/* Messages: Global Chat + direct chats (rooms 'global' and 'dm-<a>-<b>') */
/* Text, stickers, voice notes, video notes; reply, edit, delete.        */
/* ------------------------------------------------------------------ */

const MSG_MAX = 300;
export const STICKERS = ['😂', '😎', '🔥', '👏', '😭', '💪', '🎲', '🏆', '👑', '🤝', '😡', '🥳', '💀', '🙏', '❤️', '👍', '🤣', '😤', '🍀', '⚡', '🎯', '🤯', '😴', '🫡'];
const MEDIA = {
  voice: { max: 4_000_000, dur: 900, mimes: /^audio\/(webm|ogg|mp4|mpeg|mp3|aac|x-m4a|m4a|wav|x-wav|3gpp|amr|flac)(;.*)?$/ },
  video: { max: 7_000_000, dur: 45, mimes: /^video\/(webm|mp4|quicktime)(;.*)?$/ },
  clip: { max: 6_800_000, dur: 900, mimes: /^video\/(webm|mp4|quicktime|3gpp|x-matroska)(;.*)?$/ },
  image: { max: 2_800_000, dur: 0, mimes: /^image\/(jpeg|png|webp|gif)$/ },
};
const MEDIA_KEEP_MS = 14 * 86400_000;
const UPLOAD_MAX = 10_000_000;         // per file (videos and audio)
const UPLOAD_PART = 1_000_000;         // bytes per chunk
const MEDIA_TOTAL_CAP = 300_000_000;   // all chat media together (the free database is small): oldest go first

async function purgeMedia() {
  const t = Date.now();
  await run('DELETE FROM chat_media_parts WHERE media_id IN (SELECT id FROM chat_media WHERE created_at < ? OR (done = 0 AND created_at < ?))', [t - MEDIA_KEEP_MS, t - 3600_000]);
  await run('DELETE FROM chat_media WHERE created_at < ? OR (done = 0 AND created_at < ?)', [t - MEDIA_KEEP_MS, t - 3600_000]);
}
async function enforceMediaCap() {
  for (let i = 0; i < 20; i++) {
    const tot = await one('SELECT COALESCE(SUM(size), 0) AS n FROM chat_media');
    if (Number(tot?.n || 0) <= MEDIA_TOTAL_CAP) return;
    const old = await one('SELECT id FROM chat_media WHERE done = 1 ORDER BY created_at ASC LIMIT 1');
    if (!old) return;
    await run('DELETE FROM chat_media_parts WHERE media_id=?', [old.id]);
    await run('DELETE FROM chat_media WHERE id=?', [old.id]);
    await run("UPDATE messages SET deleted=1, text='', media=NULL WHERE media=?", [old.id]);
  }
}

const roomOk = (room, uid) => {
  if (room === 'global') return { kind: 'global' };
  const m = /^dm-(\d+)-(\d+)$/.exec(room);
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[2]);
  if (a >= b || (a !== uid && b !== uid)) return null;
  return { kind: 'dm', peer: a === uid ? b : a };
};
const dmRoom = (x, y) => `dm-${Math.min(x, y)}-${Math.max(x, y)}`;
const peerInfo = (u) => ({ id: u.id, username: u.username, fullName: u.full_name || '', avatarV: u.avatar_v || 0 });
const previewOf = (r) => (r.deleted ? '🚫 Message deleted' : r.kind === 'voice' ? '🎤 Voice message' : r.kind === 'video' ? '🎥 Video message' : r.kind === 'clip' ? '🎥 Video' : r.kind === 'image' ? '📷 Photo' : r.kind === 'location' ? '📍 Location' : r.kind === 'sticker' ? `${r.text} Sticker` : r.text);
const SEL = 'm.id, m.room, m.sender_id, m.text, m.created_at, m.kind, m.media, m.dur, m.reply_to, m.edited_at, m.deleted, u.username, u.full_name, u.avatar_v';
const FROM = 'FROM messages m JOIN users u ON u.id = m.sender_id';

/** Rows → client messages (adds the quoted message for replies). */
async function hydrate(rows) {
  const ids = [...new Set(rows.map((r) => r.reply_to).filter(Boolean).map(Number))];
  const quoted = new Map();
  if (ids.length) {
    const q = await all(`SELECT ${SEL} ${FROM} WHERE m.id IN (${ids.map(() => '?').join(',')})`, ids);
    for (const r of q) quoted.set(Number(r.id), { id: Number(r.id), name: r.full_name || r.username, text: previewOf(r) });
  }
  return rows.map((r) => ({
    id: Number(r.id), from: r.sender_id, name: r.full_name || r.username, av: r.avatar_v || 0,
    kind: r.kind || 'text', text: r.deleted ? '' : r.text, dur: Number(r.dur || 0),
    media: r.media && !r.deleted ? `/api/media/${r.media}` : null,
    at: Number(r.created_at), edited: !!r.edited_at, deleted: !!r.deleted,
    reply: r.reply_to ? (quoted.get(Number(r.reply_to)) || { id: Number(r.reply_to), name: '', text: 'Message' }) : null,
  }));
}
async function loadMsg(id) { return (await hydrate([await one(`SELECT ${SEL} ${FROM} WHERE m.id=?`, [id])]))[0]; }

function pushChat(room, info, me, payload, extra = {}) {
  if (info.kind === 'dm') {
    lobby.sendTo(info.peer, { ...payload, room, kind: 'dm', peer: extra.mePeer });
    lobby.sendTo(me.id, { ...payload, room, kind: 'dm', peer: extra.peerPeer, echo: true });
  } else {
    for (const id of lobby.conns.keys()) lobby.sendTo(id, { ...payload, room, kind: 'global', echo: id === me.id });
  }
}
async function pushCtx(info, me) {
  if (info.kind !== 'dm') return {};
  return { mePeer: peerInfo(me), peerPeer: peerInfo(await getUser(info.peer)) };
}

async function chatRoomsFor(uid) {
  const rows = await all(
    `SELECT room FROM messages WHERE room LIKE ? OR room LIKE ? GROUP BY room ORDER BY MAX(id) DESC LIMIT 60`,
    [`dm-${uid}-%`, `dm-%-${uid}`],
  );
  return ['global', ...rows.map((r) => r.room).filter((r) => roomOk(r, uid))];
}

async function chatSummary(uid, room) {
  const info = roomOk(room, uid);
  const last = await one(`SELECT ${SEL} ${FROM} WHERE m.room=? ORDER BY m.id DESC LIMIT 1`, [room]);
  const rd = await one('SELECT last_id FROM chat_reads WHERE user_id=? AND room=?', [uid, room]);
  const unread = await one('SELECT COUNT(*) AS n FROM messages WHERE room=? AND id>? AND sender_id<>? AND deleted=0', [room, rd?.last_id || 0, uid]);
  const out = { room, kind: info.kind, unread: Math.min(Number(unread?.n || 0), 99), last: last ? { text: previewOf(last), at: Number(last.created_at), mine: last.sender_id === uid, name: last.full_name || last.username } : null };
  if (info.kind === 'dm') {
    const pu = await getUser(info.peer);
    if (!pu) return null;
    out.peer = peerInfo(pu);
    out.online = lobby.isOnline(pu.id);
  }
  return out;
}

router.add('GET', '/api/chats', async (ctx) => {
  const me = await requireUser(ctx);
  const rooms = await chatRoomsFor(me.id);
  const chats = (await Promise.all(rooms.map((r) => chatSummary(me.id, r)))).filter(Boolean);
  return { chats, unread: chats.reduce((n, c) => n + c.unread, 0) };
});

router.add('GET', '/api/chats/stickers', async (ctx) => { await requireUser(ctx); return { stickers: STICKERS }; });

router.add('GET', '/api/chats/:room/messages', async (ctx) => {
  const me = await requireUser(ctx);
  const room = ctx.params.room;
  const info = roomOk(room, me.id);
  if (!info) throw new HttpError(404, 'Chat not found');
  const after = Math.max(0, Number(ctx.query.get('after')) || 0);
  const rows = after
    ? await all(`SELECT ${SEL} ${FROM} WHERE m.room=? AND m.id>? ORDER BY m.id ASC LIMIT 100`, [room, after])
    : (await all(`SELECT ${SEL} ${FROM} WHERE m.room=? ORDER BY m.id DESC LIMIT 60`, [room])).reverse();
  const lastId = rows.length ? Number(rows[rows.length - 1].id) : 0;
  if (lastId) {
    await run(`INSERT INTO chat_reads (user_id, room, last_id) VALUES (?,?,?)
               ON CONFLICT (user_id, room) DO UPDATE SET last_id = CASE WHEN excluded.last_id > chat_reads.last_id THEN excluded.last_id ELSE chat_reads.last_id END`, [me.id, room, lastId]);
  }
  const out = { room, kind: info.kind, messages: await hydrate(rows) };
  if (info.kind === 'dm') {
    const pu = await getUser(info.peer);
    if (!pu) throw new HttpError(404, 'Player not found');
    out.peer = peerInfo(pu);
    out.online = lobby.isOnline(pu.id);
  }
  return out;
});

router.add('POST', '/api/chats/:room/messages', async (ctx) => {
  const me = await requireUser(ctx);
  const room = ctx.params.room;
  const info = roomOk(room, me.id);
  if (!info) throw new HttpError(404, 'Chat not found');
  limit(`chat:${me.id}`, 15, 10_000);
  if (info.kind === 'dm' && !(await getUser(info.peer))) throw new HttpError(404, 'Player not found');
  const kind = ['text', 'sticker', 'voice', 'video', 'clip', 'image', 'location'].includes(ctx.body.kind) ? ctx.body.kind : 'text';
  let text = '';
  let media = null;
  let dur = 0;
  if (kind === 'text') {
    text = String(ctx.body.text ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MSG_MAX);
    if (!text) throw new HttpError(400, 'Type a message first');
  } else if (kind === 'location') {
    const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(String(ctx.body.text ?? ''));
    if (!m || Math.abs(+m[1]) > 90 || Math.abs(+m[2]) > 180) throw new HttpError(400, 'Invalid location');
    text = `${m[1]},${m[2]}`;
  } else if (kind === 'sticker') {
    text = String(ctx.body.text ?? '');
    if (!STICKERS.includes(text)) throw new HttpError(400, 'Unknown sticker');
  } else {
    const spec = MEDIA[kind];
    const mime = String(ctx.body.mime || '');
    const data = String(ctx.body.data || '');
    if (!spec.mimes.test(mime)) throw new HttpError(400, 'Unsupported recording format');
    if (!data || data.length > spec.max * 1.4 || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, 'Recording is too large');
    if (Buffer.byteLength(data, 'base64') > spec.max) throw new HttpError(400, `That file is too large (max ${(spec.max / 1e6).toFixed(0)} MB)`);
    dur = spec.dur ? Math.max(1, Math.min(spec.dur, Math.round(Number(ctx.body.dur) || 1))) : 0;
    media = crypto.randomBytes(12).toString('hex');
    const t0 = Date.now();
    await purgeMedia();
    await run('INSERT INTO chat_media (id, room, owner_id, mime, data, created_at, size) VALUES (?,?,?,?,?,?,?)', [media, room, me.id, mime.split(';')[0], data, t0, Buffer.byteLength(data, 'base64')]);
    await enforceMediaCap();
  }
  let replyTo = null;
  if (ctx.body.replyTo) {
    const q = await one('SELECT id FROM messages WHERE id=? AND room=?', [Number(ctx.body.replyTo), room]);
    if (q) replyTo = Number(q.id);
  }
  const at = Date.now();
  await run('INSERT INTO messages (room, sender_id, text, created_at, kind, media, dur, reply_to) VALUES (?,?,?,?,?,?,?,?)', [room, me.id, text, at, kind, media, dur, replyTo]);
  const row = await one('SELECT id FROM messages WHERE room=? AND sender_id=? AND created_at=? ORDER BY id DESC LIMIT 1', [room, me.id, at]);
  const msg = await loadMsg(row.id);
  await pushChat(room, info, me, { t: 'chat', msg }, await pushCtx(info, me));
  await run(`INSERT INTO chat_reads (user_id, room, last_id) VALUES (?,?,?)
             ON CONFLICT (user_id, room) DO UPDATE SET last_id = excluded.last_id`, [me.id, room, msg.id]);
  return { message: msg };
});

/* ---- Large uploads (videos / audio files): start → chunks → finish ---- */
router.add('POST', '/api/chats/:room/upload', async (ctx) => {
  const me = await requireUser(ctx);
  const room = ctx.params.room;
  const info = roomOk(room, me.id);
  if (!info) throw new HttpError(404, 'Chat not found');
  limit(`upstart:${me.id}`, 20, 60_000);
  const kind = ctx.body.kind === 'voice' ? 'voice' : ctx.body.kind === 'clip' ? 'clip' : null;
  if (!kind) throw new HttpError(400, 'Only videos and audio can be uploaded this way');
  const mime = String(ctx.body.mime || '');
  if (!MEDIA[kind].mimes.test(mime)) throw new HttpError(400, 'Unsupported file format');
  const size = Math.floor(Number(ctx.body.size) || 0);
  if (size < 1) throw new HttpError(400, 'Empty file');
  if (size > UPLOAD_MAX) throw new HttpError(400, `That file is too large (max ${UPLOAD_MAX / 1e6} MB)`);
  await purgeMedia();
  const id = crypto.randomBytes(12).toString('hex');
  await run('INSERT INTO chat_media (id, room, owner_id, mime, data, created_at, size, parts, done) VALUES (?,?,?,?,?,?,?,?,0)',
    [id, room, me.id, mime.split(';')[0], '', Date.now(), size, Math.ceil(size / UPLOAD_PART)]);
  return { id, part: UPLOAD_PART, parts: Math.ceil(size / UPLOAD_PART) };
});

router.add('POST', '/api/chats/:room/upload/:id/chunk/:i', async (ctx) => {
  const me = await requireUser(ctx);
  limit(`upchunk:${me.id}`, 600, 60_000);
  const mrow = await one('SELECT * FROM chat_media WHERE id=? AND owner_id=? AND room=?', [ctx.params.id, me.id, ctx.params.room]);
  if (!mrow || mrow.done) throw new HttpError(404, 'Upload not found');
  const i = Number(ctx.params.i);
  const data = String(ctx.body.data || '');
  if (!(i >= 0 && i < mrow.parts) || !data || data.length > UPLOAD_PART * 1.4 || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpError(400, 'Bad upload part');
  await run('INSERT INTO chat_media_parts (media_id, idx, data) VALUES (?,?,?) ON CONFLICT (media_id, idx) DO UPDATE SET data = excluded.data', [mrow.id, i, data]);
  return { ok: true };
});

router.add('POST', '/api/chats/:room/upload/:id/finish', async (ctx) => {
  const me = await requireUser(ctx);
  const room = ctx.params.room;
  const info = roomOk(room, me.id);
  if (!info) throw new HttpError(404, 'Chat not found');
  const mrow = await one('SELECT * FROM chat_media WHERE id=? AND owner_id=? AND room=?', [ctx.params.id, me.id, room]);
  if (!mrow || mrow.done) throw new HttpError(404, 'Upload not found');
  const have = await one('SELECT COUNT(*) AS n FROM chat_media_parts WHERE media_id=?', [mrow.id]);
  if (Number(have.n) !== Number(mrow.parts)) throw new HttpError(400, 'Upload incomplete — please try again');
  const kind = ctx.body.kind === 'voice' ? 'voice' : 'clip';
  const dur = Math.max(1, Math.min(86400, Math.round(Number(ctx.body.dur) || 1)));
  let replyTo = null;
  if (ctx.body.replyTo) {
    const q = await one('SELECT id FROM messages WHERE id=? AND room=?', [Number(ctx.body.replyTo), room]);
    if (q) replyTo = Number(q.id);
  }
  await run('UPDATE chat_media SET done=1 WHERE id=?', [mrow.id]);
  const at = Date.now();
  await run('INSERT INTO messages (room, sender_id, text, created_at, kind, media, dur, reply_to) VALUES (?,?,?,?,?,?,?,?)', [room, me.id, '', at, kind, mrow.id, dur, replyTo]);
  const row = await one('SELECT id FROM messages WHERE room=? AND sender_id=? AND created_at=? ORDER BY id DESC LIMIT 1', [room, me.id, at]);
  const msg = await loadMsg(row.id);
  await pushChat(room, info, me, { t: 'chat', msg }, await pushCtx(info, me));
  await run(`INSERT INTO chat_reads (user_id, room, last_id) VALUES (?,?,?)
             ON CONFLICT (user_id, room) DO UPDATE SET last_id = excluded.last_id`, [me.id, room, msg.id]);
  await enforceMediaCap();
  return { message: msg };
});

async function ownMessage(ctx) {
  const me = await requireUser(ctx);
  const room = ctx.params.room;
  const info = roomOk(room, me.id);
  if (!info) throw new HttpError(404, 'Chat not found');
  const m = await one('SELECT * FROM messages WHERE id=? AND room=?', [Number(ctx.params.id), room]);
  if (!m) throw new HttpError(404, 'Message not found');
  if (m.sender_id !== me.id) throw new HttpError(403, 'You can only change your own messages');
  if (m.deleted) throw new HttpError(400, 'Message was deleted');
  return { me, room, info, m };
}

router.add('POST', '/api/chats/:room/messages/:id/edit', async (ctx) => {
  const { me, room, info, m } = await ownMessage(ctx);
  limit(`chatedit:${me.id}`, 20, 60_000);
  if (m.kind !== 'text') throw new HttpError(400, 'Only text messages can be edited');
  const text = String(ctx.body.text ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MSG_MAX);
  if (!text) throw new HttpError(400, 'Message cannot be empty');
  await run('UPDATE messages SET text=?, edited_at=? WHERE id=?', [text, Date.now(), m.id]);
  const msg = await loadMsg(m.id);
  await pushChat(room, info, me, { t: 'chatUpdate', msg }, await pushCtx(info, me));
  return { message: msg };
});

router.add('POST', '/api/chats/:room/messages/:id/delete', async (ctx) => {
  const { me, room, info, m } = await ownMessage(ctx);
  await run("UPDATE messages SET deleted=1, text='', media=NULL WHERE id=?", [m.id]);
  if (m.media) { await run('DELETE FROM chat_media_parts WHERE media_id=?', [m.media]); await run('DELETE FROM chat_media WHERE id=?', [m.media]); }
  const msg = await loadMsg(m.id);
  await pushChat(room, info, me, { t: 'chatUpdate', msg }, await pushCtx(info, me));
  return { message: msg };
});

/** Voice / video note bytes (supports Range so <audio>/<video> can seek). */
router.add('GET', '/api/media/:id', async (ctx) => {
  const me = await requireUser(ctx);
  const r = await one('SELECT * FROM chat_media WHERE id=?', [ctx.params.id]);
  if (!r || !roomOk(r.room, me.id) || !r.done) throw new HttpError(404, 'Not found');
  if (r.parts > 0) {                                   // big upload stored in 1 MB parts: stream only what is asked for
    const total = Number(r.size);
    const h = { 'Content-Type': r.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' };
    const rg = /^bytes=(\d*)-(\d*)$/.exec(ctx.req.headers.range || '');
    let start = 0; let end = total - 1; let status = 200;
    if (rg && (rg[1] || rg[2])) {
      start = rg[1] ? Number(rg[1]) : Math.max(0, total - Number(rg[2]));
      end = rg[1] && rg[2] ? Math.min(Number(rg[2]), total - 1) : total - 1;
      if (start > end || start >= total) { ctx.raw = { status: 416, headers: { ...h, 'Content-Range': `bytes */${total}` }, body: '' }; return; }
      status = 206;
      h['Content-Range'] = `bytes ${start}-${end}/${total}`;
    }
    h['Content-Length'] = end - start + 1;
    async function* gen() {
      for (let i = Math.floor(start / UPLOAD_PART); i <= Math.floor(end / UPLOAD_PART); i++) {
        const part = await one('SELECT data FROM chat_media_parts WHERE media_id=? AND idx=?', [r.id, i]);
        if (!part) return;
        const b = Buffer.from(part.data, 'base64');
        const from = Math.max(0, start - i * UPLOAD_PART);
        const to = Math.min(b.length, end - i * UPLOAD_PART + 1);
        yield b.subarray(from, to);
      }
    }
    ctx.raw = { status, headers: h, chunks: gen() };
    return;
  }
  const buf = Buffer.from(r.data, 'base64');
  const headers = { 'Content-Type': r.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=86400' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(ctx.req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, buf.length - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : buf.length - 1;
    end = Math.min(end, buf.length - 1);
    if (start > end) { ctx.raw = { status: 416, headers: { ...headers, 'Content-Range': `bytes */${buf.length}` }, body: '' }; return; }
    ctx.raw = { status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': end - start + 1 }, body: buf.subarray(start, end + 1) };
    return;
  }
  ctx.raw = { status: 200, headers: { ...headers, 'Content-Length': buf.length }, body: buf };
});

router.add('GET', '/api/users/search', async (ctx) => {
  const me = await requireUser(ctx);
  limit(`usearch:${me.id}`, 40, 60_000);
  const q = String(ctx.query.get('q') || '').trim().slice(0, 30).toLowerCase();
  if (q.length < 2) return { users: [] };
  const rows = await all(
    `SELECT id, username, full_name, avatar_v FROM users WHERE email_verified=1 AND id<>? AND (lower(username) LIKE ? OR lower(full_name) LIKE ?) ORDER BY lower(username) LIMIT 15`,
    [me.id, `%${q.replace(/[%_]/g, '')}%`, `%${q.replace(/[%_]/g, '')}%`]);
  return { users: rows.map((u) => ({ ...peerInfo(u), room: dmRoom(me.id, u.id), online: lobby.isOnline(u.id) })) };
});

/* ------------------------------------------------------------------ */
/* Admin (header x-admin-key: ADMIN_KEY)                               */
/* ------------------------------------------------------------------ */

function requireAdmin(ctx) {
  const key = ctx.req.headers['x-admin-key'] || ctx.query.get('key');
  if (!config.adminKey) throw new HttpError(503, 'Set ADMIN_KEY in .env to enable the admin panel');
  limit(`admin:${ctx.ip}`, 120, 60_000);
  if (key !== config.adminKey) throw new HttpError(401, 'Invalid admin key');
}

const ADMIN_USER_COLS = 'id, username, full_name, email, phone, network, email_verified, phone_verified, total_deposited, total_withdrawn, coins AS balance, coins, savings, points, wins, losses, games, created_at, last_login_at';

router.add('GET', '/api/admin/overview', async (ctx) => {
  requireAdmin(ctx);
  const n = async (sql) => (await one(sql)).n;
  return {
    stats: {
      users: await n('SELECT COUNT(*) AS n FROM users'),
      verified: await n('SELECT COUNT(*) AS n FROM users WHERE email_verified=1'),
      matches: await n('SELECT COUNT(*) AS n FROM matches'),
      coinsInCirculation: await n('SELECT COALESCE(SUM(coins+savings),0) AS n FROM users'),
      pendingRequests: await n("SELECT COUNT(*) AS n FROM transactions WHERE status='pending'"),
      online: lobby.onlineCount(),
    },
    users: await all(`SELECT ${ADMIN_USER_COLS}, password_hash FROM users ORDER BY lower(full_name) ASC, id ASC LIMIT 1000`),
    transactions: await all(`SELECT t.*, u.username FROM transactions t JOIN users u ON u.id=t.user_id
                             ORDER BY CASE WHEN t.status='pending' THEN 0 ELSE 1 END, t.id DESC LIMIT 300`),
    matches: await all('SELECT * FROM matches ORDER BY id DESC LIMIT 200'),
  };
});

router.add('POST', '/api/admin/transactions/:id', async (ctx) => {
  requireAdmin(ctx);
  const approve = ctx.body.action === 'approve';
  // Approving an MTN withdrawal sends the money through MoMo; the sweeper marks it completed once MTN confirms.
  if (approve && momo.disbursementReady()) {
    const w = await one("SELECT * FROM transactions WHERE id=? AND status='pending'", [Number(ctx.params.id)]);
    if (w && w.type === 'withdraw' && w.network === 'MTN' && !w.ref) {
      const ref = momo.newRef();
      const payout = w.amount - Math.ceil((w.amount * config.game.withdrawFeePercent) / 100);
      const claim = await run("UPDATE transactions SET ref=? WHERE id=? AND status='pending' AND ref IS NULL", [ref, w.id]);
      if (!claim.changes) throw new HttpError(409, 'Already being processed');
      try {
        await momo.transfer({ ref, amount: payout, phone: w.phone, externalId: w.id, message: 'Ludo League withdrawal' });
      } catch (e) {
        await run('UPDATE transactions SET ref=NULL WHERE id=?', [w.id]);
        console.error('[momo] transfer failed:', e.message);
        throw new HttpError(502, 'MTN MoMo payout could not be started — try again');
      }
      return { ok: true, sent: true };
    }
  }
  const t = await tx(async (c) => {
    const row = await c.one('SELECT * FROM transactions WHERE id=?', [Number(ctx.params.id)]);
    if (!row || row.status !== 'pending') throw new HttpError(404, 'Pending transaction not found');
    // Guarded on status so a double click can't credit twice.
    const r = await c.run("UPDATE transactions SET status=?, processed_at=? WHERE id=? AND status='pending'",
      [approve ? 'completed' : 'rejected', now(), row.id]);
    if (!r.changes) throw new HttpError(409, 'Already processed');
    if (row.type === 'deposit' && approve) await c.run('UPDATE users SET coins = coins + ?, total_deposited = total_deposited + ? WHERE id=?', [row.amount, row.amount, row.user_id]);
    if (row.type === 'withdraw' && approve) await c.run('UPDATE users SET total_withdrawn = total_withdrawn + ? WHERE id=?', [row.amount, row.user_id]); // coins were held at request time
    if (row.type === 'withdraw' && !approve) await c.run('UPDATE users SET coins = coins + ? WHERE id=?', [row.amount, row.user_id]); // refund hold
    return row;
  });
  lobby.refreshUser(t.user_id);
  return { ok: true };
});

/** Admin: which MoMo pieces are configured + sandbox helper (creates the API user/key from a subscription key). */
router.add('GET', '/api/admin/momo', async (ctx) => {
  requireAdmin(ctx);
  return { collection: momo.collectionReady(), disbursement: momo.disbursementReady(), env: process.env.MOMO_ENV || 'sandbox' };
});
router.add('POST', '/api/admin/momo/sandbox-setup', async (ctx) => {
  requireAdmin(ctx);
  limit('momo-setup', 10, 3_600_000);
  try {
    return { env: await momo.provisionSandbox(String(ctx.body.subKey || '').trim(), String(ctx.body.product || 'collection')) };
  } catch (e) { throw new HttpError(400, e.message); }
});

router.add('POST', '/api/admin/users/:id/coins', async (ctx) => {
  requireAdmin(ctx);
  const amount = Math.trunc(Number(ctx.body.amount));
  if (!amount) throw new HttpError(400, 'Amount required');
  const id = Number(ctx.params.id);
  await tx(async (c) => {
    await c.run('UPDATE users SET coins = CASE WHEN coins + ? < 0 THEN 0 ELSE coins + ? END WHERE id=?', [amount, amount, id]);
    await c.run("INSERT INTO transactions (user_id, type, amount, note, created_at) VALUES (?, 'admin_adjust', ?, ?, ?)",
      [id, amount, String(ctx.body.note || 'Admin adjustment').slice(0, 120), now()]);
  });
  lobby.refreshUser(id);
  return { ok: true };
});

router.add('GET', '/api/admin/users.csv', async (ctx) => {
  requireAdmin(ctx);
  const rows = await all(`SELECT ${ADMIN_USER_COLS} FROM users ORDER BY lower(full_name) ASC, id ASC`);
  const cols = ADMIN_USER_COLS.split(', ').map((c) => c.split(' AS ').pop());
  const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
  ctx.raw = { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ludo-league-users.csv"' }, body: csv };
});

/* ------------------------------------------------------------------ */
/* Profile picture + account details                                   */
/* ------------------------------------------------------------------ */

router.add('GET', '/api/avatar/:id', async (ctx) => {
  await requireUser(ctx);
  const row = await one('SELECT avatar FROM users WHERE id=?', [Number(ctx.params.id) || 0]);
  if (!row?.avatar) throw new HttpError(404, 'No photo');
  ctx.raw = {
    status: 200,
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=604800', 'X-Content-Type-Options': 'nosniff' },
    body: Buffer.from(row.avatar, 'base64'),
  };
});

router.add('POST', '/api/profile/avatar', async (ctx) => {
  const u = await requireUser(ctx);
  limit(`avatar:${u.id}`, 20, 3_600_000);
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(ctx.body.image || ''));
  if (!m) throw new HttpError(400, 'Please choose a photo');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 200 || buf.length > 250_000 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new HttpError(400, 'That photo could not be used — try another');
  await run('UPDATE users SET avatar=?, avatar_v = avatar_v + 1 WHERE id=?', [m[1], u.id]);
  lobby.refreshUser(u.id);
  return { user: publicUser(await getUser(u.id)) };
});

router.add('POST', '/api/profile/avatar/remove', async (ctx) => {
  const u = await requireUser(ctx);
  await run('UPDATE users SET avatar=NULL, avatar_v = avatar_v + 1 WHERE id=?', [u.id]);
  lobby.refreshUser(u.id);
  return { user: publicUser(await getUser(u.id)) };
});

/** Edit name / username / phone. Changing the phone (your login) needs your password. */
router.add('POST', '/api/account/update', async (ctx) => {
  const u = await requireUser(ctx);
  limit(`acct:${u.id}`, 20, 3_600_000);
  const b = ctx.body;
  const fields = {};
  const set = {};
  if (b.fullName != null) {
    const fullName = String(b.fullName).trim().replace(/\s+/g, ' ');
    const err = validateFullName(fullName);
    if (err) fields.fullName = err; else set.full_name = fullName;
  }
  if (b.username != null && String(b.username).trim() !== u.username) {
    const username = String(b.username).trim();
    const err = validateUsername(username);
    if (err) fields.username = err;
    else if (await one('SELECT 1 FROM users WHERE lower(username)=lower(?) AND id<>?', [username, u.id])) fields.username = 'That username is taken';
    else set.username = username;
  }
  if (b.phone != null) {
    const phone = parseUgPhone(String(b.phone));
    if (phone.error) fields.phone = phone.error;
    else if (phone.e164 !== u.phone) {
      if (!(await verifyPassword(String(b.currentPassword || ''), u.password_hash))) fields.currentPassword = 'Enter your current password to change your phone number';
      else if (await one('SELECT 1 FROM users WHERE phone=? AND id<>?', [phone.e164, u.id])) fields.phone = 'An account with this phone number already exists';
      else { set.phone = phone.e164; set.network = phone.network; }
    }
  }
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0], { fields });
  const keys = Object.keys(set);
  if (keys.length) await run(`UPDATE users SET ${keys.map((k) => `${k}=?`).join(', ')} WHERE id=?`, [...Object.values(set), u.id]);
  lobby.refreshUser(u.id);
  return { user: publicUser(await getUser(u.id)) };
});

/** Change email: a code is sent to the NEW address and must be entered to confirm. */
const pendingEmail = new Map(); // userId -> { email, exp }
router.add('POST', '/api/account/email', async (ctx) => {
  const u = await requireUser(ctx);
  limit(`email-change:${u.id}`, 6, 3_600_000);
  if (!(await verifyPassword(String(ctx.body.password || ''), u.password_hash))) throw new HttpError(401, 'Your password is incorrect');
  const email = normalizeEmail(ctx.body.email);
  const err = await validateEmail(email, { mxCheck: config.emailMxCheck });
  if (err) throw new HttpError(400, err);
  if (email === u.email.toLowerCase()) throw new HttpError(400, 'That is already your email');
  if (await one('SELECT 1 FROM users WHERE lower(email)=? AND id<>?', [email, u.id])) throw new HttpError(409, 'An account with this email already exists');
  const r = await issueCode(u.id, 'email', 'verify');
  if (r.error) throw new HttpError(429, r.error, { retryIn: r.retryIn });
  try {
    await sendMail({ to: email, ...codeEmail({ username: u.full_name || u.username, code: r.code, purpose: 'verify' }) });
  } catch (e) {
    console.error('[account] email change delivery failed:', e.message);
    throw new HttpError(502, 'We could not send the code. Check the address or try again shortly.');
  }
  pendingEmail.set(u.id, { email, exp: Date.now() + 10 * 60_000 });
  return { sent: true, devCode: config.devExposeCodes && !emailConfigured() ? r.code : undefined };
});

router.add('POST', '/api/account/email/confirm', async (ctx) => {
  const u = await requireUser(ctx);
  limit(`email-confirm:${u.id}`, 10, 900_000);
  const p = pendingEmail.get(u.id);
  if (!p || p.exp < Date.now()) throw new HttpError(400, 'Start the email change again');
  const err = await checkCode(u.id, 'email', 'verify', String(ctx.body.code || ''));
  if (err) throw new HttpError(400, err);
  try {
    await run('UPDATE users SET email=?, email_verified=1 WHERE id=?', [p.email, u.id]);
  } catch { throw new HttpError(409, 'An account with this email already exists'); }
  pendingEmail.delete(u.id);
  return { user: publicUser(await getUser(u.id)) };
});

router.add('POST', '/api/account/password', async (ctx) => {
  const u = await requireUser(ctx);
  limit(`pw-change:${u.id}`, 8, 3_600_000);
  if (!(await verifyPassword(String(ctx.body.currentPassword || ''), u.password_hash))) throw new HttpError(401, 'Your current password is incorrect');
  const pErr = validatePassword(ctx.body.newPassword, u.username);
  if (pErr) throw new HttpError(400, pErr);
  await run('UPDATE users SET password_hash=? WHERE id=?', [await hashPassword(ctx.body.newPassword), u.id]);
  await run('DELETE FROM biometric_tokens WHERE user_id=?', [u.id]); // a password change turns fingerprint login off everywhere
  return { ok: true };
});
