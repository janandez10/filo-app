import http from 'node:http';
import { config } from './config.js';
import { initDb, dbKind } from './db.js';
import { router, startMomoSweeper } from './routes.js';
import { HttpError, sendJson, readJson, serveStatic, SECURITY_HEADERS } from './http.js';
import { parseCookies, sessionUserId, SESSION_COOKIE, clientIp } from './security.js';
import { acceptUpgrade } from './ws.js';
import { lobby } from './game-server.js';
import { emailConfigured } from './mailer.js';
import { smsConfigured } from './sms.js';

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://localhost');
  const { pathname } = url;
  if (pathname === '/healthz') return sendJson(res, 200, { ok: true, online: lobby.onlineCount() });

  if (!pathname.startsWith('/api/')) {
    if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, pathname)) return;
    if (req.method === 'GET' && !pathname.includes('.')) return serveStatic(req, res, '/index.html');
    res.writeHead(404).end('Not found');
    return;
  }

  const match = router.match(req.method, pathname);
  if (!match) return sendJson(res, 404, { error: 'Not found' });

  // CSRF defence for state-changing requests: require same-origin JSON.
  if (req.method !== 'GET') {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return sendJson(res, 403, { error: 'Bad origin' });
    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return sendJson(res, 415, { error: 'Content-Type must be application/json' });
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  const setCookies = [];
  const ctx = {
    req, res, params: match.params, query: url.searchParams, cookies, ip: clientIp(req),
    userId: null,
    setCookie: (c) => setCookies.push(c),
    body: {},
  };
  try {
    ctx.userId = await sessionUserId(cookies[SESSION_COOKIE]);
    if (req.method !== 'GET') ctx.body = await readJson(req, pathname === '/api/profile/avatar' ? 400_000 : (ctx.userId && /^\/api\/chats\/[^/]+\/messages$/.test(pathname)) ? 9_500_000 : (ctx.userId && /^\/api\/chats\/[^/]+\/upload\/[^/]+\/chunk\/\d+$/.test(pathname)) ? 2_000_000 : undefined);
    const data = await match.handler(ctx);
    const headers = setCookies.length ? { 'Set-Cookie': setCookies } : {};
    if (ctx.raw) {
      res.writeHead(ctx.raw.status, { ...ctx.raw.headers, ...headers });
      if (ctx.raw.chunks) {                       // big files: stream part by part instead of holding them in memory
        try {
          for await (const buf of ctx.raw.chunks) {
            if (res.destroyed) break;
            if (!res.write(buf)) await new Promise((r) => { res.once('drain', r); res.once('close', r); });
          }
        } catch (err) { console.error('[http] stream', err.message); }
        return res.end();
      }
      return res.end(ctx.raw.body);
    }
    sendJson(res, 200, data ?? { ok: true }, headers);
  } catch (e) {
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message, ...e.extra });
    console.error('[http]', req.method, pathname, e);
    sendJson(res, 500, { error: 'Something went wrong. Please try again.' });
  }
});

server.on('upgrade', async (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  const origin = req.headers.origin;
  if (url.pathname !== '/ws' || (origin && new URL(origin).host !== req.headers.host)) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  let userId = null;
  try { userId = await sessionUserId(parseCookies(req.headers.cookie)[SESSION_COOKIE]); } catch (e) { console.error('[ws] auth', e.message); }
  if (!userId) {
    socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return;
  }
  const conn = acceptUpgrade(req, socket);
  if (conn) lobby.connect(conn, userId);
});

await initDb();
startMomoSweeper();
server.listen(config.port, config.host, () => {
  console.log(`\n  🎲 ${config.appName} running at ${config.publicUrl}`);
  console.log(`     Database: ${dbKind() === 'postgres' ? 'PostgreSQL (DATABASE_URL)' : config.dbPath}`);
  console.log(`     Email: ${process.env.BREVO_API_KEY ? 'Brevo API' : emailConfigured() ? 'SMTP ' + config.smtp.host : 'not configured (codes printed here)'}`);
  console.log(`     SMS:   ${smsConfigured() ? 'Yoola SMS' : 'not configured (codes printed here)'}`);
  console.log(`     Admin: ${config.adminKey ? config.publicUrl + '/admin' : 'disabled (set ADMIN_KEY)'}\n`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(); process.exit(0); });
}
