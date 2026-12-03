#!/usr/bin/env node
/**
 * Creates a SANDBOX API user + API key for one MoMo product and prints the env vars to set on Render.
 *   node scripts/momo-sandbox-setup.mjs <SUBSCRIPTION_PRIMARY_KEY> [collection|disbursement]
 * Production keys are issued by MTN after onboarding — this script is for testing only.
 */
import crypto from 'node:crypto';

const [sub, product = 'collection'] = process.argv.slice(2);
if (!sub) { console.error('Usage: node scripts/momo-sandbox-setup.mjs <primary-key> [collection|disbursement]'); process.exit(1); }
const base = 'https://sandbox.momodeveloper.mtn.com';
const user = crypto.randomUUID();

const r1 = await fetch(`${base}/v1_0/apiuser`, {
  method: 'POST',
  headers: { 'X-Reference-Id': user, 'Ocp-Apim-Subscription-Key': sub, 'Content-Type': 'application/json' },
  body: JSON.stringify({ providerCallbackHost: 'example.com' }),
});
if (r1.status !== 201) { console.error('Creating the API user failed:', r1.status, await r1.text()); process.exit(1); }
const r2 = await fetch(`${base}/v1_0/apiuser/${user}/apikey`, { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': sub } });
if (!r2.ok) { console.error('Creating the API key failed:', r2.status, await r2.text()); process.exit(1); }
const { apiKey } = await r2.json();
const P = product.toUpperCase();
console.log(`\nSet these on Render (Environment):\n\nMOMO_ENV=sandbox\nMOMO_${P}_SUB_KEY=${sub}\nMOMO_${P}_USER=${user}\nMOMO_${P}_KEY=${apiKey}\n`);
