// Calls every GET route in the API once, as a customer and as a creator with
// real data, against the local stress server, and lists every 5xx with the
// server's error. Finds broken SQL on screens the journeys don't visit.
// Usage: node scripts/stress/sweep.js   (server started with preload.js)
'use strict';
const fs = require('fs');
const path = require('path');
const postgres = require('postgres');
const jwt = require('jsonwebtoken');

const BASE = process.env.STRESS_BASE ?? 'http://localhost:5055';
const SECRET = 'stress-test-secret-not-for-production';
const sql = postgres(process.env.STRESS_DATABASE_URL ?? 'postgres://postgres@localhost:5544/foods_stress', { max: 2, onnotice: () => {} });
const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');

(async () => {
  // A creator with orders, products, a course, a tier and a meal plan; a customer who has ordered from them.
  const [cook] = await sql`
    SELECT cp.id, cp.user_id, cp.username, cp.profile_slug FROM cook_profiles cp
    WHERE EXISTS (SELECT 1 FROM courses c WHERE c.cook_id = cp.id) AND EXISTS (SELECT 1 FROM orders o WHERE o.cook_id = cp.id) LIMIT 1`;
  const [order] = await sql`SELECT id, customer_id, menu_item_id FROM orders WHERE cook_id = ${cook.id} ORDER BY created_at DESC LIMIT 1`;
  const one = async (q) => (await q)[0]?.id ?? '00000000-0000-0000-0000-000000000000';
  const ids = {
    cookId: cook.id, cook_id: cook.id, cookUserId: cook.user_id, userId: order.customer_id, user_id: order.customer_id,
    orderId: order.id, order_id: order.id, itemId: order.menu_item_id, menuItemId: order.menu_item_id,
    courseId: await one(sql`SELECT id FROM courses WHERE cook_id = ${cook.id} LIMIT 1`),
    productId: await one(sql`SELECT id FROM digital_products LIMIT 1`),
    tierId: await one(sql`SELECT id FROM creator_subscription_tiers LIMIT 1`),
    planId: await one(sql`SELECT id FROM cook_meal_plans LIMIT 1`),
    reviewId: await one(sql`SELECT id FROM reviews WHERE cook_id = ${cook.id} LIMIT 1`),
    slug: cook.profile_slug ?? cook.username, username: cook.username, handle: cook.username, code: 'ABC123', q: 'rice',
  };
  const customer = jwt.sign({ userId: order.customer_id }, SECRET, { expiresIn: '1h' });
  const creator = jwt.sign({ userId: cook.user_id }, SECRET, { expiresIn: '1h' });

  // Private-data canaries: every owner-only field of this creator (and its user)
  // gets a value that must never appear in a response to anyone but them.
  const C = 'CANARY7731';
  await sql`UPDATE cook_profiles SET bank_account_number = ${C + 'BANK'}, bank_account_name = ${C + 'ACCTNAME'},
    nin_number = ${C + 'NIN'}, id_doc_url = ${'https://x/' + C + 'IDDOC'}, address_proof_url = ${'https://x/' + C + 'ADDR'},
    social_oauth_data = ${sql.json({ token: C + 'OAUTH' })}, social_verification_code = ${C + 'SVC'},
    flutterwave_subaccount_id = ${C + 'SUBACCT'}, health_credential_number = ${C + 'HCN'}, service_address = ${C + 'SERVICEADDR'},
    latitude = 12.3456789, longitude = 45.6789012, lat = 12.3456789, lng = 45.6789012, is_live = true
    WHERE id = ${cook.id}`;
  // Rank the canary creator first everywhere (feed, discover) and make it searchable.
  await sql`UPDATE cook_profiles SET display_name = 'Kitchen Canarytop' WHERE id = ${cook.id}`;
  await sql`INSERT INTO creator_score_dimensions (cook_id, creator_score) VALUES (${cook.id}, 99)
            ON CONFLICT (cook_id) DO UPDATE SET creator_score = 99`;
  await sql`UPDATE users SET push_token = ${C + 'PUSH'}, email = ${C.toLowerCase() + cook.id.slice(0, 8) + '@x.test'}, password_hash = ${C + 'HASH'} WHERE id = ${cook.user_id}`;
  const stranger = jwt.sign({ userId: (await sql`SELECT id FROM users WHERE phone LIKE '+18%' OFFSET 7 LIMIT 1`)[0].id }, SECRET, { expiresIn: '1h' });
  const leaks = [];

  const mounts = [...server.matchAll(/app\.use\('(\/api\/[^']+)',\s*require\('\.\/routes\/([^']+)'\)/g)].map(m => [m[1], m[2]]);
  const routes = [];
  for (const [mount, file] of mounts) {
    let src; try { src = fs.readFileSync(path.join(__dirname, '../../routes', file.replace(/\.js$/, '') + '.js'), 'utf8'); } catch { continue; }
    for (const m of src.matchAll(/router\.get\(\s*'([^']+)'/g)) routes.push(mount + (m[1] === '/' ? '' : m[1]));
  }
  const fill = (p) => p.replace(/:([A-Za-z_]+)/g, (_, k) => ids[k] ?? ids[k.replace(/Id$/, '_id')] ?? (k.toLowerCase().includes('id') ? order.id : 'test'));

  const bad = [];
  let n = 0;
  for (const r of [...new Set(routes)]) {
    if (r.startsWith('/api/admin') || r.includes('callback') || r.includes('oauth')) continue;
    for (const [who, token] of [['customer', customer], ['creator', creator], ['stranger', stranger], ['anon', null]]) {
      const url = BASE + fill(r) + (r.includes('search') || r.includes('discover') ? '?q=canarytop' : '');
      const headers = { 'x-forwarded-for': `10.250.0.${['customer', 'creator', 'stranger', 'anon'].indexOf(who) + 1}`, ...(token ? { authorization: `Bearer ${token}` } : {}) };
      const res = await fetch(url, { headers }).catch(e => ({ status: 'neterr', text: async () => e.message }));
      n++;
      const text = await res.text();
      if (res.status === 'neterr' || res.status >= 500) bad.push({ route: r, who, status: res.status, body: text.slice(0, 120) });
      // The creator may see their own data; nobody else may.
      if (who !== 'creator') {
        const found = [...new Set([...text.matchAll(/CANARY7731([A-Z]+)/g)].map(m => m[1]))];
        if (text.includes('12.3456789') || text.includes('45.6789012')) found.push('EXACT_COORDS');
        if (found.length) leaks.push({ route: r, who, status: res.status, fields: found.join(',') });
      }
    }
  }
  console.log(`swept ${n} calls over ${new Set(routes).size} GET routes; ${bad.length} server errors; ${leaks.length} private-data leaks`);
  for (const b of bad) console.log(`  ${b.status}  ${b.who.padEnd(8)} ${b.route}  ${b.body}`);
  for (const l of leaks) console.log(`  LEAK ${String(l.status).padEnd(4)} ${l.who.padEnd(8)} ${l.route}  → ${l.fields}`);
  await sql.end();
})().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
