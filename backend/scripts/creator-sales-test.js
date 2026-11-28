// Integration test: creators are paid for recipe books, courses and memberships.
// Drives the real routes over HTTP against the dev database, with the payment
// gateway stubbed (no real charge, no real transfer): a paid sale is recorded
// once, held 24 hours, then shows in the payable balance, is queued by a
// payout request and marked paid when the transfer settles.
// Usage: cd backend; node scripts/creator-sales-test.js
require('dotenv').config();
require('./lib/assert-not-production').assertNotProduction('creator-sales-test');
const express = require('express');
const jwt = require('jsonwebtoken');
const { sql } = require('../supabase/db');
const { orchestrator } = require('../payments/orchestrator');
const { settlePayoutSuccess } = require('../payments/payoutSettlement');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: ok ? 'PASS' : 'FAIL', detail });

// Gateway stubs: every charge "succeeded" for the amount the test says; payouts are accepted, never sent.
let chargeAmount = 0, chargeUser = null;
orchestrator.verifyCharge = async () => ({ successful: true, devMode: false, amount: chargeAmount, currency: 'NGN', meta: { user_id: chargeUser } });
orchestrator.payout = async () => ({ accepted: true, providerTransferId: 'test-transfer' });

const app = express();
app.use(express.json());
app.use('/api/earnings', require('../routes/earnings'));
app.use('/api/courses', require('../routes/courses'));
app.use('/api/digital-products', require('../routes/digitalProducts'));
app.use('/api/subscriptions', require('../routes/subscriptions'));

