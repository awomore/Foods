// Seeds the LOCAL stress database with a background world for the testers to
// use: creators in every country the app supports, with menus, recipe books,
// courses, memberships and meal plans, plus a history of past orders, reviews
// and follows so queries run against realistically sized tables.
// The 100,000 testers themselves are NOT seeded: they sign up through the API.
// Usage: node scripts/stress/seed.js   (refuses any non-local database)
'use strict';
const postgres = require('postgres');
const { CALLING_CODES } = require('../../utils/currency');

const URL = process.env.STRESS_DATABASE_URL ?? 'postgres://postgres@localhost:5544/foods_stress';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(URL)) throw new Error('seed: database must be local');
const sql = postgres(URL, { max: 4, onnotice: () => {} });

const COOKS_PER_COUNTRY = Number(process.env.COOKS_PER_COUNTRY ?? 22);
const ITEMS_PER_COOK = 8;
const BACKGROUND_CUSTOMERS = Number(process.env.BACKGROUND_CUSTOMERS ?? 20000);
const HISTORY_ORDERS = Number(process.env.HISTORY_ORDERS ?? 200000);

// Rough units per US dollar, so prices look like real prices in each currency.
const PER_USD = { NGN: 1500, KES: 130, GHS: 15, ZAR: 18, EGP: 48, TZS: 2600, UGX: 3700, RWF: 1350, ETB: 120, ZMW: 26,
  MWK: 1700, XOF: 600, XAF: 600, INR: 83, PKR: 280, BDT: 117, IDR: 16000, VND: 25000, KRW: 1350, JPY: 150,
  PHP: 57, THB: 36, CNY: 7, RUB: 92, TRY: 32, UAH: 41, BRL: 5, MXN: 17, COP: 4000, CLP: 950, ARS: 900, LKR: 300,
  NPR: 133, MMK: 2100, KHR: 4100, LAK: 21000, IRR: 42000, IQD: 1300, SLL: 22000, GNF: 8600, CDF: 2800, AOA: 830,
  MZN: 64, LRD: 190, GMD: 68, MUR: 46, SCR: 14, NAD: 18, BWP: 13.6, BIF: 2900, DJF: 178, KMF: 450, PYG: 7300, ISK: 138 };
const fx = (c) => PER_USD[c] ?? 1;
const round = (v, c) => (['JPY', 'KRW', 'VND', 'UGX', 'RWF', 'XOF', 'XAF', 'CLP', 'PYG', 'GNF', 'BIF', 'KMF', 'DJF', 'ISK', 'VUV', 'XPF'].includes(c) ? Math.round(v) : Math.round(v * 100) / 100);

