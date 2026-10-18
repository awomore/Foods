'use strict';

const { quotePlan, refundableMeals, QuoteError, PLATFORM_FEE_RATE, SLOTS } = require('./quote');
const { PaymentError, verifyPayment, consumeClaim } = require('../payments/claims');
const { orchestrator } = require('../payments/orchestrator');
const { fromMinor } = require('../payments/money');
const { normalizeCurrency } = require('../utils/currency');

/**
 * Database side of vendor meal plans: plan validation, quoting against live
 * plans and bookings, buying (payment verified and spent once, every meal
 * booked), delivery, cancellation. Pricing rules live in quote.js.
 */

// ── Vendor plans ─────────────────────────────────────────────────────────────

/** Validate a cook's plan input; returns the clean row or throws QuoteError. */
function validatePlanInput(body, { currencyDefault } = {}) {
  const num = (v, name, { min = 0, integer = false, optional = false } = {}) => {
    if (v == null || v === '') { if (optional) return null; throw new QuoteError(`${name} is required`); }
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || (integer && !Number.isInteger(n))) throw new QuoteError(`${name} is not valid`);
    return n;
  };
  const title = String(body.title ?? '').trim();
  if (title.length < 3 || title.length > 80) throw new QuoteError('Give the plan a title (3–80 characters)');
  const slots = [...new Set(body.slots ?? [])];
  if (!slots.length || slots.some(s => !SLOTS.includes(s))) throw new QuoteError('Choose the meals you offer: breakfast, lunch and/or dinner');
  const days = [...new Set((body.delivery_days ?? []).map(Number))];
  if (!days.length || days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new QuoteError('Choose the days you deliver');
  const currency = normalizeCurrency(body.currency_code ?? currencyDefault);
  if (!currency) throw new QuoteError('currency_code must be a 3-letter currency code');
  const discountMin = num(body.discount_min_meals, 'Long-plan threshold', { min: 1, integer: true, optional: true });
  const discountPrice = num(body.discount_price_per_meal, 'Long-plan price', { min: 0.01, optional: true });
  if ((discountMin == null) !== (discountPrice == null)) throw new QuoteError('Set both the long-plan threshold and its price, or neither');
  const price = num(body.price_per_meal, 'Price per meal', { min: 0.01 });
  if (discountPrice != null && discountPrice >= price) throw new QuoteError('The long-plan price must be lower than the normal price');
  return {
    title,
    description: body.description ? String(body.description).slice(0, 1000) : null,
    slots,
    price_per_meal: price,
    currency_code: currency,
    delivery_days: days.sort(),
    delivery_fee_per_drop: num(body.delivery_fee_per_drop ?? 0, 'Delivery fee'),
    discount_min_meals: discountMin,
    discount_price_per_meal: discountPrice,
    min_days: Math.max(3, num(body.min_days ?? 3, 'Minimum days', { min: 3, integer: true })),
    notice_hours: num(body.notice_hours ?? 48, 'Notice', { min: 0, integer: true }),
    max_per_day: num(body.max_per_day, 'Daily capacity', { min: 1, integer: true, optional: true }),
    delivery_areas: (body.delivery_areas ?? []).map(a => String(a).trim()).filter(Boolean).slice(0, 50),
    is_active: body.is_active !== false,
  };
}

// ── Quoting ──────────────────────────────────────────────────────────────────

const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));

async function bookedCounts(sql, cookIds, start, end) {
  if (!cookIds.length) return new Map();
  const rows = await sql`
    SELECT cook_id, delivery_date, COUNT(*)::int AS n FROM meal_plan_meals
    WHERE cook_id = ANY(${cookIds}::uuid[]) AND delivery_date BETWEEN ${start}::date AND ${end}::date
      AND status IN ('scheduled', 'delivered')
    GROUP BY 1, 2
  `;
  return new Map(rows.map(r => [`${r.cook_id}|${iso(r.delivery_date)}`, r.n]));
}

/** Price a request body against the live plans and bookings. */
async function buildQuote(sql, body, { now = new Date() } = {}) {
  const segments = Array.isArray(body.segments) ? body.segments : [];
  if (!segments.length) throw new QuoteError('Choose at least one vendor');
  if (segments.length > 31) throw new QuoteError('Too many vendors in one plan');
  const ids = [...new Set(segments.map(s => s.plan_id))];
  const plans = await sql`SELECT * FROM cook_meal_plans WHERE id = ANY(${ids}::uuid[])`;
  const byId = new Map(plans.map(p => [p.id, p]));
  const missing = ids.find(id => !byId.has(id));
  if (missing) throw new QuoteError('One of the chosen vendor plans no longer exists');
  const booked = await bookedCounts(sql, [...new Set(plans.map(p => p.cook_id))], body.start_date, body.end_date);
  return quotePlan({
    startDate: body.start_date,
    endDate: body.end_date,
    now,
    bookedMeals: (cookId, date) => booked.get(`${cookId}|${date}`) ?? 0,
    segments: segments.map(s => ({ plan: byId.get(s.plan_id), startDate: s.start_date, endDate: s.end_date, slots: s.slots })),
  });
}

