export function smsConfigured() {
  return !!process.env.YOOLA_API_KEY;
}

export async function sendSms(to, message) {
  if (!smsConfigured()) {
    console.log(`[sms:dev] to=${to}: ${message}`);
    return { delivered: false };
  }
  const body = {
    api_key: process.env.YOOLA_API_KEY,
    phone: String(to).replace(/[^\d]/g, ''),
    message,
  };
  if (process.env.YOOLA_SENDER) body.sender = process.env.YOOLA_SENDER;
  const res = await fetch('https://yoolasms.com/api/v1/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.status !== 'success') {
    console.error('[sms] yoola failed:', res.status, JSON.stringify(data));
    throw new Error(`SMS failed: ${data.message || data.status || res.status}`);
  }
  return { delivered: true };
      }
