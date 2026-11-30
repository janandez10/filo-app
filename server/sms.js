/**
 * SMS delivery for phone verification.
 * Provider: Africa's Talking (supports MTN Uganda and Airtel Uganda).
 * Without credentials, messages are printed to the server console (development).
 */
import { config } from './config.js';

export function smsConfigured() {
  return config.sms.provider === 'africastalking' && !!config.sms.atApiKey;
}

export async function sendSms(to, message) {
  if (!smsConfigured()) {
    console.log(`[sms:dev] to=${to}: ${message}`);
    return { delivered: false };
  }
  const { atUsername, atApiKey, atSenderId } = config.sms;
  const base = atUsername === 'sandbox'
    ? 'https://api.sandbox.africastalking.com'
    : 'https://api.africastalking.com';
  const form = new URLSearchParams({ username: atUsername, to, message });
  if (atSenderId) form.set('from', atSenderId);
  const res = await fetch(`${base}/version1/messaging`, {
    method: 'POST',
    headers: { apiKey: atApiKey, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  const recipient = data?.SMSMessageData?.Recipients?.[0];
  if (!res.ok || !recipient || !/success/i.test(recipient.status)) {
    throw new Error(`SMS failed: ${recipient?.status || data?.SMSMessageData?.Message || res.status}`);
  }
  return { delivered: true };
}
