// Unit test for mealPlans/quote.js — vendor meal plans split across vendors.
// Usage: cd backend; node scripts/meal-plan-quote-test.js
const { quotePlan, refundableMeals, QuoteError } = require('../mealPlans/quote');

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: ok ? 'PASS' : 'FAIL', detail });
const err = (fn) => { try { fn(); return null; } catch (e) { return e instanceof QuoteError ? e.message : `UNEXPECTED ${e.message}`; } };

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const plan = (over) => ({
  id: 'p', cook_id: 'c', title: 'Vendor', slots: ['lunch', 'dinner'], price_per_meal: 4000,
  currency_code: 'NGN', delivery_days: EVERY_DAY, delivery_fee_per_drop: 0,
  discount_min_meals: null, discount_price_per_meal: null, min_days: 3, notice_hours: 48,
  max_per_day: null, is_active: true, ...over,
});
const A = plan({ id: 'A', cook_id: 'cA', title: 'A', price_per_meal: 4000, discount_min_meals: 20, discount_price_per_meal: 3600 });
const B = plan({ id: 'B', cook_id: 'cB', title: 'B', price_per_meal: 3500, delivery_days: WEEKDAYS });
const C = plan({ id: 'C', cook_id: 'cC', title: 'C', price_per_meal: 5000 });
const now = new Date('2026-10-20T09:00:00Z');           // Tuesday
const seg = (p, s, e, slots = ['lunch']) => ({ plan: p, startDate: s, endDate: e, slots });

// ── The worked example: A days 1–10, B 11–20 (weekdays), C 21–30, lunch ─────
// 2026-11-02 is a Monday. B's stint (Nov 12 Thu – Nov 21 Sat) has 3 weekend days.
const q = quotePlan({
  startDate: '2026-11-02', endDate: '2026-12-01', now,
  segments: [seg(A, '2026-11-02', '2026-11-11'), seg(B, '2026-11-12', '2026-11-21'), seg(C, '2026-11-22', '2026-12-01')],
});
check('example: 30 days', q.days === 30);
check('example: A 10 meals at full rate (10 < 20, no discount)', q.segments[0].meals_count === 10 && q.segments[0].discount_applied === false && q.segments[0].subtotal === 40000);
check('example: B delivers weekdays only (7 meals) = ₦24,500', q.segments[1].meals_count === 7 && q.segments[1].subtotal === 24500, JSON.stringify(q.segments[1]));
check('example: B weekend days reported as gaps', q.gaps.map(g => g.date).join() === '2026-11-14,2026-11-15,2026-11-21', JSON.stringify(q.gaps));
check('example: C 10 meals = ₦50,000', q.segments[2].meals_count === 10 && q.segments[2].subtotal === 50000);
check('example: subtotal ₦114,500, fee 5% ₦5,725, total ₦120,225', q.subtotal === 114500 && q.platform_fee === 5725 && q.total === 120225, JSON.stringify({ s: q.subtotal, f: q.platform_fee, t: q.total }));
check('example: 27 meals booked, each priced at its vendor', q.meals.length === 27 && q.meals[0].price_minor === 400000 && q.meals[q.meals.length - 1].price_minor === 500000);

const solo = quotePlan({ startDate: '2026-11-02', endDate: '2026-12-01', now, segments: [seg(A, '2026-11-02', '2026-12-01')] });
check('solo A for 30 days earns the long-plan rate: 30 × ₦3,600 = ₦108,000', solo.subtotal === 108000 && solo.segments[0].discount_applied);
check('mixing costs more than A alone (variety has a price)', q.subtotal > solo.subtotal);

// ── Slots, fees and delivery ─────────────────────────────────────────────────
const two = quotePlan({ startDate: '2026-11-02', endDate: '2026-11-04', now, segments: [seg(plan({ delivery_fee_per_drop: 500 }), '2026-11-02', '2026-11-04', ['lunch', 'dinner'])] });
check('two slots a day: 3 days × 2 = 6 meals', two.meals_count === 6);
check('delivery fee per meal: 6 × ₦500 = ₦3,000', two.delivery_fee === 3000);
check('platform fee is on meals only, not delivery', two.platform_fee === Math.round(24000 * 0.05));
check('cook payout per meal = meal + its delivery fee', two.meals[0].payout_minor === 450000);
check('duplicate slots counted once', quotePlan({ startDate: '2026-11-02', endDate: '2026-11-04', now, segments: [seg(A, '2026-11-02', '2026-11-04', ['lunch', 'lunch'])] }).meals_count === 3);

// ── Contiguity ───────────────────────────────────────────────────────────────
check('gap between vendors refused', /No vendor is chosen for 2026-11-12/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-20', now,
  segments: [seg(A, '2026-11-02', '2026-11-11'), seg(C, '2026-11-13', '2026-11-20')] })) ?? ''));
