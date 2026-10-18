'use strict';

const { toMinor, fromMinor } = require('../payments/money');

/**
 * Price a meal plan made of back-to-back vendor stints. Pure: no database.
 *
 * The rules (agreed with the owner 2026-10-18):
 *  - Vendors price PER MEAL. A stint costs the meals that vendor delivers in it
 *    (its delivery days × the chosen slots) at that vendor's rate.
 *  - A vendor's long-plan rate applies when the STINT's own meal count reaches
 *    its threshold, never the whole plan's, so mixing vendors can cost more.
 *  - Stints are contiguous: each ends the day before the next begins, and
 *    together they cover the whole period. No overlaps, no holes.
 *  - Each stint is at least max(3, vendor.min_days) days and starts no sooner
 *    than the vendor's notice allows.
 *  - Days a vendor doesn't deliver are allowed but reported as `gaps`.
 *  - One currency per plan. Platform fee 5% of the meals; each meal also carries
 *    its vendor's delivery fee (one drop per meal).
 *  - Capacity: a vendor's max_per_day counts meals already booked that day.
 *
 * Dates are calendar dates 'YYYY-MM-DD'; arithmetic is done in UTC.
 */

const PLATFORM_FEE_RATE = 0.05;
const MIN_STINT_DAYS = 3;
const MAX_PLAN_DAYS = 366;
const SLOTS = ['breakfast', 'lunch', 'dinner'];

class QuoteError extends Error {
  constructor(message, details) { super(message); this.status = 400; this.details = details; }
}

const DAY = 86400000;
const parseDate = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) throw new QuoteError(`Invalid date "${s}" (use YYYY-MM-DD)`);
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw new QuoteError(`Invalid date "${s}"`);
  return d;
};
const fmt = (d) => d.toISOString().slice(0, 10);
const addDays = (d, n) => new Date(d.getTime() + n * DAY);
const daysBetween = (a, b) => Math.round((b.getTime() - a.getTime()) / DAY);

/**
 * @param {object} input
 * @param {string} input.startDate  first day of the plan
 * @param {string} input.endDate    last day of the plan (inclusive)
 * @param {Array<{plan:object, startDate:string, endDate:string, slots:string[]}>} input.segments
 *        plan = a cook_meal_plans row (price_per_meal etc. as numbers or numeric strings)
 * @param {Date}   [input.now]
 * @param {(cookId:string, date:string) => number} [input.bookedMeals] meals already booked
 * @returns {object} the priced plan, all money in minor units plus a major-unit mirror
 */
