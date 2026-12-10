/**
 * Async database layer.
 *   - DATABASE_URL set (postgres://…)  → PostgreSQL via the `pg` package (Neon, Render, Supabase…)
 *   - otherwise                        → SQLite file via Node's built-in node:sqlite (local dev)
 *
 * API (same on both):
 *   await one(sql, params)   → first row or undefined
 *   await all(sql, params)   → rows
 *   await run(sql, params)   → { changes }
 *   await tx(async (c) => { await c.one(...); ... })   — c has one/all/run
 * SQL uses `?` placeholders and the common subset of both dialects. Timestamps are TEXT
 * 'YYYY-MM-DD HH:MM:SS' (UTC) produced by now() in JS; ms epochs are BIGINT.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export const now = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString().slice(0, 19).replace('T', ' ');

const TABLES = (pg) => {
  const id = pg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
  const big = pg ? 'BIGINT' : 'INTEGER';
  return [
    `CREATE TABLE IF NOT EXISTS users (
      id               ${id},
      username         TEXT NOT NULL,
      full_name        TEXT NOT NULL DEFAULT '',
      email            TEXT NOT NULL,
      phone            TEXT NOT NULL UNIQUE,
      network          TEXT NOT NULL,
      password_hash    TEXT NOT NULL,
      email_verified   INTEGER NOT NULL DEFAULT 0,
      phone_verified   INTEGER NOT NULL DEFAULT 0,
      coins            INTEGER NOT NULL DEFAULT 0,
      savings          INTEGER NOT NULL DEFAULT 0,
      points           INTEGER NOT NULL DEFAULT 0,
      wins             INTEGER NOT NULL DEFAULT 0,
      losses           INTEGER NOT NULL DEFAULT 0,
      games            INTEGER NOT NULL DEFAULT 0,
      last_daily_claim TEXT,
      total_deposited  INTEGER NOT NULL DEFAULT 0,
      total_withdrawn  INTEGER NOT NULL DEFAULT 0,
      avatar           TEXT,
      avatar_v         INTEGER NOT NULL DEFAULT 0,
      created_at       TEXT NOT NULL,
      last_login_at    TEXT
    )`,
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_users_username ON users (lower(username))',
    'CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email ON users (lower(email))',
    `CREATE TABLE IF NOT EXISTS verification_codes (
      id         ${id},
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel    TEXT NOT NULL CHECK (channel IN ('email','phone')),
      purpose    TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
      code_hash  TEXT NOT NULL,
      expires_at ${big} NOT NULL,
      attempts   INTEGER NOT NULL DEFAULT 0,
      consumed   INTEGER NOT NULL DEFAULT 0,
      created_at ${big} NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS idx_codes_user ON verification_codes(user_id, channel, purpose)',
    `CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at ${big} NOT NULL,
      expires_at ${big} NOT NULL,
      ip         TEXT,
      user_agent TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS biometric_tokens (
      token_hash   TEXT PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at   TEXT NOT NULL,
      last_used_at TEXT
    )`,
    'CREATE INDEX IF NOT EXISTS idx_bio_user ON biometric_tokens(user_id)',
    `CREATE TABLE IF NOT EXISTS matches (
      id         ${id},
      mode       TEXT NOT NULL,
      stake      INTEGER NOT NULL,
      players    TEXT NOT NULL,
      winner_id  INTEGER,
      pot        INTEGER NOT NULL DEFAULT 0,
      payout     INTEGER NOT NULL DEFAULT 0,
      status     TEXT NOT NULL DEFAULT 'playing',
      started_at TEXT NOT NULL,
      ended_at   TEXT
    )`,
    `CREATE TABLE IF NOT EXISTS transactions (
      id           ${id},
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type         TEXT NOT NULL,
      amount       INTEGER NOT NULL,
      network      TEXT,
      phone        TEXT,
      status       TEXT NOT NULL DEFAULT 'completed',
      note         TEXT,
      ref          TEXT,
      created_at   TEXT NOT NULL,
      processed_at TEXT
    )`,
    'CREATE INDEX IF NOT EXISTS idx_tx_user ON transactions(user_id)',
    `CREATE TABLE IF NOT EXISTS season_points (
      season  TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      points  INTEGER NOT NULL DEFAULT 0,
      wins    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (season, user_id)
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id         ${id},
      room       TEXT NOT NULL,
      sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text       TEXT NOT NULL,
      created_at ${big} NOT NULL,
      kind       TEXT NOT NULL DEFAULT 'text',
      media      TEXT,
      dur        INTEGER NOT NULL DEFAULT 0,
      reply_to   INTEGER,
      edited_at  ${big},
      deleted    INTEGER NOT NULL DEFAULT 0
    )`,
    'CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room, id)',
    `CREATE TABLE IF NOT EXISTS chat_media (
      id         TEXT PRIMARY KEY,
      room       TEXT NOT NULL,
      owner_id   INTEGER NOT NULL,
      mime       TEXT NOT NULL,
      data       TEXT NOT NULL,
      created_at ${big} NOT NULL,
      size       ${big} NOT NULL DEFAULT 0,
      parts      INTEGER NOT NULL DEFAULT 0,
      done       INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE TABLE IF NOT EXISTS chat_media_parts (
      media_id TEXT NOT NULL,
      idx      INTEGER NOT NULL,
      data     TEXT NOT NULL,
      PRIMARY KEY (media_id, idx)
    )`,
    `CREATE TABLE IF NOT EXISTS chat_reads (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      room    TEXT NOT NULL,
      last_id INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, room)
    )`,
  ];
};

/** Columns added to `messages` after it first shipped (voice/video notes, stickers, replies, edit, delete). */
const MSG_COLS = (pg) => [
  ['kind', "TEXT NOT NULL DEFAULT 'text'"], ['media', 'TEXT'], ['dur', 'INTEGER NOT NULL DEFAULT 0'],
  ['reply_to', 'INTEGER'], ['edited_at', pg ? 'BIGINT' : 'INTEGER'], ['deleted', 'INTEGER NOT NULL DEFAULT 0'],
];

