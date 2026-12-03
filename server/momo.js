/**
 * MTN Mobile Money (MoMo) Open API — Collection (deposits) and Disbursement (withdrawals).
 *   Deposit  = "requestToPay": the player's phone shows an MTN prompt to enter their PIN.
 *   Withdraw = "transfer": money is sent from our account to the player's MoMo number.
 * We never see the PIN. Status is always confirmed by asking MTN (GET), never trusted from the client.
 *
 * Env (per product; get them from the MTN MoMo developer portal):
 *   MOMO_ENV=sandbox | mtnuganda        (default sandbox)
 *   MOMO_BASE_URL                       (default: sandbox https://sandbox.momodeveloper.mtn.com, else https://proxy.momoapi.mtn.com)
 *   MOMO_CURRENCY                       (default EUR in sandbox, UGX in production)
 *   MOMO_COLLECTION_SUB_KEY / MOMO_COLLECTION_USER / MOMO_COLLECTION_KEY
 *   MOMO_DISBURSEMENT_SUB_KEY / MOMO_DISBURSEMENT_USER / MOMO_DISBURSEMENT_KEY
 *     SUB_KEY = Ocp-Apim-Subscription-Key, USER = API user (UUID), KEY = API key.
 */
import crypto from 'node:crypto';

const env = () => process.env;
const targetEnv = () => env().MOMO_ENV || 'sandbox';
const baseUrl = () => (env().MOMO_BASE_URL || (targetEnv() === 'sandbox' ? 'https://sandbox.momodeveloper.mtn.com' : 'https://proxy.momoapi.mtn.com')).replace(/\/$/, '');
const currency = () => env().MOMO_CURRENCY || (targetEnv() === 'sandbox' ? 'EUR' : 'UGX');

const PRODUCTS = {
  collection: { path: 'collection', sub: 'MOMO_COLLECTION_SUB_KEY', user: 'MOMO_COLLECTION_USER', key: 'MOMO_COLLECTION_KEY' },
  disbursement: { path: 'disbursement', sub: 'MOMO_DISBURSEMENT_SUB_KEY', user: 'MOMO_DISBURSEMENT_USER', key: 'MOMO_DISBURSEMENT_KEY' },
};
const creds = (p) => ({ sub: env()[PRODUCTS[p].sub], user: env()[PRODUCTS[p].user], key: env()[PRODUCTS[p].key] });
export const collectionReady = () => { const c = creds('collection'); return !!(c.sub && c.user && c.key); };
export const disbursementReady = () => { const c = creds('disbursement'); return !!(c.sub && c.user && c.key); };

const tokens = new Map(); // product -> { token, exp }

async function token(product) {
  const hit = tokens.get(product);
  if (hit && hit.exp > Date.now() + 30_000) return hit.token;
  const c = creds(product);
  const res = await fetch(`${baseUrl()}/${PRODUCTS[product].path}/token/`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${c.user}:${c.key}`).toString('base64')}`, 'Ocp-Apim-Subscription-Key': c.sub },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`MoMo token ${res.status}`);
  const j = await res.json();
  tokens.set(product, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}

async function call(product, method, path, { ref, body } = {}) {
  const c = creds(product);
  const headers = {
    Authorization: `Bearer ${await token(product)}`,
    'X-Target-Environment': targetEnv(),
    'Ocp-Apim-Subscription-Key': c.sub,
  };
  if (ref) headers['X-Reference-Id'] = ref;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl()}/${PRODUCTS[product].path}${path}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401) tokens.delete(product);
  if (!res.ok) throw new Error(`MoMo ${method} ${path} → ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 202 || res.status === 204 ? {} : res.json().catch(() => ({}));
}

const msisdn = (e164) => e164.replace(/^\+/, '');
export const newRef = () => crypto.randomUUID();

/** Ask the player's phone to approve a payment (they type their PIN on the phone). */
export function requestToPay({ ref, amount, phone, externalId, message }) {
  return call('collection', 'POST', '/v1_0/requesttopay', {
    ref,
    body: {
      amount: String(amount), currency: currency(), externalId: String(externalId),
      payer: { partyIdType: 'MSISDN', partyId: msisdn(phone) },
      payerMessage: message, payeeNote: message,
    },
  });
}

/** → { status: 'PENDING' | 'SUCCESSFUL' | 'FAILED', reason? } */
export async function paymentStatus(ref) {
  const j = await call('collection', 'GET', `/v1_0/requesttopay/${ref}`);
  return { status: j.status || 'PENDING', reason: j.reason?.code || j.reason };
}

export function transfer({ ref, amount, phone, externalId, message }) {
  return call('disbursement', 'POST', '/v1_0/transfer', {
    ref,
    body: {
      amount: String(amount), currency: currency(), externalId: String(externalId),
      payee: { partyIdType: 'MSISDN', partyId: msisdn(phone) },
      payerMessage: message, payeeNote: message,
    },
  });
}

export async function transferStatus(ref) {
  const j = await call('disbursement', 'GET', `/v1_0/transfer/${ref}`);
  return { status: j.status || 'PENDING', reason: j.reason?.code || j.reason };
}