function quotePlan({ startDate, endDate, segments, now = new Date(), bookedMeals = () => 0 }) {
  const start = parseDate(startDate);
  const end = parseDate(endDate);
  if (end < start) throw new QuoteError('The plan ends before it starts');
  const totalDays = daysBetween(start, end) + 1;
  if (totalDays > MAX_PLAN_DAYS) throw new QuoteError(`A plan can be at most ${MAX_PLAN_DAYS} days`);
  if (!Array.isArray(segments) || !segments.length) throw new QuoteError('Choose at least one vendor');

  const segs = segments
    .map((s, i) => ({ ...s, index: i, start: parseDate(s.startDate), end: parseDate(s.endDate) }))
    .sort((a, b) => a.start - b.start);

  const currency = String(segs[0].plan?.currency_code ?? '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new QuoteError('The vendor plan has no currency');

  // Contiguity: first starts on the plan's first day, each starts the day after
  // the previous ends, last ends on the plan's last day.
  if (fmt(segs[0].start) !== startDate) throw new QuoteError('The first vendor must start on the plan\'s first day');
  if (fmt(segs[segs.length - 1].end) !== endDate) throw new QuoteError('The last vendor must finish on the plan\'s last day');
  for (let i = 1; i < segs.length; i++) {
    const expected = fmt(addDays(segs[i - 1].end, 1));
    if (fmt(segs[i].start) !== expected) {
      throw new QuoteError(fmt(segs[i].start) < expected
        ? `Vendors overlap on ${fmt(segs[i].start)}`
        : `No vendor is chosen for ${expected}`);
    }
  }

  const earliest = fmt(new Date(now.getTime()));
  let subtotalMinor = 0;
  let deliveryMinor = 0;
  let mealsCount = 0;
  const gaps = [];
  const priced = [];

  for (const s of segs) {
    const p = s.plan;
    if (!p || p.is_active === false) throw new QuoteError('That vendor plan is not available');
    if (String(p.currency_code).toUpperCase() !== currency) {
      throw new QuoteError('All vendors in one plan must charge in the same currency');
    }
    if (s.end < s.start) throw new QuoteError(`A stint ends before it starts (${s.startDate})`);
    const days = daysBetween(s.start, s.end) + 1;
    const minDays = Math.max(MIN_STINT_DAYS, Number(p.min_days ?? MIN_STINT_DAYS));
    if (days < minDays) throw new QuoteError(`${p.title ?? 'This vendor'} needs at least ${minDays} days (you chose ${days})`);

    const slots = [...new Set(s.slots ?? [])];
    if (!slots.length) throw new QuoteError('Choose at least one meal for each vendor');
    const offered = new Set(p.slots ?? []);
    const bad = slots.find(x => !SLOTS.includes(x) || !offered.has(x));
    if (bad) throw new QuoteError(`${p.title ?? 'This vendor'} does not offer ${bad}`);

    const deliveryDays = new Set((p.delivery_days ?? []).map(Number));
    const meals = [];
    for (let d = s.start; d <= s.end; d = addDays(d, 1)) {
      const date = fmt(d);
      if (!deliveryDays.has(d.getUTCDay())) { gaps.push({ date, cook_id: p.cook_id, plan_id: p.id }); continue; }
      for (const slot of slots) meals.push({ date, slot });
    }
    if (!meals.length) throw new QuoteError(`${p.title ?? 'This vendor'} doesn't deliver on any day of that stint`);

    // Notice: the stint's first meal can't be sooner than the vendor allows.
    const noticeDate = fmt(new Date(now.getTime() + Number(p.notice_hours ?? 48) * 3600000));
    if (meals[0].date < noticeDate || meals[0].date < earliest) {
      throw new QuoteError(`${p.title ?? 'This vendor'} needs ${Number(p.notice_hours ?? 48)} hours' notice: the earliest first meal is ${noticeDate}`);
    }

    // Capacity, per day, counting what's already booked.
    if (p.max_per_day) {
      const perDay = {};
      for (const m of meals) perDay[m.date] = (perDay[m.date] ?? 0) + 1;
      for (const [date, n] of Object.entries(perDay)) {
        if (bookedMeals(p.cook_id, date) + n > Number(p.max_per_day)) {
          throw new QuoteError(`${p.title ?? 'This vendor'} is fully booked on ${date}`, { date, cook_id: p.cook_id });
        }
      }
    }

    const useDiscount = p.discount_min_meals != null && meals.length >= Number(p.discount_min_meals);
    const rateMinor = toMinor(useDiscount ? p.discount_price_per_meal : p.price_per_meal, currency);
    const dropMinor = toMinor(p.delivery_fee_per_drop ?? 0, currency);
    const segSubtotal = rateMinor * meals.length;
    const segDelivery = dropMinor * meals.length;
    subtotalMinor += segSubtotal;
    deliveryMinor += segDelivery;
    mealsCount += meals.length;
    priced.push({
      plan_id: p.id, cook_id: p.cook_id, title: p.title ?? null,
      start_date: fmt(s.start), end_date: fmt(s.end), days, slots,
      meals_count: meals.length, discount_applied: useDiscount,
      price_per_meal_minor: rateMinor, delivery_fee_per_meal_minor: dropMinor,
      subtotal_minor: segSubtotal, delivery_fee_minor: segDelivery,
      meals,
    });
  }

  const platformFeeMinor = Math.round(subtotalMinor * PLATFORM_FEE_RATE);
  const totalMinor = subtotalMinor + deliveryMinor + platformFeeMinor;
  const major = (m) => fromMinor(m, currency);
  return {
    currency, start_date: startDate, end_date: endDate, days: totalDays,
    meals_count: mealsCount,
    subtotal_minor: subtotalMinor, delivery_fee_minor: deliveryMinor,
    platform_fee_minor: platformFeeMinor, total_minor: totalMinor,
    subtotal: major(subtotalMinor), delivery_fee: major(deliveryMinor),
    platform_fee: major(platformFeeMinor), total: major(totalMinor),
    segments: priced.map(({ meals, ...rest }) => ({
      ...rest, price_per_meal: major(rest.price_per_meal_minor), subtotal: major(rest.subtotal_minor),
    })),
    meals: priced.flatMap(s => s.meals.map(m => ({
      ...m, cook_id: s.cook_id, plan_id: s.plan_id,
      price_minor: s.price_per_meal_minor, payout_minor: s.price_per_meal_minor + s.delivery_fee_per_meal_minor,
    }))),
    gaps,
  };
}

/**
 * Of a plan's undelivered meals, which can still be refunded on cancellation:
 * those outside their vendor's notice window (the cook may have bought food
 * for the rest). meals: [{delivery_date, status, notice_hours}]
 */
function refundableMeals(meals, now = new Date()) {
  return meals.filter(m => m.status === 'scheduled'
    && m.delivery_date >= fmt(new Date(now.getTime() + Number(m.notice_hours ?? 48) * 3600000)));
}

module.exports = { quotePlan, refundableMeals, QuoteError, PLATFORM_FEE_RATE, MIN_STINT_DAYS, SLOTS };
