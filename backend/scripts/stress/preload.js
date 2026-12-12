// Preload for the stress-test server: `node -r ./scripts/stress/preload.js server.js`.
//
// Isolates the real server from everything outside this machine:
//  1. Points it at the local stress database and blanks every provider key
//     BEFORE dotenv runs (dotenv never overrides a variable that is already
//     set), so SMS, payments, push, email, uploads and delivery fall into
//     their built-in dev modes instead of reading backend/.env's real keys.
//  2. Refuses any network connection to a host other than this machine, so a
//     code path that ignores (1) fails here instead of reaching a real service.
//  3. Answers outbound fetch() calls (push, SMS, social, delivery) with a stub
//     success and counts them per host, so the test shows what each flow
//     would have sent.
'use strict';

const STRESS_DB = process.env.STRESS_DATABASE_URL ?? 'postgres://postgres@localhost:5544/foods_stress';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(STRESS_DB)) throw new Error('stress preload: database must be local');

Object.assign(process.env, {
  DATABASE_URL: STRESS_DB,
  NODE_ENV: 'development',
  JWT_SECRET: 'stress-test-secret-not-for-production',
  PORT: process.env.STRESS_PORT ?? '5055',
  MEAL_PLANS_AVAILABLE: 'true',
  // backend/.env points this at production; the scheduler's keep-alive pings it.
  APP_BASE_URL: `http://localhost:${process.env.STRESS_PORT ?? '5055'}`,
});
for (const key of [
  'TERMII_API_KEY', 'WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_OTP_ENABLED',
  'FLUTTERWAVE_SECRET_KEY', 'FLUTTERWAVE_WEBHOOK_HASH', 'BACHS_SECRET_KEY', 'BACHS_WEBHOOK_SECRET',
  'BACHS_API_BASE', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'PAYMENT_RAIL',
  'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'CLOUDINARY_URL',
  'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'ADMIN_ALERT_EMAIL', 'RESEND_API_KEY', 'EMAIL_FROM', 'SENTRY_DSN',
  'FEZ_API_KEY', 'FEZ_BASE_URL', 'RELAY_API_KEY', 'LOGISTICS_PROVIDER',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TWITTER_CLIENT_ID', 'TWITTER_CLIENT_SECRET',
  'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET',
  'FACEBOOK_APP_SECRET', 'APP_REVIEW_PHONE', 'APP_REVIEW_OTP', 'REDIS_URL', 'EXPO_ACCESS_TOKEN',
]) process.env[key] = '';

// server.js refuses to start without these. Give it placeholders, then (below)
// unconfigure the payment connectors so charges take the orchestrator's dev
// path, which needs no gateway. Uploads are not part of the journeys.
Object.assign(process.env, {
  CLOUDINARY_CLOUD_NAME: 'stress', CLOUDINARY_API_KEY: 'stress', CLOUDINARY_API_SECRET: 'stress',
  FLUTTERWAVE_SECRET_KEY: 'stress-placeholder', FLUTTERWAVE_WEBHOOK_HASH: 'stress-placeholder',
  WORKER_SECRET: 'stress-worker-secret-0123456789abcdef', // never the real one
});
const { orchestrator } = require('../../payments/orchestrator');
for (const c of orchestrator._connectors) c._secret = '';

// A fake gateway in place of Flutterwave. Dev-mode payments never confirm an
// order (correctly), so the test needs a "real" gateway: each charge is
// remembered with its amount, currency and payer, and verifying it reports
// exactly that, so the server's own amount/currency/payer checks still run.
// A reference that was never charged verifies as unpaid. Payouts and refunds
// are accepted. Nothing is sent anywhere.
const fw = orchestrator._connectors.find(c => c.id === 'flutterwave');
const charges = new Map();
let seq = 0;
Object.defineProperty(fw, 'configured', { get: () => true });
fw.createCharge = async (intent) => {
  charges.set(intent.reference, { amount: Number(intent.amount), currency: intent.currency, meta: intent.meta ?? {}, id: String(++seq) });
  return { reference: intent.reference, redirectLink: `http://localhost/fake-checkout/${intent.reference}` };
};
fw.verifyCharge = async ({ reference, providerTxId } = {}) => {
  const c = charges.get(reference) ?? [...charges.entries()].find(([, v]) => v.id === providerTxId)?.[1];
  if (!c) return { successful: false, reference, meta: {} };
  return { successful: true, reference, providerTxId: c.id, amount: c.amount, currency: c.currency, method: 'card', meta: c.meta };
};
fw.payout = async () => ({ accepted: true, providerTransferId: `t${++seq}` });
fw.refund = async () => ({ accepted: true, providerTransferId: `r${++seq}` });
fw.verifyTransfer = async () => ({ status: 'completed' });

// The live rails charge only 13 currencies (42 of the app's 138 countries); the
// first run measured that. STRESS_ALL_CURRENCIES=1 lets the fake rail take
// every currency so the journeys AFTER payment can be tested in every country.
if (process.env.STRESS_ALL_CURRENCIES === '1') {
  Object.defineProperty(fw, 'currencies', { get: () => [] });
  Object.defineProperty(fw, 'countries', { get: () => [] });
}
if (orchestrator._connectors.some(c => c !== fw && c.configured)) throw new Error('stress preload: a real payment connector is still configured');

// ── 2. No connection leaves this machine ──────────────────────────────────────
const net = require('net');
const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '', undefined]);
const origConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const opts = typeof args[0] === 'object' && args[0] !== null ? args[0] : { port: args[0], host: args[1] };
  if (!opts.path && !LOCAL.has(opts.host)) {
    const err = new Error(`stress preload: blocked connection to ${opts.host}:${opts.port}`);
    process.nextTick(() => this.destroy(err));
    return this;
  }
  return origConnect.apply(this, args);
};

// ── 3. Outbound fetch() answered locally and counted ─────────────────────────
const outbound = {};
const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  if (LOCAL.has(url.hostname)) return origFetch(input, init);
  outbound[url.hostname] = (outbound[url.hostname] ?? 0) + 1;
  // Expo push expects { data: [...] }; everything else just needs a 2xx JSON body.
  const body = url.hostname.includes('expo') ? { data: [{ status: 'ok', id: 'stress' }] } : { ok: true, data: [] };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
};

// STRESS_PROFILE=<file>: CPU-profile the server for STRESS_PROFILE_MS (default
// 40 s) starting STRESS_PROFILE_DELAY_MS after boot, then write a .cpuprofile.
if (process.env.STRESS_PROFILE) {
  const inspector = require('inspector');
  const session = new inspector.Session(); session.connect();
  setTimeout(() => {
    session.post('Profiler.enable', () => session.post('Profiler.start', () => {
      setTimeout(() => session.post('Profiler.stop', (err, { profile } = {}) => {
        if (!err) require('fs').writeFileSync(process.env.STRESS_PROFILE, JSON.stringify(profile));
      }), Number(process.env.STRESS_PROFILE_MS ?? 40000));
    }));
  }, Number(process.env.STRESS_PROFILE_DELAY_MS ?? 15000));
}

// The load generator reads these counts (and the server's memory) from a file.
const fs = require('fs');
const statsFile = process.env.STRESS_STATS_FILE;
if (statsFile) {
  setInterval(() => {
    fs.writeFile(statsFile, JSON.stringify({ at: Date.now(), outbound, memory: process.memoryUsage() }), () => {});
  }, 2000).unref();
}
