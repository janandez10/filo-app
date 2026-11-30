import { config } from './config.js';
import { db, q, tx, getUser, publicUser } from './db.js';
import { HttpError, Router } from './http.js';
import {
  hashPassword, verifyPassword, signToken, readToken, issueCode, checkCode,
  createSession, destroySession, sessionCookie, SESSION_COOKIE, rateLimit,
} from './security.js';
import {
  validateUsername, validatePassword, validateEmail, normalizeEmail, parseUgPhone, passwordProblems,
} from './validators.js';
import { sendMail, codeEmail, emailConfigured } from './mailer.js';
import { sendSms, smsConfigured } from './sms.js';
import { currentSeason, SEASON_PRIZES } from './season.js';
import { lobby } from './game-server.js';

export const router = new Router();
const PENDING_TTL = 60 * 60_000;

const maskEmail = (e) => e.replace(/^(.{2})[^@]*(@.*)$/, (_, a, b) => `${a}•••${b}`);
const maskPhone = (p) => `${p.slice(0, 7)}•••${p.slice(-2)}`;

function limit(key, n, windowMs) {
  const retry = rateLimit(key, n, windowMs);
  if (retry) throw new HttpError(429, `Too many attempts. Try again in ${retry}s.`, { retryIn: retry });
}

function requireUser(ctx) {
  if (!ctx.userId) throw new HttpError(401, 'Please log in');
  const u = getUser(ctx.userId);
  if (!u) throw new HttpError(401, 'Please log in');
  return u;
}

/** Issue + deliver a code. Returns the code only when dev exposure is enabled. */
async function deliverCode(user, channel, purpose) {
  const r = issueCode(user.id, channel, purpose);
  if (r.error) return { error: r.error, retryIn: r.retryIn };
  if (channel === 'email') {
    await sendMail({ to: user.email, ...codeEmail({ username: user.username, code: r.code, purpose }) });
  } else {
    await sendSms(user.phone, `Ludo League code: ${r.code}. Expires in 10 min. Never share this code.`);
  }
  const devVisible = config.devExposeCodes && !(channel === 'email' ? emailConfigured() : smsConfigured());
  return { sent: true, devCode: devVisible ? r.code : undefined };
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

function pendingUser(token) {
  const data = readToken(token);
  if (!data || data.p !== 'verify') throw new HttpError(400, 'Verification session expired — please log in again');
  const u = getUser(data.uid);
  if (!u) throw new HttpError(400, 'Account not found');
  return u;
}

async function sendVerificationCodes(user) {
  const devCodes = {};
  const errors = [];
  for (const ch of ['email', 'phone']) {
    if (ch === 'email' ? user.email_verified : user.phone_verified) continue;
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
}));

router.add('POST', '/api/auth/password-check', ({ body }) => ({ problems: passwordProblems(body.password, body.username) }));

router.add('POST', '/api/auth/register', async (ctx) => {
  limit(`reg:${ctx.ip}`, 10, 3_600_000);
  const { body } = ctx;
  const username = String(body.username || '').trim();
  const email = normalizeEmail(body.email);
  const phone = parseUgPhone(String(body.phone || ''));

  const fields = {};
  const uErr = validateUsername(username); if (uErr) fields.username = uErr;
  const pErr = validatePassword(body.password, username); if (pErr) fields.password = pErr;
  if (body.confirmPassword !== undefined && body.confirmPassword !== body.password) fields.confirmPassword = 'Passwords do not match';
  if (phone.error) fields.phone = phone.error;
  const eErr = await validateEmail(email, { mxCheck: config.emailMxCheck }); if (eErr) fields.email = eErr;
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0], { fields });

  // Free up identifiers held by stale, never-verified sign-ups (older than 30 min).
  q(`DELETE FROM users WHERE (email_verified=0 OR phone_verified=0)
       AND created_at < datetime('now','-30 minutes')
       AND (username=? COLLATE NOCASE OR email=? COLLATE NOCASE OR phone=?)`).run(username, email, phone.e164);

  const clash = q('SELECT username, email, phone FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE OR phone=?')
    .all(username, email, phone.e164);
  for (const c of clash) {
    if (c.username.toLowerCase() === username.toLowerCase()) fields.username = 'That username is taken';
    if (c.email.toLowerCase() === email) fields.email = 'An account with this email already exists';
    if (c.phone === phone.e164) fields.phone = 'An account with this phone number already exists';
  }
  if (Object.keys(fields).length) throw new HttpError(409, Object.values(fields)[0], { fields });

  const hash = await hashPassword(body.password);
  const { lastInsertRowid } = q('INSERT INTO users (username, email, phone, network, password_hash) VALUES (?,?,?,?,?)')
    .run(username, email, phone.e164, phone.network, hash);
  const user = getUser(Number(lastInsertRowid));
  try {
    const sent = await sendVerificationCodes(user);
    return pendingPayload(user, sent);
  } catch (e) {
    q('DELETE FROM users WHERE id=?').run(user.id);
    throw e;
  }
});

