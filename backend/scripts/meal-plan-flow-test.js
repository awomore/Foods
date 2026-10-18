// Integration test for vendor meal plans against the dev database: quote, buy
// (payment verified + spent once), capacity under concurrent buyers, delivery,
// payout eligibility, cancellation refunds.
// Usage: cd backend; node scripts/meal-plan-flow-test.js
require('dotenv').config();
require('./lib/assert-not-production').assertNotProduction('meal-plan-flow-test');
const { sql } = require('../supabase/db');
const { PaymentError } = require('../payments/claims');
const { QuoteError } = require('../mealPlans/quote');
const { buildQuote, purchasePlan, markDelivered, cancelPlan, validatePlanInput } = require('../mealPlans/service');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: ok ? 'PASS' : 'FAIL', detail });
const status = async (fn) => { try { await fn(); return 'ok'; } catch (e) { if (e instanceof PaymentError || e instanceof QuoteError) return e.status; throw e; } };

async function ensureUser(phone, name) {
  const ex = await sql`SELECT id FROM users WHERE phone = ${phone}`;
  if (ex.length) return ex[0].id;
  const [u] = await sql`INSERT INTO users (full_name, phone, role, is_active) VALUES (${name}, ${phone}, 'customer', true) RETURNING id`;
  return u.id;
}
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