/** Columns added to `chat_media` for large (chunked) uploads. */
const MEDIA_COLS = (pg) => [['size', `${pg ? 'BIGINT' : 'INTEGER'} NOT NULL DEFAULT 0`], ['parts', 'INTEGER NOT NULL DEFAULT 0'], ['done', 'INTEGER NOT NULL DEFAULT 1']];

/** Run after the tables exist: one readable, name-sorted account sheet (open this in Neon / any SQL client). */
const POST = [
  `UPDATE users SET total_deposited = COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.user_id = users.id AND t.type = 'deposit' AND t.status = 'completed'), 0)
     WHERE total_deposited = 0`,
  `UPDATE users SET total_withdrawn = COALESCE((SELECT SUM(amount) FROM transactions t WHERE t.user_id = users.id AND t.type = 'withdraw' AND t.status = 'completed'), 0)
     WHERE total_withdrawn = 0`,
  'DROP VIEW IF EXISTS user_accounts',
  `CREATE VIEW user_accounts AS
     SELECT full_name AS name, username, phone, email, network,
            total_deposited, total_withdrawn, coins AS balance, savings,
            password_hash, created_at, last_login_at
       FROM users ORDER BY lower(full_name) ASC, id ASC`,
];

let driver;

async function makePg(url) {
  let pg;
  try {
    pg = (await import('pg')).default;
  } catch {
    throw new Error('DATABASE_URL is set but the "pg" package is missing — run `npm install`.');
  }
  pg.types.setTypeParser(20, (v) => Number(v));   // int8 (COUNT, BIGINT)
  pg.types.setTypeParser(1700, (v) => Number(v)); // numeric (SUM)
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  const pool = new pg.Pool({
    connectionString: url,
    ssl: local || /sslmode=disable/.test(url) ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30_000,
  });
  pool.on('error', (e) => console.error('[db] idle client error:', e.message));
  const toPg = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  const api = (c) => ({
    one: async (sql, p = []) => (await c.query(toPg(sql), p)).rows[0],
    all: async (sql, p = []) => (await c.query(toPg(sql), p)).rows,
    run: async (sql, p = []) => ({ changes: (await c.query(toPg(sql), p)).rowCount }),
  });
  for (const s of TABLES(true)) await pool.query(s);
  // Migrations for databases created by older versions.
  await pool.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS full_name TEXT NOT NULL DEFAULT ''");
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS total_deposited INTEGER NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS total_withdrawn INTEGER NOT NULL DEFAULT 0');
  await pool.query('ALTER TABLE transactions ADD COLUMN IF NOT EXISTS ref TEXT');
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar TEXT');
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_v INTEGER NOT NULL DEFAULT 0');
  for (const [col, def] of MSG_COLS(true)) await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS ${col} ${def}`);
  for (const [col, def] of MEDIA_COLS(true)) await pool.query(`ALTER TABLE chat_media ADD COLUMN IF NOT EXISTS ${col} ${def}`);
  for (const s of POST) await pool.query(s);
  return {
    kind: 'postgres',
    ...api(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(api(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function makeSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  // Older local DBs: add the full_name column before indexes are (re)created.
  const hasUsers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (hasUsers) {
    const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    if (!cols.includes('full_name')) db.exec("ALTER TABLE users ADD COLUMN full_name TEXT NOT NULL DEFAULT ''");
    if (!cols.includes('total_deposited')) db.exec('ALTER TABLE users ADD COLUMN total_deposited INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('total_withdrawn')) db.exec('ALTER TABLE users ADD COLUMN total_withdrawn INTEGER NOT NULL DEFAULT 0');
    if (!cols.includes('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');
    if (!cols.includes('avatar_v')) db.exec('ALTER TABLE users ADD COLUMN avatar_v INTEGER NOT NULL DEFAULT 0');
  }
  for (const s of TABLES(false)) db.exec(s);
  const msgCols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  for (const [col, def] of MSG_COLS(false)) if (!msgCols.includes(col)) db.exec(`ALTER TABLE messages ADD COLUMN ${col} ${def}`);
  const mediaCols = db.prepare('PRAGMA table_info(chat_media)').all().map((c) => c.name);
  for (const [col, def] of MEDIA_COLS(false)) if (!mediaCols.includes(col)) db.exec(`ALTER TABLE chat_media ADD COLUMN ${col} ${def}`);
  const txCols = db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name);
  if (!txCols.includes('ref')) db.exec('ALTER TABLE transactions ADD COLUMN ref TEXT');
  for (const s of POST) db.exec(s);
  const cache = new Map();
  const st = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  const norm = (p) => p.map((v) => (typeof v === 'boolean' ? Number(v) : v === undefined ? null : v));
  const api = {
    one: async (sql, p = []) => st(sql).get(...norm(p)),
    all: async (sql, p = []) => st(sql).all(...norm(p)),
    run: async (sql, p = []) => ({ changes: Number(st(sql).run(...norm(p)).changes) }),
  };
  // One connection: serialise transactions so async callers can't interleave inside one.
  let lock = Promise.resolve();
  const guarded = (f) => async (...a) => { await lock; return f(...a); };
  return {
    kind: 'sqlite',
    one: guarded(api.one),
    all: guarded(api.all),
    run: guarded(api.run),
    tx(fn) {
      const job = lock.then(async () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const out = await fn(api);
          db.exec('COMMIT');
          return out;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      });
      lock = job.catch(() => {});
      return job;
    },
    close: async () => db.close(),
  };
}

export async function initDb() {
  if (driver) return driver;
  const url = process.env.DATABASE_URL || '';
  driver = /^postgres(ql)?:\/\//.test(url) ? await makePg(url) : await makeSqlite(config.dbPath);
  console.log(`[db] using ${driver.kind}${driver.kind === 'sqlite' ? ` (${config.dbPath})` : ''}`);
  setInterval(() => {
    const t = Date.now();
    run('DELETE FROM sessions WHERE expires_at < ?', [t]).catch(() => {});
    run('DELETE FROM verification_codes WHERE expires_at < ?', [t - 86_400_000]).catch(() => {});
  }, 3_600_000).unref();
  return driver;
}

const need = () => { if (!driver) throw new Error('Database not initialised — call initDb() first'); return driver; };
export const one = (sql, p) => need().one(sql, p);
export const all = (sql, p) => need().all(sql, p);
export const run = (sql, p) => need().run(sql, p);
export const tx = (fn) => need().tx(fn);
export const dbKind = () => need().kind;
export const closeDb = () => driver?.close();

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    fullName: u.full_name || u.username,
    email: u.email,
    phone: u.phone,
    network: u.network,
    coins: u.coins,
    savings: u.savings,
    points: u.points,
    wins: u.wins,
    losses: u.losses,
    games: u.games,
    emailVerified: !!u.email_verified,
    phoneVerified: !!u.phone_verified,
    lastDailyClaim: u.last_daily_claim,
    avatarV: u.avatar_v || 0,
    createdAt: u.created_at,
  };
}

export const getUser = (id, c) => (c || need()).one('SELECT * FROM users WHERE id = ?', [id]);