(async () => {
  const t0 = Date.now();
  const countries = CALLING_CODES.map(([cc, cur], i) => ({ cc: cc.slice(1), cur, i, lat: -35 + ((i * 37) % 95), lng: -120 + ((i * 53) % 260) }));
  console.log(`seeding ${countries.length} countries × ${COOKS_PER_COUNTRY} creators`);

  for (const c of countries) await sql.begin(async sql => {
    // Creators: phone = calling code + 9 + 8-digit serial (never collides with tester phones, which use 7).
    const cooks = await sql`
      WITH u AS (
        INSERT INTO users (full_name, phone, role, is_active, tos_accepted_at)
        SELECT 'Creator ' || ${c.cc} || '-' || g, '+' || ${c.cc} || '9' || lpad(g::text, 8, '0'), 'cook', true, NOW()
        FROM generate_series(1, ${COOKS_PER_COUNTRY}) g
        RETURNING id, phone
      )
      INSERT INTO cook_profiles (user_id, display_name, username, verification_status, is_live, is_active, is_available,
                                 currency_code, latitude, longitude, lat, lng, location, average_rating, total_orders,
                                 bank_name, bank_code, bank_account_number, bank_account_name, bank_verified, creator_types, is_accepting_tips)
      SELECT u.id, 'Kitchen ' || right(u.phone, 6), 'k' || ${c.cc} || '_' || right(u.phone, 6), 'approved', true, true, true,
             ${c.cur}, ${c.lat} + random(), ${c.lng} + random(), ${c.lat} + random(), ${c.lng} + random(), 'City ' || ${c.cc},
             round((3.5 + random() * 1.5)::numeric, 2), (random() * 400)::int,
             'Test Bank', '000', '0000000000', 'Stress Test', true, ARRAY['home_cook'], true
      FROM u RETURNING id`;
    const ids = cooks.map(r => r.id);
    const p = (usd) => round(usd * fx(c.cur), c.cur);

    // Menus: active, plenty of slots so testers never sell a dish out.
    await sql`
      INSERT INTO menu_items (cook_id, title, description, cuisine_type, photos, unit_price, currency_code, mode,
                              is_active, is_today, total_slots, realtime_available, realtime_slots, allergens, dietary_labels)
      SELECT cid, 'Dish ' || n || ' from ' || ${c.cc}, 'A stress-test dish', (ARRAY['local','grill','stew','rice','vegan','pastry'])[1 + n % 6],
             ARRAY['https://res.cloudinary.com/demo/image/upload/sample.jpg'],
             ${p(4)}::numeric + n * ${p(1.5)}::numeric, ${c.cur}, 'meals', true, true, 1000000, (n % 2 = 0), 1000000,
             CASE WHEN n % 4 = 0 THEN ARRAY['peanuts'] ELSE ARRAY[]::text[] END, ARRAY[]::text[]
      FROM unnest(${ids}::uuid[]) cid, generate_series(1, ${ITEMS_PER_COOK}) n`;

    // Digital: a recipe book for every 3rd creator, a course for every 4th, a membership for every 4th.
    await sql`
      INSERT INTO digital_products (cook_id, type, title, file_url, price, currency_code, currency, is_published)
      SELECT cid, 'recipe_book', 'Recipe book ' || ord, 'https://example.com/book.pdf', ${p(6)}::numeric, ${c.cur}, ${c.cur}, true
      FROM unnest(${ids}::uuid[]) WITH ORDINALITY t(cid, ord) WHERE ord % 3 = 0`;
    await sql`
      INSERT INTO courses (cook_id, title, price, currency_code, currency, is_free, is_published, lessons, lesson_count)
      SELECT cid, 'Course ' || ord, ${p(15)}::numeric, ${c.cur}, ${c.cur}, false, true,
             '[{"title":"Intro","video_url":"https://example.com/v.mp4","is_free_preview":true},{"title":"Main","video_url":"https://example.com/v2.mp4"}]'::jsonb, 2
      FROM unnest(${ids}::uuid[]) WITH ORDINALITY t(cid, ord) WHERE ord % 4 = 1`;
    await sql`
      INSERT INTO creator_subscription_tiers (cook_id, name, price, billing_period, benefits)
      SELECT cid, 'Members', ${p(5)}::numeric, 'monthly', ARRAY['Weekly recipe']
      FROM unnest(${ids}::uuid[]) WITH ORDINALITY t(cid, ord) WHERE ord % 4 = 2`;
    await sql`
      INSERT INTO cook_meal_plans (cook_id, title, slots, price_per_meal, currency_code, delivery_days, delivery_fee_per_drop,
                                   min_days, notice_hours, max_per_day)
      SELECT cid, 'Weekly plan', ARRAY['lunch','dinner'], ${p(5)}::numeric, ${c.cur}, ARRAY[0,1,2,3,4,5,6], 0, 3, 24, 100000
      FROM unnest(${ids}::uuid[]) WITH ORDINALITY t(cid, ord) WHERE ord % 5 = 3`;
  });
  console.log(`creators done in ${((Date.now() - t0) / 1000).toFixed(0)}s`);

  // Background customers (not testers): phones with a 8 marker.
  await sql`
    INSERT INTO users (full_name, phone, role, is_active, tos_accepted_at)
    SELECT 'Past customer ' || g, '+1' || '8' || lpad(g::text, 9, '0'), 'customer', true, NOW()
    FROM generate_series(1, ${BACKGROUND_CUSTOMERS}) g`;
  await sql`INSERT INTO customer_profiles (user_id) SELECT id FROM users WHERE phone LIKE '+18%'`;

  // History: delivered orders, reviews of half of them, follows.
  await sql`
    WITH cust AS (SELECT array_agg(id) a FROM users WHERE phone LIKE '+18%'),
         items AS (SELECT array_agg(id) ids FROM menu_items),
         pick AS (
           SELECT (SELECT a FROM cust)[1 + floor(random() * ${BACKGROUND_CUSTOMERS})::int] AS customer_id,
                  (SELECT ids FROM items)[1 + floor(random() * (SELECT cardinality(ids) FROM items))::int] AS item_id,
                  NOW() - random() * INTERVAL '180 days' AS at
           FROM generate_series(1, ${HISTORY_ORDERS}))
    INSERT INTO orders (customer_id, cook_id, menu_item_id, currency_code, order_type, status, quantity, unit_price, subtotal,
                        platform_fee, total_amount, cook_payout, payment_method, payout_status, created_at, delivered_at,
                        unit_price_minor, subtotal_minor, platform_fee_minor, total_amount_minor, cook_payout_minor)
    SELECT p.customer_id, mi.cook_id, mi.id, mi.currency_code, 'preorder', 'delivered', 1, mi.unit_price, mi.unit_price,
           round(mi.unit_price * 0.0375, 2), round(mi.unit_price * 1.0375, 2), round(mi.unit_price * 0.9625, 2), 'card', 'paid', p.at, p.at,
           (mi.unit_price * 100)::bigint, (mi.unit_price * 100)::bigint, (mi.unit_price * 3.75)::bigint, (mi.unit_price * 103.75)::bigint, (mi.unit_price * 96.25)::bigint
    FROM pick p JOIN menu_items mi ON mi.id = p.item_id`;
  await sql`
    INSERT INTO reviews (order_id, customer_id, cook_id, rating, body, created_at)
    SELECT id, customer_id, cook_id, 3 + floor(random() * 3)::int, 'Lovely', created_at
    FROM orders WHERE random() < 0.4`;
  await sql`
    INSERT INTO follows (customer_id, cook_id)
    SELECT DISTINCT customer_id, cook_id FROM orders WHERE random() < 0.6
    ON CONFLICT DO NOTHING`;
  await sql`ANALYZE`;

  const [n] = await sql`SELECT (SELECT COUNT(*) FROM users)::int users, (SELECT COUNT(*) FROM cook_profiles)::int cooks,
    (SELECT COUNT(*) FROM menu_items)::int items, (SELECT COUNT(*) FROM orders)::int orders, (SELECT COUNT(*) FROM reviews)::int reviews,
    (SELECT COUNT(*) FROM follows)::int follows, (SELECT COUNT(*) FROM digital_products)::int books, (SELECT COUNT(*) FROM courses)::int courses,
    (SELECT COUNT(*) FROM creator_subscription_tiers)::int tiers, (SELECT COUNT(*) FROM cook_meal_plans)::int meal_plans`;
  console.log('seeded', JSON.stringify(n), `in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  await sql.end();
})().catch(async (e) => { console.error('seed failed:', e.message); await sql.end(); process.exit(1); });
