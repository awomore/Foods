const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { sql } = require('../supabase/db');
const { PaymentError } = require('../payments/claims');
const { QuoteError } = require('../mealPlans/quote');
const { validatePlanInput, buildQuote, purchasePlan, markDelivered, cancelPlan } = require('../mealPlans/service');
const { notifyAndPush } = require('../services/push');
const { msg } = require('../notifications/i18n');

// Vendor-priced meal plans a customer can split across vendors (mealPlans/).
// Buying stays off until MEAL_PLANS_AVAILABLE=true: the cook and customer screens
// ship first, and the switch flips once the whole flow is proven end to end.

const fail = (res, err, fallback) => {
  if (err instanceof QuoteError || err instanceof PaymentError) {
    return res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) });
  }
  console.error(fallback, err);
  return res.status(500).json({ error: fallback });
};

async function myCook(userId) {
  const [cook] = await sql`SELECT id, currency_code, display_name FROM cook_profiles WHERE user_id = ${userId}`;
  return cook ?? null;
}

// ── Cook: my plans ───────────────────────────────────────────────────────────
router.get('/mine', authenticate, async (req, res) => {
  try {
    const cook = await myCook(req.user.id);
    if (!cook) return res.status(403).json({ error: 'Cook profile required' });
    const plans = await sql`SELECT * FROM cook_meal_plans WHERE cook_id = ${cook.id} ORDER BY created_at DESC`;
    res.json({ plans });
  } catch (err) { fail(res, err, 'Failed to load your plans'); }
});

router.post('/', authenticate, async (req, res) => {
  try {
    const cook = await myCook(req.user.id);
    if (!cook) return res.status(403).json({ error: 'Cook profile required' });
    const p = validatePlanInput(req.body, { currencyDefault: cook.currency_code });
    const [plan] = await sql`
      INSERT INTO cook_meal_plans (cook_id, title, description, slots, price_per_meal, currency_code, delivery_days,
        delivery_fee_per_drop, discount_min_meals, discount_price_per_meal, min_days, notice_hours, max_per_day,
        delivery_areas, is_active)
      VALUES (${cook.id}, ${p.title}, ${p.description}, ${p.slots}, ${p.price_per_meal}, ${p.currency_code}, ${p.delivery_days},
        ${p.delivery_fee_per_drop}, ${p.discount_min_meals}, ${p.discount_price_per_meal}, ${p.min_days}, ${p.notice_hours},
        ${p.max_per_day}, ${p.delivery_areas}, ${p.is_active})
      RETURNING *
    `;
    res.status(201).json({ plan });
  } catch (err) { fail(res, err, 'Failed to create the plan'); }
});

// Edits apply to future purchases only: bought plans keep the price they were sold at.
router.patch('/:id', authenticate, async (req, res) => {
  try {
    const cook = await myCook(req.user.id);
    if (!cook) return res.status(403).json({ error: 'Cook profile required' });
    const [current] = await sql`SELECT * FROM cook_meal_plans WHERE id = ${req.params.id} AND cook_id = ${cook.id}`;
    if (!current) return res.status(404).json({ error: 'Plan not found' });
    const p = validatePlanInput({ ...current, ...req.body }, { currencyDefault: cook.currency_code });
    const [plan] = await sql`
      UPDATE cook_meal_plans SET
        title = ${p.title}, description = ${p.description}, slots = ${p.slots}, price_per_meal = ${p.price_per_meal},
        currency_code = ${p.currency_code}, delivery_days = ${p.delivery_days}, delivery_fee_per_drop = ${p.delivery_fee_per_drop},
        discount_min_meals = ${p.discount_min_meals}, discount_price_per_meal = ${p.discount_price_per_meal},
        min_days = ${p.min_days}, notice_hours = ${p.notice_hours}, max_per_day = ${p.max_per_day},
        delivery_areas = ${p.delivery_areas}, is_active = ${p.is_active}, updated_at = NOW()
      WHERE id = ${current.id}
      RETURNING *
    `;
    res.json({ plan });
  } catch (err) { fail(res, err, 'Failed to update the plan'); }
});

// ── Cook: meals to cook ──────────────────────────────────────────────────────
router.get('/cook/meals', authenticate, async (req, res) => {
  try {
    const cook = await myCook(req.user.id);
    if (!cook) return res.status(403).json({ error: 'Cook profile required' });
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from ?? '') ? req.query.from : new Date().toISOString().slice(0, 10);
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to ?? '') ? req.query.to : from;
    const meals = await sql`
      SELECT m.id, m.delivery_date, m.slot, m.status, m.price_minor, m.payout_minor, m.currency_code, m.delivered_at,
             o.recipient_name, o.recipient_phone, o.recipient_address, o.preferences, o.id AS order_id
      FROM meal_plan_meals m JOIN meal_plan_orders o ON o.id = m.order_id
      WHERE m.cook_id = ${cook.id} AND m.delivery_date BETWEEN ${from}::date AND ${to}::date AND m.status <> 'cancelled'
      ORDER BY m.delivery_date, array_position(ARRAY['breakfast','lunch','dinner'], m.slot)
    `;
    res.json({ meals });
  } catch (err) { fail(res, err, 'Failed to load meals'); }
});