// ── Buying ───────────────────────────────────────────────────────────────────

/**
 * Buy a plan: re-price on the server, verify the payment covers the total,
 * then (under a per-vendor lock, re-checking capacity) spend the payment once
 * and book every meal.
 *   card:   tx_ref is a gateway charge (claim purpose 'meal_plan')
 *   wallet: tx_ref is a /wallet/pay debit (claim purpose 'wallet_order')
 */
async function purchasePlan(sql, { userId, body, now = new Date(), verify }) {
  const txRef = body.tx_ref;
  if (!txRef) throw new PaymentError(400, 'A payment (tx_ref) is required');
  for (const f of ['recipient_name', 'recipient_phone', 'recipient_address']) {
    if (!String(body[f] ?? '').trim()) throw new QuoteError(`${f.replace('_', ' ')} is required`);
  }
  const existing = await sql`SELECT * FROM meal_plan_orders WHERE tx_ref = ${txRef} AND buyer_id = ${userId}`;
  if (existing.length) return { order: existing[0], already_applied: true };

  const quote = await buildQuote(sql, body, { now });
  const isWallet = body.payment_method === 'wallet';
  const paidMinor = isWallet ? 0
    : (await verifyPayment({ reference: txRef, userId, currency: quote.currency, amountMinor: quote.total_minor }, verify ? { verify } : {})).paidMinor;

  const order = await sql.begin(async sql => {
    // Serialise bookings per vendor so two buyers can't both take the last slot.
    for (const cookId of [...new Set(quote.segments.map(s => s.cook_id))].sort()) {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'meal_plan:' + cookId}))`;
    }
    const fresh = await buildQuote(sql, body, { now }); // capacity re-checked under the lock
    if (fresh.total_minor !== quote.total_minor) throw new PaymentError(409, 'The plan\'s price changed while paying. Please review it again.');

    await consumeClaim(sql, isWallet
      ? { reference: txRef, purpose: 'wallet_order', userId, currency: quote.currency, paidMinor: 0, useMinor: quote.total_minor }
      : { reference: txRef, purpose: 'meal_plan', userId, currency: quote.currency, paidMinor, useMinor: paidMinor });

    const [o] = await sql`
      INSERT INTO meal_plan_orders (
        buyer_id, is_gift, recipient_name, recipient_phone, recipient_address, preferences,
        start_date, end_date, currency_code, meals_count,
        subtotal_minor, delivery_fee_minor, platform_fee_minor, total_minor, tx_ref, payment_method
      ) VALUES (
        ${userId}, ${!!body.is_gift}, ${String(body.recipient_name).trim()}, ${String(body.recipient_phone).trim()},
        ${String(body.recipient_address).trim()}, ${body.preferences ? String(body.preferences).slice(0, 1000) : null},
        ${quote.start_date}, ${quote.end_date}, ${quote.currency}, ${quote.meals_count},
        ${quote.subtotal_minor}, ${quote.delivery_fee_minor}, ${quote.platform_fee_minor}, ${quote.total_minor},
        ${txRef}, ${isWallet ? 'wallet' : 'card'}
      )
      RETURNING *
    `;
    for (const s of quote.segments) {
      const [seg] = await sql`
        INSERT INTO meal_plan_segments (order_id, cook_plan_id, cook_id, start_date, end_date, slots,
          meals_count, price_per_meal_minor, subtotal_minor, delivery_fee_minor)
        VALUES (${o.id}, ${s.plan_id}, ${s.cook_id}, ${s.start_date}, ${s.end_date}, ${s.slots},
          ${s.meals_count}, ${s.price_per_meal_minor}, ${s.subtotal_minor}, ${s.delivery_fee_minor})
        RETURNING id
      `;
      const meals = quote.meals.filter(m => m.plan_id === s.plan_id && m.date >= s.start_date && m.date <= s.end_date);
      for (const m of meals) {
        await sql`
          INSERT INTO meal_plan_meals (order_id, segment_id, cook_id, delivery_date, slot, price_minor, payout_minor, currency_code)
          VALUES (${o.id}, ${seg.id}, ${s.cook_id}, ${m.date}, ${m.slot}, ${m.price_minor}, ${m.payout_minor}, ${quote.currency})
        `;
      }
    }
    return o;
  });
  return { order, quote };
}

// ── Delivery ─────────────────────────────────────────────────────────────────

/**
 * A cook marks one of their meals delivered; it becomes payable 24 hours later
 * (the buyer's window to complain). Only a still-scheduled meal qualifies, so a
 * meal cancelled and refunded can never be paid out as well.
 */
async function markDelivered(sql, { cookId, mealId }) {
  const [meal] = await sql`
    UPDATE meal_plan_meals SET status = 'delivered', delivered_at = NOW(), payout_status = 'pending'
    WHERE id = ${mealId} AND cook_id = ${cookId} AND status = 'scheduled'
    RETURNING *
  `;
  return meal ?? null;
}

// ── Cancelling ───────────────────────────────────────────────────────────────

/**
 * The buyer cancels: every scheduled meal outside its vendor's notice window is
 * cancelled and refunded (meal + its delivery fee + its share of the platform
 * fee). Meals inside the window still arrive. The refund goes back to the FOODS
 * wallet when it can hold the currency, otherwise to the original card.
 */
async function cancelPlan(sql, { userId, orderId, now = new Date() }) {
  return sql.begin(async sql => {
    const [order] = await sql`SELECT * FROM meal_plan_orders WHERE id = ${orderId} AND buyer_id = ${userId} FOR UPDATE`;
    if (!order) throw new PaymentError(404, 'Plan not found');
    if (order.status !== 'active') throw new PaymentError(409, 'This plan is not active');

    const meals = await sql`
      SELECT m.id, m.delivery_date, m.status, m.price_minor, m.payout_minor, p.notice_hours
      FROM meal_plan_meals m
      JOIN meal_plan_segments s ON s.id = m.segment_id
      JOIN cook_meal_plans p ON p.id = s.cook_plan_id
      WHERE m.order_id = ${order.id}
    `;
    const refundable = refundableMeals(meals.map(m => ({ ...m, delivery_date: iso(m.delivery_date) })), now);
    const refundMinor = refundable.reduce((sum, m) =>
      sum + Number(m.payout_minor) + Math.round(Number(m.price_minor) * PLATFORM_FEE_RATE), 0);
    const keptMeals = meals.filter(m => m.status === 'scheduled').length - refundable.length;

    if (refundable.length) {
      await sql`
        UPDATE meal_plan_meals SET status = 'cancelled', payout_status = 'refunded'
        WHERE id = ANY(${refundable.map(m => m.id)}::uuid[])
      `;
    }
    await sql`
      UPDATE meal_plan_orders SET status = 'cancelled', cancelled_at = NOW(), refunded_minor = ${refundMinor}
      WHERE id = ${order.id}
    `;

    let refundedTo = null;
    if (refundMinor > 0) {
      const currency = order.currency_code;
      const [wallet] = await sql`SELECT balance_minor, currency FROM wallet_balances WHERE customer_id = ${userId}`;
      const walletFits = !wallet || wallet.currency === currency || Number(wallet.balance_minor) === 0;
      if (walletFits) {
        await sql`
          INSERT INTO wallet_balances (customer_id, balance_minor, currency)
          VALUES (${userId}, ${refundMinor}, ${currency})
          ON CONFLICT (customer_id) DO UPDATE
          SET balance_minor = wallet_balances.balance_minor + ${refundMinor}, currency = ${currency}, updated_at = NOW()
        `;
        await sql`
          INSERT INTO wallet_transactions (customer_id, type, amount_minor, description, ref, currency)
          VALUES (${userId}, 'refund', ${refundMinor}, ${'Meal plan cancelled'}, ${`meal-plan-refund:${order.id}`}, ${currency})
        `;
        refundedTo = 'wallet';
      } else {
        const status = await orchestrator.verifyCharge({ reference: order.tx_ref });
        const r = await orchestrator.refund(
          { providerTxId: status.providerTxId, reference: order.tx_ref },
          { amount: fromMinor(refundMinor, currency), currency },
        );
        if (!r.accepted) throw new PaymentError(502, `Refund failed: ${r.failureReason ?? 'payment provider error'}`);
        refundedTo = 'card';
      }
    }
    return {
      refunded_minor: refundMinor, refunded: fromMinor(refundMinor, order.currency_code), currency: order.currency_code,
      refunded_to: refundedTo, meals_cancelled: refundable.length, meals_still_coming: keptMeals,
    };
  });
}

module.exports = { validatePlanInput, buildQuote, purchasePlan, markDelivered, cancelPlan, bookedCounts };