router.add('POST', '/api/auth/resend', async (ctx) => {
  limit(`resend:${ctx.ip}`, 12, 3_600_000);
  const user = pendingUser(ctx.body.pendingToken);
  const channel = ctx.body.channel === 'phone' ? 'phone' : 'email';
  if (channel === 'email' ? user.email_verified : user.phone_verified) return { ok: true, alreadyVerified: true };
  const r = await deliverCode(user, channel, 'verify');
  if (r.error) throw new HttpError(429, r.error, { retryIn: r.retryIn });
  return { ok: true, devCode: r.devCode };
});

router.add('POST', '/api/auth/verify', async (ctx) => {
  limit(`verify:${ctx.ip}`, 30, 900_000);
  const user = pendingUser(ctx.body.pendingToken);
  const fields = {};
  if (!user.email_verified) {
    const e = checkCode(user.id, 'email', 'verify', String(ctx.body.emailCode || ''), { consume: false });
    if (e) fields.emailCode = e;
  }
  if (!user.phone_verified) {
    const e = checkCode(user.id, 'phone', 'verify', String(ctx.body.phoneCode || ''), { consume: false });
    if (e) fields.phoneCode = e;
  }
  if (Object.keys(fields).length) throw new HttpError(400, Object.values(fields)[0], { fields });

  tx(() => {
    q('UPDATE verification_codes SET consumed=1 WHERE user_id=? AND purpose=?').run(user.id, 'verify');
    q('UPDATE users SET email_verified=1, phone_verified=1 WHERE id=?').run(user.id);
    const first = !q("SELECT 1 FROM transactions WHERE user_id=? AND type='welcome_bonus'").get(user.id);
    if (first && config.game.welcomeCoins > 0) {
      q('UPDATE users SET coins = coins + ? WHERE id=?').run(config.game.welcomeCoins, user.id);
      q("INSERT INTO transactions (user_id, type, amount, note) VALUES (?, 'welcome_bonus', ?, 'Welcome to Ludo League')")
        .run(user.id, config.game.welcomeCoins);
    }
  });
  const token = createSession(user.id, ctx.req);
  ctx.setCookie(sessionCookie(token, config.sessionDays * 86400));
  return { user: publicUser(getUser(user.id)) };
});

