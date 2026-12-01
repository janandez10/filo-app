/**
 * SMS verification codes via Yoola SMS (https://yoolasms.com) — Uganda (MTN, Airtel) and East Africa.
 * Env: YOOLA_API_KEY (required), YOOLA_SENDER (optional sender ID, defaults to YoolaSMS).
 * Without a key, codes are printed in the server log instead.
 */
const ENDPOINT = process.env.YOOLA_URL || 'https://yoolasms.com/api/v1/send.php';

export function smsConfigured() {
  return !!process.env.YOOLA_API_KEY;
}

export async function sendSms(to, message) {
  if (!smsConfigured()) {
    console.log(`[sms:dev] to=${to}: ${message}`);
    return { delivered: false };
  }
  const digits = String(to).replace(/\D/g, '');
  const body = {
    api_key: process.env.YOOLA_API_KEY,
    phone: `+${digits}`,                       // international format, e.g. +256745805716
    message,
    sender: process.env.YOOLA_SENDER || 'YoolaSMS',
  };
  let res;
  let raw = '';
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    raw = await res.text();
  } catch (e) {
    console.error('[sms] yoola unreachable:', e.message);
    throw new Error('SMS service unreachable');
  }
  let data = {};
  try { data = JSON.parse(raw); } catch { /* non-JSON reply */ }
  const status = String(data.status ?? '').toLowerCase();
  const ok = res.ok && !['error', 'failed', 'fail', 'false'].includes(status) && !data.error;
  if (!ok) {
    console.error('[sms] yoola failed:', res.status, raw.slice(0, 300));
    throw new Error(`SMS failed: ${data.message || data.error || res.status}`);
  }
  console.log(`[sms] sent to +${digits.slice(0, 6)}… balance=${data.balance ?? '?'}`);
  return { delivered: true };
}