router.post('/meals/:id/delivered', authenticate, async (req, res) => {
  try {
    const cook = await myCook(req.user.id);
    if (!cook) return res.status(403).json({ error: 'Cook profile required' });
    const meal = await markDelivered(sql, { cookId: cook.id, mealId: req.params.id });
    if (!meal) return res.status(409).json({ error: 'That meal is not waiting to be delivered' });
    const [order] = await sql`SELECT buyer_id FROM meal_plan_orders WHERE id = ${meal.order_id}`;
    if (order) {
      const slotKey = ['breakfast', 'lunch', 'dinner'].includes(meal.slot) ? meal.slot : 'meal';
      notifyAndPush(order.buyer_id, 'meal_plan_delivered', msg('meal_plan.delivered.title'),
        msg(`meal_plan.delivered.${slotKey}`, { cook: cook.display_name ?? msg('common.your_cook') }),
        { type: 'meal_plan_delivered', order_id: meal.order_id }).catch(() => {});
    }
    res.json({ meal });
  } catch (err) { fail(res, err, 'Failed to mark the meal delivered'); }
});

// ── Customer: browse, quote, buy ─────────────────────────────────────────────
router.get('/browse', async (req, res) => {
  try {
    const currency = /^[A-Za-z]{3}$/.test(req.query.currency ?? '') ? req.query.currency.toUpperCase() : null;
    const plans = await sql`
      SELECT p.*, cp.display_name AS cook_name, cp.username AS cook_username, cp.avatar_url AS cook_avatar
      FROM cook_meal_plans p JOIN cook_profiles cp ON cp.id = p.cook_id
      WHERE p.is_active ${currency ? sql`AND p.currency_code = ${currency}` : sql``}
      ORDER BY p.price_per_meal ASC
      LIMIT 100
    `;
    res.json({ plans });
  } catch (err) { fail(res, err, 'Failed to load meal plans'); }
});

router.get('/cook/:cookId', async (req, res) => {
  try {
    const plans = await sql`SELECT * FROM cook_meal_plans WHERE cook_id = ${req.params.cookId} AND is_active ORDER BY price_per_meal`;
    res.json({ plans });
  } catch (err) { fail(res, err, 'Failed to load plans'); }
});

// Body: { start_date, end_date, segments: [{ plan_id, start_date, end_date, slots }] }
router.post('/quote', authenticate, async (req, res) => {
  try {
    const q = await buildQuote(sql, req.body);
    const { meals, ...summary } = q;
    res.json({ quote: summary, available: process.env.MEAL_PLANS_AVAILABLE === 'true' });
  } catch (err) { fail(res, err, 'Failed to price the plan'); }
});

// Body: the quote body + recipient_name/phone/address, is_gift, preferences,
// tx_ref (paid for exactly the quoted total), payment_method ('wallet' or card)
router.post('/purchase', authenticate, async (req, res) => {
  if (process.env.MEAL_PLANS_AVAILABLE !== 'true') {
    return res.status(503).json({ error: 'Meal plans are coming soon. Nothing has been charged.', code: 'MEAL_PLANS_UNAVAILABLE' });
  }
  try {
    const result = await purchasePlan(sql, { userId: req.user.id, body: req.body });
    if (!result.already_applied) {
      const cooks = await sql`
        SELECT DISTINCT cp.user_id FROM meal_plan_segments s JOIN cook_profiles cp ON cp.id = s.cook_id WHERE s.order_id = ${result.order.id}
      `.catch(() => []);
      for (const c of cooks) {
        notifyAndPush(c.user_id, 'meal_plan_booked', msg('meal_plan.booked.title'), msg('meal_plan.booked.body'), { type: 'meal_plan_booked', order_id: result.order.id }).catch(() => {});
      }
    }
    res.status(result.already_applied ? 200 : 201).json({ order: result.order, already_applied: !!result.already_applied });
  } catch (err) { fail(res, err, 'Failed to buy the plan'); }
});

// ── Customer: my plans ───────────────────────────────────────────────────────
router.get('/orders', authenticate, async (req, res) => {
  try {
    const orders = await sql`SELECT * FROM meal_plan_orders WHERE buyer_id = ${req.user.id} ORDER BY created_at DESC LIMIT 50`;
    res.json({ orders });
  } catch (err) { fail(res, err, 'Failed to load your plans'); }
});

router.get('/orders/:id', authenticate, async (req, res) => {
  try {
    const [order] = await sql`SELECT * FROM meal_plan_orders WHERE id = ${req.params.id}`;
    if (!order) return res.status(404).json({ error: 'Plan not found' });
    const cook = await myCook(req.user.id);
    const segments = await sql`
      SELECT s.*, cp.display_name AS cook_name, p.title AS plan_title
      FROM meal_plan_segments s JOIN cook_profiles cp ON cp.id = s.cook_id JOIN cook_meal_plans p ON p.id = s.cook_plan_id
      WHERE s.order_id = ${order.id} ORDER BY s.start_date
    `;
    const isBuyer = order.buyer_id === req.user.id;
    const isCook = cook && segments.some(s => s.cook_id === cook.id);
    if (!isBuyer && !isCook && req.user.role !== 'admin') return res.status(403).json({ error: 'Access denied' });
    const meals = await sql`
      SELECT id, delivery_date, slot, status, cook_id, delivered_at FROM meal_plan_meals
      WHERE order_id = ${order.id} ${isBuyer || req.user.role === 'admin' ? sql`` : sql`AND cook_id = ${cook.id}`}
      ORDER BY delivery_date, array_position(ARRAY['breakfast','lunch','dinner'], slot)
    `;
    res.json({ order, segments, meals });
  } catch (err) { fail(res, err, 'Failed to load the plan'); }
});

router.post('/orders/:id/cancel', authenticate, async (req, res) => {
  try {
    const result = await cancelPlan(sql, { userId: req.user.id, orderId: req.params.id });
    res.json(result);
  } catch (err) { fail(res, err, 'Failed to cancel the plan'); }
});

module.exports = router;