router.add('POST', '/api/auth/login', async (ctx) => {
  const username = String(ctx.body.username || '').trim();
  limit(`login:${ctx.ip}`, 20, 900_000);
  limit(`login-user:${username.toLowerCase()}`, 10, 900_000);
  const phone = parseUgPhone(String(ctx.body.phone || ''));
  const user = username ? q('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(username) : null;
  // Always run the hash to keep timing uniform.
  const pwOk = await verifyPassword(String(ctx.body.password || ''), user?.password_hash || 'scrypt$16384$8$1$AAAA$AAAA');
  if (!user || !pwOk || phone.error || phone.e164 !== user.phone) {
    throw new HttpError(401, 'Username, phone number or password is incorrect');
  }
  if (!user.email_verified || !user.phone_verified) {
    let sent = {};
    try { sent = await sendVerificationCodes(user); } catch { /* user can resend */ }
    throw new HttpError(403, 'Please verify your email and phone number to continue', {
      needsVerification: true, ...pendingPayload(user, sent),
    });
  }
  const token = createSession(user.id, ctx.req);
  ctx.setCookie(sessionCookie(token, config.sessionDays * 86400));
  return { user: publicUser(user) };
});

router.add('POST', '/api/auth/logout', (ctx) => {
  destroySession(ctx.cookies[SESSION_COOKIE]);
  ctx.setCookie(sessionCookie('', 0));
  return { ok: true };
});

router.add('POST', '/api/auth/forgot', async (ctx) => {
  limit(`forgot:${ctx.ip}`, 8, 3_600_000);
  const email = normalizeEmail(ctx.body.email);
  const user = email ? q('SELECT * FROM users WHERE email=? COLLATE NOCASE').get(email) : null;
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
  const user = email ? q('SELECT * FROM users WHERE email=? COLLATE NOCASE').get(email) : null;
  if (!user) throw new HttpError(400, 'Invalid or expired code', { fields: { code: 'Invalid or expired code' } });
  const pErr = validatePassword(ctx.body.password, user.username);
  if (pErr) throw new HttpError(400, pErr, { fields: { password: pErr } });
  const cErr = checkCode(user.id, 'email', 'reset', String(ctx.body.code || ''));
  if (cErr) throw new HttpError(400, cErr, { fields: { code: cErr } });
  const hash = await hashPassword(ctx.body.password);
  tx(() => {
    // A successful reset also proves email ownership.
    q('UPDATE users SET password_hash=?, email_verified=1 WHERE id=?').run(hash, user.id);
    q('DELETE FROM sessions WHERE user_id=?').run(user.id);
  });
  return { ok: true };
});

router.add('GET', '/api/me', (ctx) => ({ user: publicUser(requireUser(ctx)) }));

/* ------------------------------------------------------------------ */
/* Coins                                                               */
/* ------------------------------------------------------------------ */

router.add('POST', '/api/coins/daily', (ctx) => {
  const u = requireUser(ctx);
  if (u.last_daily_claim && Date.now() - Date.parse(`${u.last_daily_claim}Z`) < 86_400_000) {
    const next = Date.parse(`${u.last_daily_claim}Z`) + 86_400_000;
    throw new HttpError(429, 'Daily coins already claimed', { nextClaimAt: next });
  }
  tx(() => {
    q("UPDATE users SET coins = coins + ?, last_daily_claim = datetime('now') WHERE id=?").run(config.game.dailyCoins, u.id);
    q("INSERT INTO transactions (user_id, type, amount, note) VALUES (?, 'daily_bonus', ?, 'Daily free coins')").run(u.id, config.game.dailyCoins);
  });
  lobby.refreshUser(u.id);
  return { user: publicUser(getUser(u.id)), amount: config.game.dailyCoins };
});

router.add('POST', '/api/coins/savings', (ctx) => {
  const u = requireUser(ctx);
  const amount = Math.floor(Number(ctx.body.amount));
  const dir = ctx.body.direction === 'out' ? 'out' : 'in';
  if (!(amount > 0)) throw new HttpError(400, 'Enter an amount');
  if (lobby.isBusy(u.id)) throw new HttpError(409, 'Finish your current match first');
  tx(() => {
    const fresh = getUser(u.id);
    if (dir === 'in' && fresh.coins < amount) throw new HttpError(400, 'Not enough coins');
    if (dir === 'out' && fresh.savings < amount) throw new HttpError(400, 'Not enough savings');
    const delta = dir === 'in' ? amount : -amount;
    q('UPDATE users SET coins = coins - ?, savings = savings + ? WHERE id=?').run(delta, delta, u.id);
    q('INSERT INTO transactions (user_id, type, amount, note) VALUES (?,?,?,?)')
      .run(u.id, dir === 'in' ? 'savings_in' : 'savings_out', amount, dir === 'in' ? 'Moved to savings' : 'Moved from savings');
  });
  lobby.refreshUser(u.id);
  return { user: publicUser(getUser(u.id)) };
});

/** Deposit / withdrawal requests via MTN MoMo or Airtel Money — processed by an admin. */
router.add('POST', '/api/coins/request', (ctx) => {
  const u = requireUser(ctx);
  limit(`coinreq:${u.id}`, 10, 3_600_000);
  const type = ctx.body.type === 'withdraw' ? 'withdraw' : 'deposit';
  const amount = Math.floor(Number(ctx.body.amount));
  const min = type === 'withdraw' ? 1000 : 500;
  if (!(amount >= min) || amount > 5_000_000) throw new HttpError(400, `Minimum ${type} is ${min.toLocaleString()} UGX`);
  const phone = parseUgPhone(String(ctx.body.phone || u.phone));
  if (phone.error) throw new HttpError(400, phone.error);
  if (type === 'withdraw' && lobby.isBusy(u.id)) throw new HttpError(409, 'Finish your current match first');
  tx(() => {
    if (type === 'withdraw') {
      const fresh = getUser(u.id);
      if (fresh.coins < amount) throw new HttpError(400, 'Not enough coins');
      q('UPDATE users SET coins = coins - ? WHERE id=?').run(amount, u.id); // held until processed
    }
    q("INSERT INTO transactions (user_id, type, amount, network, phone, status, note) VALUES (?,?,?,?,?, 'pending', ?)")
      .run(u.id, type, amount, phone.network, phone.e164, `${phone.network} ${type} request`);
  });
  lobby.refreshUser(u.id);
  return { user: publicUser(getUser(u.id)), message: `${type === 'withdraw' ? 'Withdrawal' : 'Deposit'} request received. You'll be notified once it is processed.` };
});

router.add('GET', '/api/coins/transactions', (ctx) => {
  const u = requireUser(ctx);
  return { transactions: q('SELECT id, type, amount, network, status, note, created_at FROM transactions WHERE user_id=? ORDER BY id DESC LIMIT 50').all(u.id) };
});

/* ------------------------------------------------------------------ */
/* Leaderboard                                                         */
/* ------------------------------------------------------------------ */

router.add('GET', '/api/leaderboard', (ctx) => {
  const season = currentSeason();
  const rows = q(`SELECT u.id, u.username, COALESCE(sp.points,0) AS points, COALESCE(sp.wins,0) AS wins
                  FROM users u LEFT JOIN season_points sp ON sp.user_id=u.id AND sp.season=?
                  WHERE u.email_verified=1 AND u.phone_verified=1
                  ORDER BY points DESC, wins DESC, u.id ASC`).all(season.id);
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
/* Admin (header x-admin-key: ADMIN_KEY)                               */
/* ------------------------------------------------------------------ */

function requireAdmin(ctx) {
  const key = ctx.req.headers['x-admin-key'] || ctx.query.get('key');
  if (!config.adminKey) throw new HttpError(503, 'Set ADMIN_KEY in .env to enable the admin panel');
  limit(`admin:${ctx.ip}`, 120, 60_000);
  if (key !== config.adminKey) throw new HttpError(401, 'Invalid admin key');
}

const ADMIN_USER_COLS = 'id, username, email, phone, network, email_verified, phone_verified, coins, savings, points, wins, losses, games, created_at, last_login_at';

router.add('GET', '/api/admin/overview', (ctx) => {
  requireAdmin(ctx);
  const one = (sql) => Object.values(db.prepare(sql).get())[0];
  return {
    stats: {
      users: one('SELECT COUNT(*) FROM users'),
      verified: one('SELECT COUNT(*) FROM users WHERE email_verified=1 AND phone_verified=1'),
      matches: one('SELECT COUNT(*) FROM matches'),
      coinsInCirculation: one('SELECT COALESCE(SUM(coins+savings),0) FROM users'),
      pendingRequests: one("SELECT COUNT(*) FROM transactions WHERE status='pending'"),
      online: lobby.onlineCount(),
    },
    users: db.prepare(`SELECT ${ADMIN_USER_COLS} FROM users ORDER BY id DESC LIMIT 500`).all(),
    transactions: db.prepare(`SELECT t.*, u.username FROM transactions t JOIN users u ON u.id=t.user_id ORDER BY (t.status='pending') DESC, t.id DESC LIMIT 300`).all(),
    matches: db.prepare('SELECT * FROM matches ORDER BY id DESC LIMIT 200').all(),
  };
});

router.add('POST', '/api/admin/transactions/:id', (ctx) => {
  requireAdmin(ctx);
  const t = q('SELECT * FROM transactions WHERE id=?').get(Number(ctx.params.id));
  if (!t || t.status !== 'pending') throw new HttpError(404, 'Pending transaction not found');
  const approve = ctx.body.action === 'approve';
  tx(() => {
    q("UPDATE transactions SET status=?, processed_at=datetime('now') WHERE id=?").run(approve ? 'completed' : 'rejected', t.id);
    if (t.type === 'deposit' && approve) q('UPDATE users SET coins = coins + ? WHERE id=?').run(t.amount, t.user_id);
    if (t.type === 'withdraw' && !approve) q('UPDATE users SET coins = coins + ? WHERE id=?').run(t.amount, t.user_id); // refund hold
  });
  lobby.refreshUser(t.user_id);
  return { ok: true };
});

router.add('POST', '/api/admin/users/:id/coins', (ctx) => {
  requireAdmin(ctx);
  const amount = Math.trunc(Number(ctx.body.amount));
  if (!amount) throw new HttpError(400, 'Amount required');
  const id = Number(ctx.params.id);
  tx(() => {
    q('UPDATE users SET coins = MAX(0, coins + ?) WHERE id=?').run(amount, id);
    q("INSERT INTO transactions (user_id, type, amount, note) VALUES (?, 'admin_adjust', ?, ?)").run(id, amount, String(ctx.body.note || 'Admin adjustment').slice(0, 120));
  });
  lobby.refreshUser(id);
  return { ok: true };
});

router.add('GET', '/api/admin/users.csv', (ctx) => {
  requireAdmin(ctx);
  const rows = db.prepare(`SELECT ${ADMIN_USER_COLS} FROM users ORDER BY id`).all();
  const cols = ADMIN_USER_COLS.split(', ');
  const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
  ctx.raw = { status: 200, headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ludo-league-users.csv"' }, body: csv };
});
