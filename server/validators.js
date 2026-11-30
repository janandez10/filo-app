import dns from 'node:dns/promises';

export const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{2,19}$/;

export function validateUsername(u) {
  if (typeof u !== 'string' || !USERNAME_RE.test(u.trim())) {
    return 'Username must be 3–20 characters, start with a letter, and use only letters, numbers or _';
  }
  return null;
}

/** Strong password: ≥ 8 chars with upper, lower, digit and symbol, and not containing the username. */
export function passwordProblems(pw, username = '') {
  const problems = [];
  if (typeof pw !== 'string') return ['Password is required'];
  if (pw.length < 8) problems.push('at least 8 characters');
  if (pw.length > 128) problems.push('at most 128 characters');
  if (!/[a-z]/.test(pw)) problems.push('a lowercase letter');
  if (!/[A-Z]/.test(pw)) problems.push('an uppercase letter');
  if (!/[0-9]/.test(pw)) problems.push('a number');
  if (!/[^A-Za-z0-9]/.test(pw)) problems.push('a symbol (e.g. ! @ # $)');
  if (username && pw.toLowerCase().includes(username.toLowerCase())) problems.push('not contain your username');
  return problems;
}

export function validatePassword(pw, username) {
  const p = passwordProblems(pw, username);
  return p.length ? `Password needs ${p.join(', ')}` : null;
}

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function normalizeEmail(e) {
  return typeof e === 'string' ? e.trim().toLowerCase() : '';
}

/**
 * Syntax check + (optional) DNS check that the domain can receive mail.
 * Real ownership is then proven by the emailed code.
 */
export async function validateEmail(email, { mxCheck = true } = {}) {
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return 'Enter a valid email address';
  if (!mxCheck) return null;
  const domain = email.split('@')[1];
  try {
    const mx = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 3000)),
    ]);
    if (!mx || mx.length === 0) return 'That email domain cannot receive mail';
  } catch (e) {
    if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') {
      // No MX — fall back to an A record, as SMTP allows.
      try { await dns.resolve4(domain); return null; } catch { return 'That email domain does not exist'; }
    }
    // DNS unavailable / timeout: don't block sign-up; the code still proves ownership.
  }
  return null;
}

/**
 * Uganda mobile numbers on MTN or Airtel only.
 *   MTN Uganda:    076, 077, 078, 079
 *   Airtel Uganda: 070, 074, 075
 * Accepts 07XXXXXXXX, 7XXXXXXXX, 2567XXXXXXXX, +256 7XX XXX XXX.
 */
export const NETWORK_PREFIXES = {
  MTN: ['76', '77', '78', '79'],
  Airtel: ['70', '74', '75'],
};

export function parseUgPhone(input) {
  if (typeof input !== 'string') return { error: 'Phone number is required' };
  let d = input.replace(/[\s\-()]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('256')) d = d.slice(3);
  else if (d.startsWith('0')) d = d.slice(1);
  if (!/^7\d{8}$/.test(d)) return { error: 'Enter a valid Ugandan mobile number, e.g. 0772 123456' };
  const prefix = d.slice(0, 2);
  const network = Object.keys(NETWORK_PREFIXES).find((n) => NETWORK_PREFIXES[n].includes(prefix));
  if (!network) return { error: 'Only MTN (076/077/078/079) and Airtel (070/074/075) numbers are supported' };
  return { e164: `+256${d}`, network, local: `0${d}` };
}
