// Load generator for the local stress test. Every tester is a new user in one
// of the app's countries who signs up with a real OTP and then runs one
// end-to-end journey through the real API (server started with preload.js).
//
//   node scripts/stress/run.js --mode correctness            every journey once per country
//   node scripts/stress/run.js --mode ramp --steps 25,50,100,200 --step-seconds 60
//   node scripts/stress/run.js --mode full --testers 100000 --concurrency 150
//
// Writes a JSON report next to --out (default ./stress-report.json).
'use strict';
const postgres = require('postgres');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const { CALLING_CODES } = require('../../utils/currency');

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const MODE = arg('mode', 'correctness');
const BASE = arg('base', 'http://localhost:5055');
const OUT = arg('out', 'stress-report.json');
const START = Number(arg('start', 0));               // tester serial offset, so runs never reuse a phone
const STATS_FILE = process.env.STRESS_STATS_FILE;
const SECRET = 'stress-test-secret-not-for-production';
const DB = process.env.STRESS_DATABASE_URL ?? 'postgres://postgres@localhost:5544/foods_stress';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(DB) || !/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE)) throw new Error('run: local targets only');
const sql = postgres(DB, { max: 8, onnotice: () => {} });

const LOCALES = { '234': 'en-NG', '254': 'sw-KE', '20': 'ar-EG', '33': 'fr-FR', '49': 'de-DE', '34': 'es-ES', '55': 'pt-BR', '91': 'hi-IN',
  '86': 'zh-CN', '81': 'ja-JP', '82': 'ko-KR', '7': 'ru-RU', '90': 'tr-TR', '380': 'uk-UA', '84': 'vi-VN', '66': 'th-TH', '62': 'id-ID',
  '39': 'it-IT', '31': 'nl-NL', '48': 'pl-PL', '40': 'ro-RO', '880': 'bn-BD', '251': 'am-ET' };
const COUNTRIES = CALLING_CODES.map(([cc, cur]) => ({ cc: cc.slice(1), cur, locale: LOCALES[cc.slice(1)] ?? 'en' }));

// --langs all: localization run. Tester k speaks app language k % 24, from a
// country where that language is spoken, so every language gets the same share
// of testers and each sees its own region's dates and money.
const LANG_CCS = {
  en: ['234', '233', '254', '27', '44', '1', '61', '353', '1876', '65', '63', '260', '256'],
  fr: ['33', '225', '221', '237', '226', '243', '241', '32', '41', '509'],
  pt: ['55', '351', '244', '258'],
  es: ['34', '52', '54', '57', '56', '51', '506', '502', '591', '598'],
  ar: ['20', '971', '966', '974', '965', '962', '961', '964'],
  ru: ['7', '375', '996'], zh: ['86'], 'zh-Hant': ['886', '852', '853'], hi: ['91'], de: ['49', '41'],
  it: ['39'], nl: ['31', '32', '597'], tr: ['90'], ja: ['81'], ko: ['82'], id: ['62'], pl: ['48'],
  ro: ['40', '373'], uk: ['380'], vi: ['84'], th: ['66'], sw: ['255', '254', '256'], am: ['251'], bn: ['880'],
};
const L10N = arg('langs', '') === 'all';
const L10N_OUT = arg('l10n-out', 'l10n-api.json');
const curByCc = Object.fromEntries(CALLING_CODES.map(([cc, cur]) => [cc.slice(1), cur]));
const { countryForPhone } = require('../../utils/countries');
function l10nCountry(k) {
  const langs = Object.keys(LANG_CCS); const lang = langs[k % langs.length];
  const list = LANG_CCS[lang]; const cc = list[Math.floor(k / langs.length) % list.length];
  const iso = countryForPhone(`+${cc}7${'0'.repeat(8)}`) ?? 'US';
  return { cc, cur: curByCc[cc], lang, iso, locale: lang === 'zh-Hant' ? `zh-Hant-${iso}` : `${lang}-${iso}` };
}
// Every human-readable sentence the server sent a tester ("error"/"message"),
// by language: the app shows these unchanged, so they are on-screen text too.
const serverText = {};   // text -> {n, langs:{lang:n}, endpoints:Set, statuses:Set}
const testers = [];