check('overlapping vendors refused', /overlap/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-20', now,
  segments: [seg(A, '2026-11-02', '2026-11-11'), seg(C, '2026-11-10', '2026-11-20')] })) ?? ''));
check('must start on the plan\'s first day', /first vendor/.test(err(() => quotePlan({ startDate: '2026-11-01', endDate: '2026-11-11', now, segments: [seg(A, '2026-11-02', '2026-11-11')] })) ?? ''));
check('must finish on the plan\'s last day', /last vendor/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-12', now, segments: [seg(A, '2026-11-02', '2026-11-11')] })) ?? ''));
check('segments given out of order are sorted', quotePlan({ startDate: '2026-11-02', endDate: '2026-11-21', now,
  segments: [seg(C, '2026-11-12', '2026-11-21'), seg(A, '2026-11-02', '2026-11-11')] }).segments[0].plan_id === 'A');

// ── Vendor rules ─────────────────────────────────────────────────────────────
check('stint shorter than 3 days refused', /at least 3 days/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-03', now, segments: [seg(A, '2026-11-02', '2026-11-03')] })) ?? ''));
check('vendor min_days enforced', /at least 7 days/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-06', now, segments: [seg(plan({ min_days: 7 }), '2026-11-02', '2026-11-06')] })) ?? ''));
check('notice: 48h from Tue 09:00 → Thursday is earliest', !!err(() => quotePlan({ startDate: '2026-10-21', endDate: '2026-10-25', now, segments: [seg(A, '2026-10-21', '2026-10-25')] }))
  && !err(() => quotePlan({ startDate: '2026-10-22', endDate: '2026-10-25', now, segments: [seg(A, '2026-10-22', '2026-10-25')] })));
check('slot the vendor doesn\'t offer refused', /does not offer breakfast/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-04', now, segments: [seg(A, '2026-11-02', '2026-11-04', ['breakfast'])] })) ?? ''));
check('no slot chosen refused', !!err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-04', now, segments: [seg(A, '2026-11-02', '2026-11-04', [])] })));
check('mixed currencies refused', /same currency/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-11', now,
  segments: [seg(A, '2026-11-02', '2026-11-05'), seg(plan({ currency_code: 'GHS' }), '2026-11-06', '2026-11-11')] })) ?? ''));
check('inactive plan refused', !!err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-04', now, segments: [seg(plan({ is_active: false }), '2026-11-02', '2026-11-04')] })));
check('stint where vendor delivers no day refused', !!err(() => quotePlan({ startDate: '2026-11-07', endDate: '2026-11-08', now,
  segments: [seg(plan({ delivery_days: WEEKDAYS, min_days: 3 }), '2026-11-07', '2026-11-08')] })));
check('capacity: fully booked day refused', /fully booked on 2026-11-03/.test(err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-04', now,
  bookedMeals: (cook, date) => (date === '2026-11-03' ? 30 : 0), segments: [seg(plan({ max_per_day: 30 }), '2026-11-02', '2026-11-04')] })) ?? ''));
check('capacity: room left passes', !err(() => quotePlan({ startDate: '2026-11-02', endDate: '2026-11-04', now,
  bookedMeals: () => 29, segments: [seg(plan({ max_per_day: 30 }), '2026-11-02', '2026-11-04')] })));
check('invalid date refused', !!err(() => quotePlan({ startDate: '2026-02-30', endDate: '2026-03-04', now, segments: [seg(A, '2026-02-30', '2026-03-04')] })));
check('plan longer than 366 days refused', !!err(() => quotePlan({ startDate: '2026-11-02', endDate: '2027-11-10', now, segments: [seg(A, '2026-11-02', '2027-11-10')] })));
check('long-plan rate is per stint, at the threshold exactly', quotePlan({ startDate: '2026-11-02', endDate: '2026-11-21', now, segments: [seg(A, '2026-11-02', '2026-11-21')] }).segments[0].discount_applied === true);

// ── Cancellation ─────────────────────────────────────────────────────────────
const meals = [
  { delivery_date: '2026-10-21', status: 'scheduled', notice_hours: 48 },
  { delivery_date: '2026-10-22', status: 'scheduled', notice_hours: 48 },
  { delivery_date: '2026-10-25', status: 'scheduled', notice_hours: 48 },
  { delivery_date: '2026-10-19', status: 'delivered', notice_hours: 48 },
];
const refundable = refundableMeals(meals, now).map(m => m.delivery_date);
check('cancel: meals inside the 48h notice window are not refunded', refundable.join() === '2026-10-22,2026-10-25', refundable.join());

console.log('\n──── MEAL PLAN QUOTE TEST ────');
for (const r of results) console.log(`${r.ok.padEnd(5)} ${r.name}${r.ok === 'FAIL' && r.detail ? ' — ' + r.detail : ''}`);
const fails = results.filter(r => r.ok === 'FAIL').length;
console.log(`\n${results.length} checks, ${fails} failed`);
process.exit(fails ? 1 : 0);