(async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const stamp = Date.now();
  const created = { users: [], cook: null, product: null, course: null, tier: null, refs: [] };
  const call = async (method, path, token, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  const ref = (k) => { const r = `CS-${k}-${stamp}`; created.refs.push(r); return r; };

  try {
    const mkUser = async (n) => {
      const [u] = await sql`INSERT INTO users (full_name, phone, role, is_active) VALUES (${'E2E Sales ' + n}, ${'+23499' + String(stamp).slice(-8) + n}, 'customer', true) RETURNING id`;
      created.users.push(u.id); return u.id;
    };
    const buyer = await mkUser(1), creator = await mkUser(2);
    const [cook] = await sql`
      INSERT INTO cook_profiles (user_id, display_name, username, verification_status, currency_code,
                                 bank_account_number, bank_account_name, bank_name, bank_code, bank_verified)
      VALUES (${creator}, 'E2E Sales Kitchen', ${'e2e_sales_' + stamp}, 'approved', 'NGN',
              '0000000000', 'E2E Sales', 'Test Bank', '000', true)
      RETURNING id`;
    created.cook = cook.id;
    const buyerToken = jwt.sign({ userId: buyer }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const cookToken  = jwt.sign({ userId: creator }, process.env.JWT_SECRET, { expiresIn: '1h' });
    chargeUser = buyer;

    // ── Recipe book: buyer pays price + 5% fee; creator is owed price − 3.75% ──
    const [product] = await sql`
      INSERT INTO digital_products (cook_id, type, title, file_url, price, currency_code, currency, is_published)
      VALUES (${cook.id}, 'recipe_book', 'E2E Book', 'https://example.com/book.pdf', 5000, 'NGN', 'NGN', true) RETURNING id`;
    created.product = product.id;
    chargeAmount = 5250;
    const bookRef = ref('book');
    const p1 = await call('POST', `/api/digital-products/${product.id}/purchase`, buyerToken, { tx_ref: bookRef });
    check('book: purchase succeeds', p1.status === 201, `${p1.status} ${JSON.stringify(p1.body).slice(0, 120)}`);
    const p2 = await call('POST', `/api/digital-products/${product.id}/purchase`, buyerToken, { tx_ref: bookRef });
    check('book: retried purchase is a no-op', p2.status === 200 && p2.body.already_applied === true, String(p2.status));
    const books = await sql`SELECT * FROM creator_sales WHERE tx_ref = ${bookRef}`;
    check('book: one sale recorded', books.length === 1, String(books.length));
    const b = books[0] ?? {};
    check('book: price 5000, commission 3.75%, creator 4812.50',
      Number(b.price_minor) === 500000 && Number(b.commission_minor) === 18750 && Number(b.payout_minor) === 481250 && b.source_type === 'recipe_book',
      `${b.price_minor}/${b.commission_minor}/${b.payout_minor}`);
    const holdH = (new Date(b.available_at) - new Date(b.created_at)) / 3600000;
    check('book: held for 24 hours', Math.abs(holdH - 24) < 0.1, holdH.toFixed(2));

    // ── Course ──
    const [course] = await sql`
      INSERT INTO courses (cook_id, title, price, currency_code, is_free, is_published)
      VALUES (${cook.id}, 'E2E Course', 10000, 'NGN', false, true) RETURNING id`;
    created.course = course.id;
    chargeAmount = 10000;
    const courseRef = ref('course');
    const c1 = await call('POST', `/api/courses/${course.id}/enroll`, buyerToken, { tx_ref: courseRef });
    check('course: enrolment succeeds', c1.status === 201, `${c1.status} ${JSON.stringify(c1.body).slice(0, 120)}`);
    const [cs] = await sql`SELECT source_type, payout_minor FROM creator_sales WHERE tx_ref = ${courseRef}`;
    check('course: sale recorded (9625.00)', cs?.source_type === 'course' && Number(cs.payout_minor) === 962500, JSON.stringify(cs));

    // ── Membership: joining and renewing are two sales ──
    const [tier] = await sql`
      INSERT INTO creator_subscription_tiers (cook_id, name, price, billing_period, benefits)
      VALUES (${cook.id}, 'E2E Tier', 2000, 'monthly', ${['Weekly recipe']}::text[]) RETURNING id`;
    created.tier = tier.id;
    chargeAmount = 2000;
    const m1 = await call('POST', '/api/subscriptions/subscribe', buyerToken, { tier_id: tier.id, tx_ref: ref('join') });
    const m2 = await call('POST', '/api/subscriptions/subscribe', buyerToken, { tier_id: tier.id, tx_ref: ref('renew') });
    check('membership: join + renew succeed', m1.status === 201 && m2.status === 201, `${m1.status}/${m2.status}`);
    const [{ n: memberSales }] = await sql`SELECT COUNT(*)::int n FROM creator_sales WHERE cook_id = ${cook.id} AND source_type = 'membership'`;
    check('membership: renewal is a second sale', memberSales === 2, String(memberSales));

    // ── Free items owe nothing ──
    const [free] = await sql`
      INSERT INTO digital_products (cook_id, type, title, file_url, price, currency_code, currency, is_published)
      VALUES (${cook.id}, 'recipe_book', 'E2E Free Book', 'https://example.com/free.pdf', 0, 'NGN', 'NGN', true) RETURNING id`;
    await call('POST', `/api/digital-products/${free.id}/purchase`, buyerToken, {});
    await sql`DELETE FROM digital_product_purchases WHERE product_id = ${free.id}`;
    await sql`DELETE FROM digital_products WHERE id = ${free.id}`;
    const [{ n: allSales }] = await sql`SELECT COUNT(*)::int n FROM creator_sales WHERE cook_id = ${cook.id}`;
    check('free book: no sale recorded', allSales === 4, String(allSales));

    // ── Earnings: held, then payable ──
    const e1 = await call('GET', '/api/earnings', cookToken);
    const expectHeld = 4812.5 + 9625 + 2 * 1925;
    check('earnings: all sales on hold, nothing payable yet',
      e1.status === 200 && e1.body.pending_payout === 0 && Math.abs(e1.body.digital_sales?.held - expectHeld) < 0.01,
      `pending ${e1.body.pending_payout} held ${e1.body.digital_sales?.held}`);
    const early = await call('POST', '/api/earnings/payout', cookToken, {});
    check('payout: refused while every sale is on hold', early.status === 400, String(early.status));

    await sql`UPDATE creator_sales SET available_at = NOW() - INTERVAL '1 minute' WHERE cook_id = ${cook.id}`;
    const e2 = await call('GET', '/api/earnings', cookToken);
    check('earnings: hold over → withdrawable balance', Math.abs(e2.body.pending_payout - expectHeld) < 0.01 && e2.body.digital_sales?.held === 0,
      `pending ${e2.body.pending_payout}`);
    check('earnings: lifetime digital earnings', Math.abs(e2.body.digital_sales?.lifetime_earned - expectHeld) < 0.01, String(e2.body.digital_sales?.lifetime_earned));

    // ── Payout: queues every sale, settlement marks them paid ──
    const po = await call('POST', '/api/earnings/payout', cookToken, {});
    check('payout: request accepted for the full balance', po.status === 201 && Math.abs(Number(po.body.payout?.amount) - expectHeld) < 0.01,
      `${po.status} ${po.body.payout?.amount ?? po.body.error}`);
    const payoutId = po.body.payout?.id;
    const queued = await sql`SELECT payout_status, payout_batch_id FROM creator_sales WHERE cook_id = ${cook.id}`;
    check('payout: every sale queued in that payout', queued.every(s => s.payout_status === 'queued' && s.payout_batch_id === String(payoutId)),
      queued.map(s => s.payout_status).join(','));
    const e3 = await call('GET', '/api/earnings', cookToken);
    check('earnings: balance is 0 once queued', e3.body.pending_payout === 0, String(e3.body.pending_payout));
    if (payoutId) await settlePayoutSuccess(sql, payoutId);
    const paid = await sql`SELECT payout_status FROM creator_sales WHERE cook_id = ${cook.id}`;
    check('settled: every sale paid', paid.length === 4 && paid.every(s => s.payout_status === 'paid'), paid.map(s => s.payout_status).join(','));
  } finally {
    server.close();
    if (created.cook) {
      const pids = (await sql`SELECT id FROM payouts WHERE cook_id = ${created.cook}`).map(p => p.id);
      await sql`DELETE FROM ledger_entries WHERE ref = ANY(${pids.map(p => 'payout:' + p)})`;
      await sql`DELETE FROM creator_sales WHERE cook_id = ${created.cook}`;
      await sql`DELETE FROM payouts WHERE cook_id = ${created.cook}`;
      await sql`DELETE FROM creator_subscriptions WHERE cook_id = ${created.cook}`;
      if (created.tier) await sql`DELETE FROM creator_subscription_tiers WHERE id = ${created.tier}`;
      if (created.course) { await sql`DELETE FROM course_enrollments WHERE course_id = ${created.course}`; await sql`DELETE FROM courses WHERE id = ${created.course}`; }
      if (created.product) { await sql`DELETE FROM digital_product_purchases WHERE product_id = ${created.product}`; await sql`DELETE FROM digital_products WHERE id = ${created.product}`; }
      await sql`DELETE FROM cook_profiles WHERE id = ${created.cook}`;
    }
    await sql`DELETE FROM payment_claims WHERE reference = ANY(${created.refs})`;
    await sql`DELETE FROM notifications WHERE user_id = ANY(${created.users})`;
    await sql`DELETE FROM users WHERE id = ANY(${created.users})`;
    await sql.end();
  }

  const pad = (s, n) => String(s).padEnd(n);
  console.log('\n──── CREATOR SALES → PAYOUT TEST ────');
  for (const r of results) console.log(`${pad(r.ok, 5)} ${pad(r.name, 58)} ${r.detail ?? ''}`);
  const fails = results.filter(r => r.ok === 'FAIL').length;
  console.log(`\n${results.length} checks, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('test error:', e.message); process.exit(1); });