(async () => {
  const cooks = await sql`SELECT id FROM cook_profiles ORDER BY created_at LIMIT 2`;
  if (cooks.length < 2) throw new Error('need 2 cook_profiles on dev');
  const buyer = await ensureUser('+2349900000831', 'E2E MealPlan Buyer');
  const buyer2 = await ensureUser('+2349900000832', 'E2E MealPlan Buyer 2');
  const planIds = []; const orderIds = []; const refs = [];
  const ref = (n) => { const r = `MP-${n}-${Date.now()}`; refs.push(r); return r; };
  const paid = (amountMajor, userId) => async () => ({ successful: true, devMode: false, amount: amountMajor, currency: 'NGN', meta: { user_id: userId } });

  try {
    // ── Plans ──────────────────────────────────────────────────────────────
    check('plan input: long-plan price must be below normal price',
      await status(() => validatePlanInput({ title: 'Bad plan', slots: ['lunch'], delivery_days: [1], price_per_meal: 1000, currency_code: 'NGN', discount_min_meals: 5, discount_price_per_meal: 1200 })) === 400);
    const mk = async (cookId, over) => {
      const p = validatePlanInput({ title: 'E2E plan', slots: ['lunch', 'dinner'], delivery_days: [0, 1, 2, 3, 4, 5, 6], price_per_meal: 4000, currency_code: 'NGN', ...over });
      const [row] = await sql`
        INSERT INTO cook_meal_plans (cook_id, title, slots, price_per_meal, currency_code, delivery_days, delivery_fee_per_drop,
          discount_min_meals, discount_price_per_meal, min_days, notice_hours, max_per_day)
        VALUES (${cookId}, ${p.title}, ${p.slots}, ${p.price_per_meal}, ${p.currency_code}, ${p.delivery_days}, ${p.delivery_fee_per_drop},
          ${p.discount_min_meals}, ${p.discount_price_per_meal}, ${p.min_days}, ${p.notice_hours}, ${p.max_per_day})
        RETURNING *`;
      planIds.push(row.id); return row;
    };
    const A = await mk(cooks[0].id, { title: 'E2E A', delivery_fee_per_drop: 500 });
    const C = await mk(cooks[1].id, { title: 'E2E C', price_per_meal: 5000, max_per_day: 1 });

    // A days 7–9 (lunch, ₦4,000 + ₦500 delivery), C days 10–12 (lunch, ₦5,000, capacity 1/day)
    const body = (over = {}) => ({
      start_date: day(7), end_date: day(12),
      segments: [
        { plan_id: A.id, start_date: day(7), end_date: day(9), slots: ['lunch'] },
        { plan_id: C.id, start_date: day(10), end_date: day(12), slots: ['lunch'] },
      ],
      recipient_name: 'Test Recipient', recipient_phone: '+2348000000099', recipient_address: '1 Test Street', ...over,
    });
    const q = await buildQuote(sql, body());
    // 3 × 4000 + 3 × 5000 = 27,000; delivery 3 × 500 = 1,500; fee 5% of 27,000 = 1,350
    check('quote: priced from the live plans', q.subtotal === 27000 && q.delivery_fee === 1500 && q.platform_fee === 1350 && q.total === 29850, JSON.stringify({ s: q.subtotal, d: q.delivery_fee, f: q.platform_fee, t: q.total }));

    // ── Buying ─────────────────────────────────────────────────────────────
    check('buy: underpaid charge refused', await status(() => purchasePlan(sql, { userId: buyer, body: body({ tx_ref: ref('under') }), verify: paid(29000, buyer) })) === 400);
    check('buy: someone else\'s charge refused', await status(() => purchasePlan(sql, { userId: buyer, body: body({ tx_ref: ref('other') }), verify: paid(29850, buyer2) })) === 403);
    check('buy: missing recipient refused', await status(() => purchasePlan(sql, { userId: buyer, body: body({ tx_ref: ref('norecip'), recipient_address: '' }), verify: paid(29850, buyer) })) === 400);

    const r1 = ref('good');
    const bought = await purchasePlan(sql, { userId: buyer, body: body({ tx_ref: r1 }), verify: paid(29850, buyer) });
    orderIds.push(bought.order.id);
    const meals = await sql`SELECT * FROM meal_plan_meals WHERE order_id = ${bought.order.id} ORDER BY delivery_date`;
    const segs = await sql`SELECT * FROM meal_plan_segments WHERE order_id = ${bought.order.id}`;
    check('buy: order saved with server total', Number(bought.order.total_minor) === 2985000 && bought.order.status === 'active');
    check('buy: 2 stints and 6 meals booked', segs.length === 2 && meals.length === 6);
    check('buy: each meal goes to its own vendor', meals.slice(0, 3).every(m => m.cook_id === A.cook_id) && meals.slice(3).every(m => m.cook_id === C.cook_id));
    check('buy: cook payout = meal + delivery (A ₦4,500, C ₦5,000)', Number(meals[0].payout_minor) === 450000 && Number(meals[3].payout_minor) === 500000);
    check('buy: meals start held (not payable)', meals.every(m => m.payout_status === 'held' && m.status === 'scheduled'));

    const again = await purchasePlan(sql, { userId: buyer, body: body({ tx_ref: r1 }), verify: paid(29850, buyer) });
    check('buy: retry with the same payment returns the same plan', again.already_applied === true && again.order.id === bought.order.id);
    check('buy: retry booked no extra meals', (await sql`SELECT COUNT(*)::int n FROM meal_plan_meals WHERE order_id = ${bought.order.id}`)[0].n === 6);

    // C is now full on days 10–12 (capacity 1 a day).
    check('capacity: second buyer on C\'s full days refused', await status(() => purchasePlan(sql, { userId: buyer2, body: body({ tx_ref: ref('full') }), verify: paid(29850, buyer2) })) === 400);
    // Two buyers racing for C's free day 13 (capacity 1): exactly one wins.
    const raceBody = (u) => ({
      start_date: day(13), end_date: day(15), segments: [{ plan_id: C.id, start_date: day(13), end_date: day(15), slots: ['lunch'] }],
      recipient_name: 'R', recipient_phone: '+2348000000098', recipient_address: '2 Test Street', tx_ref: ref(`race-${u}`),
    });
    const raced = await Promise.all([buyer, buyer2].map(u => status(async () => {
      const r = await purchasePlan(sql, { userId: u, body: raceBody(u), verify: paid(15750, u) });
      orderIds.push(r.order.id);
    })));
    check('capacity: two buyers racing for the last slots, exactly one wins', raced.filter(x => x === 'ok').length === 1 && raced.includes(400), JSON.stringify(raced));

    // ── Delivery + payout eligibility ──────────────────────────────────────
    const delivered = await markDelivered(sql, { cookId: A.cook_id, mealId: meals[0].id });
    check('deliver: vendor marks its meal delivered → payable pending', delivered?.status === 'delivered' && delivered.payout_status === 'pending');
    check('deliver: another vendor cannot mark it', (await markDelivered(sql, { cookId: C.cook_id, mealId: meals[1].id })) === null);
    check('deliver: twice is refused', (await markDelivered(sql, { cookId: A.cook_id, mealId: meals[0].id })) === null);
    const payable = async () => (await sql`SELECT COALESCE(SUM(payout_minor),0)::bigint n FROM meal_plan_meals
      WHERE cook_id = ${A.cook_id} AND order_id = ${bought.order.id} AND payout_status = 'pending' AND status = 'delivered' AND delivered_at < NOW() - INTERVAL '24 hours'`)[0].n;
    check('payout: not payable inside the 24h complaint window', Number(await payable()) === 0);
    await sql`UPDATE meal_plan_meals SET delivered_at = NOW() - INTERVAL '25 hours' WHERE id = ${meals[0].id}`;
    check('payout: payable after 24h', Number(await payable()) === 450000);

    // ── Cancellation ───────────────────────────────────────────────────────
    // Cancel as if it were day 8, 06:00: the 48h window covers days 8–9's meals, so
    // A's day-9 meal (and day 8, already inside) still come; C's 3 meals are refunded.
    const [w0] = await sql`SELECT balance_minor FROM wallet_balances WHERE customer_id = ${buyer}`;
    const cancelNow = new Date(`${day(8)}T06:00:00Z`);
    await sql`UPDATE meal_plan_meals SET status = 'delivered', payout_status = 'pending', delivered_at = NOW() WHERE id = ${meals[1].id}`; // day 8 delivered
    const c = await cancelPlan(sql, { userId: buyer, orderId: bought.order.id, now: cancelNow });
    // refund per C meal = 5,000 + 0 delivery + 5% fee 250 = 5,250 × 3 = 15,750; A's day-9 meal is inside 48h → kept
    check('cancel: refunds only meals outside the notice window', c.meals_cancelled === 3 && c.refunded === 15750 && c.meals_still_coming === 1, JSON.stringify(c));
    const [w1] = await sql`SELECT balance_minor FROM wallet_balances WHERE customer_id = ${buyer}`;
    check('cancel: refund lands in the wallet', c.refunded_to === 'wallet' && Number(w1.balance_minor) - Number(w0?.balance_minor ?? 0) === 1575000);
    const after = await sql`SELECT status, payout_status FROM meal_plan_meals WHERE order_id = ${bought.order.id} ORDER BY delivery_date`;
    check('cancel: refunded meals can never be paid out', after.slice(3).every(m => m.status === 'cancelled' && m.payout_status === 'refunded'));
    check('cancel: delivered meals keep their payout', after[0].status === 'delivered' && after[1].status === 'delivered');
    check('cancel: twice is refused', await status(() => cancelPlan(sql, { userId: buyer, orderId: bought.order.id, now: cancelNow })) === 409);
    check('cancel: a stranger cannot cancel', await status(() => cancelPlan(sql, { userId: buyer2, orderId: bought.order.id })) === 404);
  } finally {
    await sql`DELETE FROM meal_plan_orders WHERE id = ANY(${orderIds}::uuid[]) OR tx_ref = ANY(${refs})`;
    await sql`DELETE FROM cook_meal_plans WHERE id = ANY(${planIds}::uuid[])`;
    await sql`DELETE FROM payment_claims WHERE reference = ANY(${refs})`;
    await sql`DELETE FROM wallet_transactions WHERE ref LIKE 'meal-plan-refund:%' AND customer_id IN (SELECT id FROM users WHERE phone IN ('+2349900000831','+2349900000832'))`;
    await sql`UPDATE wallet_balances SET balance_minor = 0 WHERE customer_id IN (SELECT id FROM users WHERE phone IN ('+2349900000831','+2349900000832'))`;
    await sql.end();
  }

  console.log('\n──── MEAL PLAN FLOW TEST ────');
  for (const r of results) console.log(`${r.ok.padEnd(5)} ${r.name}${r.ok === 'FAIL' && r.detail ? ' — ' + r.detail : ''}`);
  const fails = results.filter(r => r.ok === 'FAIL').length;
  console.log(`\n${results.length} checks, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('test error:', e); process.exit(1); });
