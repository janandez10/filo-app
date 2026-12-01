import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import os from 'node:os';
import { config } from './config.js';

class SmtpConnection {
  constructor(timeoutMs = 20_000) {
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.lines = [];
    this.waiters = [];
  }

  attach(socket) {
    if (this.socket) this.socket.removeAllListeners('data');
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.setTimeout(this.timeoutMs, () => socket.destroy(new Error('SMTP timeout')));
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', (err) => this.fail(err));
    socket.on('close', () => this.fail(new Error('SMTP connection closed')));
  }

  onData(chunk) {
    this.buffer += chunk;
    let i;
    while ((i = this.buffer.indexOf('\r\n')) >= 0) {
      const line = this.buffer.slice(0, i);
      this.buffer = this.buffer.slice(i + 2);
      this.lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        const reply = { code: Number(line.slice(0, 3)), lines: this.lines };
        this.lines = [];
        const w = this.waiters.shift();
        if (w) w.resolve(reply);
      }
    }
  }

  fail(err) {
    while (this.waiters.length) this.waiters.shift().reject(err);
  }

  read() {
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  async cmd(line, expect) {
    const p = this.read();
    this.socket.write(`${line}\r\n`);
    const reply = await p;
    const ok = Array.isArray(expect) ? expect.includes(reply.code) : reply.code === expect;
    if (!ok) {
      const shown = line.startsWith('AUTH') || /^[A-Za-z0-9+/=]+$/.test(line) ? '[credentials]' : line;
      throw new Error(`SMTP "${shown}" failed: ${reply.lines.join(' | ')}`);
    }
    return reply;
  }
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const wrap76 = (s) => s.replace(/.{1,76}/g, '$&\r\n');
const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);
const addressOf = (s) => (s.match(/<([^>]+)>/) || [null, s])[1].trim();

function buildMessage({ from, to, subject, text, html }) {
  const boundary = `ll_${crypto.randomBytes(12).toString('hex')}`;
  const domain = addressOf(from).split('@')[1] || 'localhost';
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(b64(text)),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(b64(html || text)),
    `--${boundary}--`,
    '',
  ];
  return `${headers.join('\r\n')}\r\n\r\n${body.join('\r\n')}`;
}

function connect({ host, port, secure }) {
  return new Promise((resolve, reject) => {
    const sock = secure
      ? tls.connect({ host, port, servername: host }, () => resolve(sock))
      : net.connect({ host, port }, () => resolve(sock));
    sock.once('error', reject);
  });
}

export async function smtpSend(opts, message) {
  const conn = new SmtpConnection();
  const socket = await connect(opts);
  conn.attach(socket);
  const hello = os.hostname() || 'localhost';
  try {
    const greet = await conn.read();
    if (greet.code !== 220) throw new Error(`SMTP greeting: ${greet.lines.join(' ')}`);
    let ehlo = await conn.cmd(`EHLO ${hello}`, 250);

    if (!opts.secure && ehlo.lines.some((l) => /STARTTLS/i.test(l))) {
      await conn.cmd('STARTTLS', 220);
      const secured = await new Promise((resolve, reject) => {
        const s = tls.connect({ socket, servername: opts.host }, () => resolve(s));
        s.once('error', reject);
      });
      conn.attach(secured);
      ehlo = await conn.cmd(`EHLO ${hello}`, 250);
    }

    if (opts.user) {
      await conn.cmd('AUTH LOGIN', 334);
      await conn.cmd(b64(opts.user), 334);
      await conn.cmd(b64(opts.pass), 235);
    }
    await conn.cmd(`MAIL FROM:<${addressOf(message.from)}>`, 250);
    await conn.cmd(`RCPT TO:<${addressOf(message.to)}>`, [250, 251]);
    await conn.cmd('DATA', 354);
    await conn.cmd(`${buildMessage(message)}\r\n.`, 250);
    await conn.cmd('QUIT', 221).catch(() => {});
  } finally {
    conn.socket.destroy();
  }
}

export function emailConfigured() {
  return !!process.env.BREVO_API_KEY || !!config.smtp.host;
}

/** MAIL_FROM may be "you@gmail.com" or "Ludo League <you@gmail.com>". */
function brevoSender() {
  const from = (process.env.MAIL_FROM || config.smtp.user || '').trim();
  const m = /^"?([^"<]*?)"?\s*<([^>]+)>$/.exec(from);
  const email = (m ? m[2] : from).trim();
  if (!email.includes('@')) throw new Error('MAIL_FROM must be your verified Brevo sender email');
  return { name: (m && m[1].trim()) || process.env.MAIL_FROM_NAME || 'Ludo League', email };
}

async function brevoSend({ to, subject, text, html }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      sender: brevoSender(),
      to: [{ email: to }],
      subject,
      textContent: text,
      htmlContent: html || text,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Brevo ${res.status}: ${await res.text()}`);
  }
}

export async function sendMail({ to, subject, text, html }) {
  if (process.env.BREVO_API_KEY) {
    try {
      await brevoSend({ to, subject, text, html });
    } catch (err) {
      console.error('[mail] brevo failed:', err.message);
      throw err;
    }
    return { delivered: true };
  }
  if (!config.smtp.host) {
    console.log(`[mail:dev] to=${to} subject="${subject}"\n${text}\n`);
    return { delivered: false };
  }
  await smtpSend(config.smtp, { from: config.smtp.from, to, subject, text, html });
  return { delivered: true };
}

export function codeEmail({ username, code, purpose }) {
  const title = purpose === 'reset' ? 'Reset your Ludo League password' : 'Verify your Ludo League email';
  const lead = purpose === 'reset'
    ? 'Use this code to reset your password:'
    : 'Welcome to Ludo League! Use this code to verify your email:';
  const text = `Hi ${username},\n\n${lead}\n\n${code}\n\nThe code expires in 10 minutes. If you didn't request this, ignore this email.\n\n— Ludo League`;
  const html = `<!doctype html><html><body style="margin:0;background:#111;font-family:Arial,sans-serif;color:#eee">
  <div style="max-width:480px;margin:0 auto;padding:32px 24px">
    <div style="font-size:26px;font-weight:800;letter-spacing:1px;color:#fff">LUDO <span style="color:#e3262f">LEAGUE</span></div>
    <div style="margin-top:24px;background:#1c1c1c;border:1px solid #2c2c2c;border-radius:10px;padding:24px">
      <p style="margin:0 0 8px">Hi ${username.replace(/[<>&]/g, '')},</p>
      <p style="margin:0 0 20px;color:#bbb">${lead}</p>
      <div style="font-size:34px;font-weight:800;letter-spacing:10px;color:#f5b82e;text-align:center;padding:12px;background:#111;border-radius:8px">${code}</div>
      <p style="margin:20px 0 0;color:#888;font-size:13px">The code expires in 10 minutes. If you didn't request this, you can ignore this email.</p>
    </div>
  </div></body></html>`;
  return { subject: title, text, html };
}