// ── Metrics ─────────────────────────────────────────────────────────────────
const lat = {};          // endpoint -> [ms]
const codes = {};        // endpoint -> {status: n}
const failures = {};     // "flow › step › status › error" -> {n, sample}
const flows = {};        // flow -> {ok, fail}
const byCountry = {};    // cc -> {ok, fail}
let requests = 0;
const norm = (p) => p.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/\/\d+(?=\/|$)/g, '/:n');

class StepError extends Error { constructor(step, status, body) { super(`${step} → ${status}`); this.step = step; this.status = status; this.body = body; } }

async function call(vu, method, path, body, { token = vu.token, step = path, expect = [200, 201] } = {}) {
  const key = `${method} ${norm(path)}`;
  const t = performance.now();
  let status = 0, json = null;
  try {
    const r = await fetch(BASE + path, {
      method,
      headers: { 'content-type': 'application/json', 'accept-language': vu.locale, 'x-forwarded-for': vu.ip, 'x-real-ip': vu.ip,...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    status = r.status;
    json = await r.json().catch(() => null);
  } catch (e) { status = e.name === 'TimeoutError' ? 'timeout' : 'neterr'; json = { error: e.message }; }
  const ms = performance.now() - t;
  requests++;
  if (L10N && json && typeof json === 'object') {
    for (const f of ['error', 'message']) {
      const s = json[f]; if (typeof s !== 'string' || !/[a-z]{3}/i.test(s)) continue;
      const e = (serverText[s] ??= { n: 0, langs: {}, endpoints: new Set(), statuses: new Set() });
      e.n++; e.langs[vu.lang] = (e.langs[vu.lang] ?? 0) + 1; e.endpoints.add(key); e.statuses.add(status);
    }
  }
  (lat[key] ??= []).push(ms);
  (codes[key] ??= {})[status] = (codes[key][status] ?? 0) + 1;
  if (!expect.includes(status)) throw new StepError(step, status, json);
  return json;
}

// ── World (seeded creators, readable straight from the DB) ──────────────────
let world;
async function loadWorld() {
  const cooks = await sql`SELECT cp.id, cp.user_id, cp.currency_code FROM cook_profiles cp WHERE cp.username LIKE 'k%\\_%'`;
  const items = await sql`SELECT id, cook_id, unit_price, allergens FROM menu_items WHERE is_active`;
  const books = await sql`SELECT id, cook_id, price FROM digital_products WHERE is_published`;
  const courses = await sql`SELECT id, cook_id, price FROM courses WHERE is_published`;
  const tiers = await sql`SELECT id, cook_id, price FROM creator_subscription_tiers WHERE is_active`;
  const plans = await sql`SELECT id, cook_id, price_per_meal FROM cook_meal_plans WHERE is_active`;
  const group = (rows, k) => rows.reduce((m, r) => ((m[r[k]] ??= []).push(r), m), {});
  const itemsBy = group(items, 'cook_id'), booksBy = group(books, 'cook_id'), coursesBy = group(courses, 'cook_id'), tiersBy = group(tiers, 'cook_id'), plansBy = group(plans, 'cook_id');
  const byCur = {};
  for (const c of cooks) {
    c.items = itemsBy[c.id] ?? []; c.books = booksBy[c.id] ?? []; c.courses = coursesBy[c.id] ?? []; c.tiers = tiersBy[c.id] ?? []; c.plans = plansBy[c.id] ?? [];
    c.token = jwt.sign({ userId: c.user_id }, SECRET, { expiresIn: '12h' });
    (byCur[c.currency_code] ??= []).push(c);
  }
  world = { byCur };
  console.log(`world: ${cooks.length} creators, ${items.length} dishes`);
}
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const cookFor = (vu, need) => { const list = (world.byCur[vu.cur] ?? []).filter(c => c[need]?.length); return list.length ? pick(list) : null; };
const money = (v) => Math.round(Number(v) * 100) / 100;

// ── Journeys ───────────────────────────────────────────────────────────────
async function signUp(vu) {
  await call(vu, 'POST', '/api/auth/send-otp', { phone: vu.phone, locale: vu.locale }, { token: null, step: 'send-otp' });
  const [row] = await sql`SELECT code FROM otp_codes WHERE phone = ${vu.phone}`;
  if (!row) throw new StepError('read-otp', 'missing', null);
  const v = await call(vu, 'POST', '/api/auth/verify-otp', { phone: vu.phone, otp: row.code, tos_accepted: true }, { token: null, step: 'verify-otp' });
  vu.token = v.token; vu.userId = v.user?.id;
  if (!vu.token) throw new StepError('verify-otp', 'no-token', v);
}

async function pay(vu, amount, meta) {
  const r = await call(vu, 'POST', '/api/payments/initiate', { amount: money(amount), currency: vu.cur, redirect_url: 'foodsbyme://payment-complete', meta: { ...meta, user_id: vu.userId } }, { step: 'pay-initiate' });
  return r.tx_ref;
}

async function cookAdvance(vu, cook, orderId) {
  for (const status of ['accepted', 'preparing', 'ready', 'out_for_delivery', 'in_transit', 'delivered']) {
    await call(vu, 'PATCH', `/api/orders/${orderId}/status`, { status, prep_time_minutes: 30, ready_photo_url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg' },
      { token: cook.token, step: `cook-${status}` });
  }
}

const JOURNEYS = {
  async browse(vu) {
    await call(vu, 'GET', '/api/feed/home', null, { step: 'feed' });
    await call(vu, 'GET', '/api/discover', null, { step: 'discover' });
    await call(vu, 'GET', `/api/search?q=${pick(['rice', 'stew', 'grill', 'vegan', 'pastry'])}`, null, { step: 'search' });
    const cook = cookFor(vu, 'items'); if (!cook) return;
    await call(vu, 'GET', `/api/cooks/${cook.id}`, null, { step: 'cook-page' });
    await call(vu, 'GET', `/api/cooks/${cook.id}/menu`, null, { step: 'cook-menu' });
    await call(vu, 'POST', `/api/follows/${cook.id}`, {}, { step: 'follow' });
    await call(vu, 'GET', '/api/notifications', null, { step: 'notifications' });
  },

  async food(vu) {
    await call(vu, 'GET', '/api/feed/home', null, { step: 'feed' });
    const cook = cookFor(vu, 'items'); if (!cook) throw new StepError('pick-cook', 'none', vu.cur);
    await call(vu, 'GET', `/api/cooks/${cook.id}/menu`, null, { step: 'cook-menu' });
    const item = pick(cook.items); const qty = 1 + Math.floor(Math.random() * 2);
    const subtotal = Number(item.unit_price) * qty;
    const fee = Math.round(subtotal * 0.0375 * 100) / 100;
    const tx = await pay(vu, subtotal + fee, { mode: 'food' });
    const placed = await call(vu, 'POST', '/api/orders', {
      items: [{ menu_item_id: item.id, quantity: qty }], delivery_address: '12 Test Street', delivery_latitude: 6.5, delivery_longitude: 3.4,
      delivery_window_start: pick(['ASAP', 'Lunch', 'Dinner', new Date(Date.now() + 3 * 3600e3).toISOString()]),
      payment_tx_ref: tx, payment_method: 'card', allergen_acknowledged: true,
    }, { step: 'place-order' });
    const order = placed.orders?.[0]; if (!order) throw new StepError('place-order', 'no-order', placed);
    const replay = await call(vu, 'POST', '/api/orders', { items: [{ menu_item_id: item.id, quantity: qty }], payment_tx_ref: tx, payment_method: 'card', delivery_address: '12 Test Street' }, { step: 'place-order-retry' });
    if (!replay.already_applied) throw new StepError('place-order-retry', 'duplicated', replay);
    const seen = await call(vu, 'GET', `/api/orders/${order.id}`, null, { step: 'order-view' });
    const st = seen.order?.status ?? seen.status;
    if (st !== 'payment_confirmed') throw new StepError('order-confirmed', st, seen);
    await cookAdvance(vu, cook, order.id);
    await call(vu, 'POST', '/api/reviews', { order_id: order.id, rating: 5, body: 'Great' }, { step: 'review' });
    if (Math.random() < 0.3) {
      const tipTx = await pay(vu, Number(item.unit_price) * 0.1, { mode: 'tip' });
      await call(vu, 'POST', `/api/orders/${order.id}/tip`, { amount: money(Number(item.unit_price) * 0.1), tx_ref: tipTx, payment_method: 'card' }, { step: 'tip' });
    }
    await call(vu, 'GET', '/api/orders', null, { step: 'my-orders' });
  },

  async wallet(vu) {
    const cook = cookFor(vu, 'items'); if (!cook) throw new StepError('pick-cook', 'none', vu.cur);
    const item = pick(cook.items); const total = money(Number(item.unit_price) * 1.0375);
    const topup = money(total * 2);
    const tx = await pay(vu, topup, { mode: 'topup' });
    await call(vu, 'POST', '/api/wallet/topup', { amount: topup, tx_ref: tx, currency: vu.cur }, { step: 'topup' });
    const w = await call(vu, 'POST', '/api/wallet/pay', { amount: total, currency: vu.cur }, { step: 'wallet-pay' });
    const placed = await call(vu, 'POST', '/api/orders', { items: [{ menu_item_id: item.id, quantity: 1 }], payment_tx_ref: w.wallet_tx_ref, payment_method: 'wallet', delivery_address: 'PICKUP', allergen_acknowledged: true, delivery_window_start: 'ASAP' }, { step: 'wallet-order' });
    const order = placed.orders?.[0]; if (!order) throw new StepError('wallet-order', 'no-order', placed);
    await cookAdvance(vu, cook, order.id);
    await call(vu, 'GET', '/api/wallet', null, { step: 'wallet-view' });
  },

  async digital(vu) {
    const kind = pick(['books', 'courses', 'tiers']);
    const cook = cookFor(vu, kind); if (!cook) throw new StepError('pick-creator', 'none', vu.cur);
    const thing = pick(cook[kind]);
    if (kind === 'books') {
      const tx = await pay(vu, Number(thing.price) * 1.05, { mode: 'product', item_id: thing.id });
      await call(vu, 'POST', `/api/digital-products/${thing.id}/purchase`, { tx_ref: tx }, { step: 'buy-book' });
      await call(vu, 'GET', `/api/digital-products/${thing.id}/download`, null, { step: 'download-book' });
    } else if (kind === 'courses') {
      const tx = await pay(vu, thing.price, { mode: 'course', item_id: thing.id });
      await call(vu, 'POST', `/api/courses/${thing.id}/enroll`, { tx_ref: tx }, { step: 'enroll' });
      await call(vu, 'GET', `/api/courses/${thing.id}`, null, { step: 'course-view' });
      await call(vu, 'GET', '/api/courses/my/enrolled', null, { step: 'my-courses' });
    } else {
      const tx = await pay(vu, thing.price, { mode: 'subscription', item_id: thing.id });
      await call(vu, 'POST', '/api/subscriptions/subscribe', { tier_id: thing.id, tx_ref: tx }, { step: 'join-membership' });
      await call(vu, 'GET', '/api/subscriptions/my', null, { step: 'my-memberships' });
    }
  },

  async gift(vu) {
    const amount = money(10 * ((world.byCur[vu.cur]?.[0]?.items?.[0]?.unit_price ?? 10) / 4));
    const tx = await pay(vu, amount, { mode: 'gift_card' });
    await call(vu, 'POST', '/api/gifting/gift-cards', { denomination: amount, tx_ref: tx, currency: vu.cur, recipient_phone: vu.phone.replace(/\d{3}$/, '999'), delivery_method: 'sms', gift_message: 'Enjoy' }, { step: 'buy-gift-card' });
  },

  async mealplan(vu) {
    const cook = cookFor(vu, 'plans'); if (!cook) throw new StepError('pick-plan', 'none', vu.cur);
    const plan = pick(cook.plans);
    const d = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
    const body = { start_date: d(3), end_date: d(9), segments: [{ plan_id: plan.id, start_date: d(3), end_date: d(9), slots: ['lunch'] }] };
    const q = await call(vu, 'POST', '/api/meal-plans/quote', body, { step: 'plan-quote' });
    const tx = await pay(vu, q.quote.total, { mode: 'meal_plan' });
    await call(vu, 'POST', '/api/meal-plans/purchase', { ...body, tx_ref: tx, recipient_name: 'Tester', recipient_phone: vu.phone, recipient_address: '12 Test Street', is_gift: false }, { step: 'plan-buy' });
  },

  async creator(vu) {
    await call(vu, 'POST', '/api/auth/set-role', { role: 'cook' }, { step: 'set-role-cook' });
    const uname = `t${vu.serial}`;
    const on = await call(vu, 'POST', '/api/cooks/onboard', { display_name: `Tester Kitchen ${vu.serial}`, username: uname, currency_code: vu.cur, location: 'Test City', latitude: 6.5, longitude: 3.4, bio: 'Stress test kitchen' }, { step: 'onboard' });
    for (let i = 0; i < 3; i++) {
      await call(vu, 'POST', '/api/menu', { title: `Tester dish ${i}`, unit_price: 10 + i, photos: ['https://res.cloudinary.com/demo/image/upload/sample.jpg'], total_slots: 50, mode: 'meals' }, { step: 'create-dish' });
    }
    await call(vu, 'POST', '/api/digital-products', { type: 'recipe_book', title: 'My recipes', file_url: 'https://example.com/b.pdf', price: 5 }, { step: 'create-book' });
    await call(vu, 'POST', '/api/subscriptions/tiers', { name: 'Fans', price: 3, billing_period: 'monthly', benefits: ['Recipes'] }, { step: 'create-tier' });
    await call(vu, 'GET', '/api/earnings', null, { step: 'earnings' });
    void on;
  },
};
const MIX = [['food', 40], ['browse', 22], ['wallet', 10], ['digital', 12], ['gift', 3], ['mealplan', 5], ['creator', 8]];
const pickFlow = () => { let r = Math.random() * 100; for (const [f, w] of MIX) { if ((r -= w) < 0) return f; } return 'browse'; };

async function runTester(serial, country, flow) {
  const vu = { serial, cc: country.cc, cur: country.cur, locale: country.locale, lang: country.lang ?? country.locale.split('-')[0],
    phone: `+${country.cc}7${String(serial).padStart(8, '0')}`, ip: `10.${(serial >> 16) & 255}.${(serial >> 8) & 255}.${serial & 255}` };
  const rec = L10N ? { serial, lang: vu.lang, locale: vu.locale, iso: country.iso, cc: vu.cc, cur: vu.cur, flow, ok: false } : null;
  if (rec) testers.push(rec);
  try {
    await signUp(vu);
    if (rec) rec.userId = vu.userId;
    if (flow !== 'creator') await call(vu, 'POST', '/api/auth/set-role', { role: 'customer' }, { step: 'set-role' });
    await JOURNEYS[flow](vu);
    if (rec) rec.ok = true;
    (flows[flow] ??= { ok: 0, fail: 0 }).ok++; (byCountry[vu.cc] ??= { ok: 0, fail: 0 }).ok++;
  } catch (e) {
    (flows[flow] ??= { ok: 0, fail: 0 }).fail++; (byCountry[vu.cc] ??= { ok: 0, fail: 0 }).fail++;
    const msg = e instanceof StepError ? String(e.body?.error ?? JSON.stringify(e.body) ?? '').slice(0, 140) : e.message;
    const k = `${flow} › ${e.step ?? 'crash'} › ${e.status ?? ''} › ${msg}`;
    (failures[k] ??= { n: 0, sample: { cc: vu.cc, cur: vu.cur, phone: vu.phone } }).n++;
  }
}

// ── Scheduling ─────────────────────────────────────────────────────────────
async function pool(tasks, concurrency, until = () => false) {
  let i = 0; const workers = [];
  for (let w = 0; w < concurrency; w++) workers.push((async () => { while (i < tasks.length && !until()) { const t = tasks[i++]; await t(); } })());
  await Promise.all(workers);
}
const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

function summarize(label, t0) {
  const secs = (Date.now() - t0) / 1000;
  const endpoints = Object.entries(lat).map(([k, a]) => ({ endpoint: k, n: a.length, p50: Math.round(pct(a, 50)), p95: Math.round(pct(a, 95)), p99: Math.round(pct(a, 99)), max: Math.round(Math.max(...a)), codes: codes[k] }))
    .sort((a, b) => b.p95 - a.p95);
  const all = Object.values(lat).flat();
  const ok = Object.values(flows).reduce((s, f) => s + f.ok, 0), fail = Object.values(flows).reduce((s, f) => s + f.fail, 0);
  let server = null; try { server = JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')); } catch {}
  return { label, seconds: Math.round(secs), testers: ok + fail, journeys_ok: ok, journeys_failed: fail, requests, rps: Math.round(requests / secs),
    latency_all: { p50: Math.round(pct(all, 50)), p95: Math.round(pct(all, 95)), p99: Math.round(pct(all, 99)) },
    flows, failures: Object.entries(failures).sort((a, b) => b[1].n - a[1].n).map(([k, v]) => ({ failure: k, ...v })),
    countries_with_failures: Object.entries(byCountry).filter(([, v]) => v.fail).length, countries: Object.keys(byCountry).length,
    endpoints, server };
}
function reset() { for (const o of [lat, codes, failures, flows, byCountry]) for (const k of Object.keys(o)) delete o[k]; requests = 0; }
function print(s) {
  console.log(`\n=== ${s.label}: ${s.testers} testers in ${s.seconds}s · ${s.journeys_ok} ok / ${s.journeys_failed} failed · ${s.requests} requests · ${s.rps} req/s · p50 ${s.latency_all.p50}ms p95 ${s.latency_all.p95}ms p99 ${s.latency_all.p99}ms`);
  console.log('flows', JSON.stringify(s.flows));
  for (const f of s.failures.slice(0, 25)) console.log(`  ${String(f.n).padStart(6)}  ${f.failure}  [${f.sample.cc} ${f.sample.cur}]`);
  console.log('slowest endpoints (p95):');
  for (const e of s.endpoints.slice(0, 12)) console.log(`  ${String(e.p95).padStart(6)}ms p99 ${String(e.p99).padStart(6)}  n=${e.n}  ${e.endpoint}  ${JSON.stringify(e.codes)}`);
}

(async () => {
  await loadWorld();
  const reports = [];
  if (MODE === 'correctness') {
    const tasks = []; let s = START;
    for (const c of COUNTRIES) for (const [f] of MIX) { const serial = s++; tasks.push(() => runTester(serial, c, f)); }
    const t0 = Date.now(); await pool(tasks, Number(arg('concurrency', 20)));
    reports.push(summarize('correctness: every journey × every country', t0));
  } else if (MODE === 'ramp') {
    let s = START;
    for (const c of arg('steps', '25,50,100,200').split(',').map(Number)) {
      reset(); const t0 = Date.now(); const stopAt = t0 + Number(arg('step-seconds', 60)) * 1000;
      const tasks = Array.from({ length: 1e6 }, () => { const serial = s++; const country = pick(COUNTRIES); const f = pickFlow(); return () => runTester(serial, country, f); });
      await pool(tasks, c, () => Date.now() > stopAt);
      const r = summarize(`ramp concurrency ${c}`, t0); reports.push(r); print(r);
    }
  } else {
    const n = Number(arg('testers', 100000)); const c = Number(arg('concurrency', 150));
    const tasks = Array.from({ length: n }, (_, k) => { const serial = START + k; const country = L10N ? l10nCountry(k) : COUNTRIES[k % COUNTRIES.length]; const f = pickFlow(); return () => runTester(serial, country, f); });
    const t0 = Date.now();
    const tick = setInterval(() => { const done = Object.values(flows).reduce((s, f) => s + f.ok + f.fail, 0); const fl = Object.values(flows).reduce((s, f) => s + f.fail, 0);
      console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${done}/${n} testers · ${fl} failed · ${Math.round(requests / ((Date.now() - t0) / 1000))} req/s`); }, 30000);
    await pool(tasks, c); clearInterval(tick);
    reports.push(summarize(`full: ${n} testers at concurrency ${c}`, t0));
  }
  if (MODE !== 'ramp') print(reports[reports.length - 1]);
  fs.writeFileSync(OUT, JSON.stringify(reports, null, 1));
  if (L10N) {
    const text = Object.entries(serverText).sort((a, b) => b[1].n - a[1].n)
      .map(([t, v]) => ({ text: t, n: v.n, langs: v.langs, endpoints: [...v.endpoints], statuses: [...v.statuses] }));
    fs.writeFileSync(L10N_OUT, JSON.stringify({ testers, serverText: text }, null, 1));
    console.log(`l10n: ${testers.length} testers, ${text.length} distinct server sentences → ${L10N_OUT}`);
  }
  console.log(`\nreport: ${OUT}`);
  await sql.end();
})().catch(async (e) => { console.error('run failed:', e); await sql.end(); process.exit(1); });
