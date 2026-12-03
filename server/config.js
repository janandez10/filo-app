import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  /* no .env file — rely on real environment variables */
}

const env = process.env;
const bool = (v, d = false) => (v == null || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v, d) => (v == null || v === '' ? d : Number.parseInt(v, 10));

const isProd = env.NODE_ENV === 'production';

let secret = env.APP_SECRET;
if (!secret) {
  if (isProd) throw new Error('APP_SECRET must be set in production');
  secret = crypto.randomBytes(32).toString('hex');
  console.warn('[config] APP_SECRET not set — using a random one (sessions reset on restart).');
}

export const config = {
  root: ROOT,
  isProd,
  appName: 'Ludo League',
  port: int(env.PORT, 3000),
  host: env.HOST || '0.0.0.0',
  publicUrl: env.PUBLIC_URL || `http://localhost:${int(env.PORT, 3000)}`,
  secret,
  dbPath: path.resolve(ROOT, env.DB_PATH || 'data/ludo-league.db'),
  adminKey: env.ADMIN_KEY || '',
  /** Show verification codes in API responses & UI when no email/SMS provider is set. Never in production. */
  devExposeCodes: !isProd && bool(env.DEV_EXPOSE_CODES, false),
  emailMxCheck: bool(env.EMAIL_MX_CHECK, true),
  smtp: {
    host: env.SMTP_HOST || '',
    port: int(env.SMTP_PORT, 465),
    secure: bool(env.SMTP_SECURE, int(env.SMTP_PORT, 465) === 465),
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || env.SMTP_USER || 'Ludo League <no-reply@ludoleague.local>',
  },
  sms: {
    provider: env.SMS_PROVIDER || (env.AT_API_KEY ? 'africastalking' : ''),
    atUsername: env.AT_USERNAME || 'sandbox',
    atApiKey: env.AT_API_KEY || '',
    atSenderId: env.AT_SENDER_ID || '',
  },
  game: {
    welcomeCoins: int(env.WELCOME_COINS, 0),   // balance comes only from Mobile Money deposits and winnings
    dailyCoins: int(env.DAILY_COINS, 0),
    houseFeePercent: int(env.HOUSE_FEE_PERCENT, 10),
    // Mobile Money provider fee on deposits. It is added on top, so the player's balance gets the full amount they chose.
    depositFeePercent: Math.max(0, Number(env.DEPOSIT_FEE_PERCENT) || 0),
    // Mobile Money fee on withdrawals. It is deducted from what the player receives (their balance drops by the full amount).
    withdrawFeePercent: Math.max(0, Number(env.WITHDRAW_FEE_PERCENT) || 0),
    stakes: [200, 500, 1000, 2000],
    turnMs: 20_000,
  },
  sessionDays: int(env.SESSION_DAYS, 30),
};
