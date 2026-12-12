// Account deletion: blockers, the request, sign-in during the 30 days, and the
// daily anonymisation, through the real API and database. Local stress
// database only; no provider is contacted:
//   node -r ./scripts/stress/preload.js server.js                 (terminal 1)
//   node -r ./scripts/stress/preload.js scripts/account-deletion-test.js
'use strict';
if (!process.env.DATABASE_URL?.includes('localhost:5544')) throw new Error('run with -r ./scripts/stress/preload.js');
const { sql } = require('../supabase/db');
const jwt = require('jsonwebtoken');
const { anonymiseDueAccounts } = require('../services/accountDeletion');
const BASE = `http://localhost:${process.env.PORT}`;
let n = 0, fails = 0, checks = 0;
const check = (name, ok, d) => { checks++; if (!ok) fails++; console.log(ok ? 'PASS ' : 'FAIL ', name, ok ? '' : JSON.stringify(d ?? null)); };
const call = async (m, p, tok, b) => {
  const headers = { 'content-type': 'application/json', 'x-real-ip': `10.78.0.${++n % 250}` };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const r = await fetch(BASE + p, { method: m, headers, body: b && JSON.stringify(b) });
  return { s: r.status, b: await r.json().catch(() => ({})) };
};
const stamp = () => String(Date.now() * 10 + (n++ % 10)).slice(-8);
const user = async (role, extra = {}) => {
  const phone = '+234604' + stamp();
  const email = extra.email ?? `del${stamp()}@example.test`;
  const [u] = await sql`INSERT INTO users (full_name, phone, email, role, is_active, bio) VALUES ('Ada Test', ${phone}, ${email}, ${role}, true, 'my bio') RETURNING id`;
  return { id: u.id, phone, email, tok: jwt.sign({ userId: u.id }, process.env.JWT_SECRET) };
};

(async () => {
  // ── A customer with an order on its way can't delete ──────────────────────
  const ck = await user('cook');
  const [cook] = await sql`INSERT INTO cook_profiles (user_id, display_name, username, verification_status, currency_code, is_active, is_available, bank_account_number, nin_number, location)
    VALUES (${ck.id}, 'Mama Ada', ${'del' + stamp()}, 'approved', 'NGN', true, true, '0123456789', '12345678901', '12 Allen Ave, Ikeja') RETURNING id`;
  const [item] = await sql`INSERT INTO menu_items (cook_id, title, unit_price, currency_code, mode, is_active, total_slots) VALUES (${cook.id}, 'Jollof', 5000, 'NGN', 'meals', true, 50) RETURNING id`;
  const cu = await user('customer');
  const [open] = await sql`INSERT INTO orders (customer_id, cook_id, menu_item_id, currency_code, order_type, status, quantity, unit_price, subtotal, total_amount, cook_payout, payment_method)
    VALUES (${cu.id}, ${cook.id}, ${item.id}, 'NGN', 'realtime', 'preparing', 1, 5000, 5000, 5000, 4500, 'wallet') RETURNING id`;

  let r = await call('POST', '/api/auth/delete-account', cu.tok, { reason: 't' });
  check('customer with an order on its way is refused', r.s === 409 && r.b.code === 'DELETION_BLOCKED' && /on the way/.test(r.b.error), r);
  r = await call('POST', '/api/auth/delete-account', ck.tok, { reason: 't' });
  check('cook with an open order is refused', r.s === 409 && /open order/.test(r.b.error), r);

  // Delivered but not paid out: the cook would lose the money.
  await sql`UPDATE orders SET status = 'delivered', delivered_at = NOW(), payout_status = 'pending' WHERE id = ${open.id}`;
  r = await call('POST', '/api/auth/delete-account', ck.tok, { reason: 't' });
  check('cook with unpaid earnings is refused', r.s === 409 && /not been paid out/.test(r.b.error), r);

  // ── The customer, order delivered, can delete ─────────────────────────────
  await sql`INSERT INTO push_tokens (user_id, token, platform) VALUES (${cu.id}, ${'ExponentPushToken[' + stamp() + ']'}, 'ios')`;
  await sql`INSERT INTO customer_profiles (user_id, default_address, saved_addresses) VALUES (${cu.id}, '4 Admiralty Way', '[{"a":"x"}]'::jsonb)`;
  await sql`INSERT INTO customer_health_profiles (user_id, conditions) VALUES (${cu.id}, ARRAY['diabetes'])`.catch(e => console.log('  (health profile insert skipped:', e.message, ')'));
  await sql`INSERT INTO social_identities (user_id, provider, provider_id) VALUES (${cu.id}, 'google', ${'g' + stamp()})`;
  await sql`INSERT INTO reviews (order_id, customer_id, cook_id, rating, body) VALUES (${open.id}, ${cu.id}, ${cook.id}, 5, 'Lovely')`;
  r = await call('POST', '/api/auth/delete-account', cu.tok, { reason: 'moving away' });
  check('customer with nothing open can delete', r.s === 200 && /30 days/.test(r.b.message), r);
  let [row] = await sql`SELECT is_active, deletion_requested_at, phone FROM users WHERE id = ${cu.id}`;
  check('the request locks the account and records the date', row.is_active === false && row.deletion_requested_at && row.phone === cu.phone, row);
  const [{ c: tokens }] = await sql`SELECT COUNT(*)::int c FROM push_tokens WHERE user_id = ${cu.id}`;
  check('the request drops push tokens', tokens === 0, { tokens });

  r = await call('GET', '/api/auth/me', cu.tok);
  check('the old token stops working', r.s === 403, r);

  // ── Signing in during the 30 days says why, instead of a dead token ───────
  await sql`DELETE FROM otp_codes WHERE phone = ${cu.phone}`;
  await sql`INSERT INTO otp_codes (phone, code, expires_at) VALUES (${cu.phone}, '123456', NOW() + INTERVAL '5 minutes')`;
  r = await call('POST', '/api/auth/verify-otp', null, { phone: cu.phone, otp: '123456' });
  check('phone sign-in during the grace period explains', r.s === 403 && r.b.code === 'ACCOUNT_PENDING_DELETION' && !r.b.token, r);

  // ── The cook, once paid out, deletes and leaves the feed at once ─────────
  await sql`UPDATE orders SET payout_status = 'paid' WHERE id = ${open.id}`;
  r = await call('POST', '/api/auth/delete-account', ck.tok, { reason: 't' });
  check('cook with nothing owed can delete', r.s === 200, r);
  let [cp] = await sql`SELECT is_active, is_available, is_live FROM cook_profiles WHERE id = ${cook.id}`;
  check('the storefront is hidden at once', cp.is_active === false && cp.is_available === false && cp.is_live === false, cp);

  // ── Not yet 30 days: the daily job leaves them alone ─────────────────────
  let res = await anonymiseDueAccounts(sql);
  [row] = await sql`SELECT phone, anonymised_at FROM users WHERE id = ${cu.id}`;
  check('before 30 days nothing is removed', row.phone === cu.phone && !row.anonymised_at, { row, res });

  // ── 31 days later ─────────────────────────────────────────────────────────
  await sql`UPDATE users SET deletion_requested_at = NOW() - INTERVAL '31 days' WHERE id IN (${cu.id}, ${ck.id})`;
  res = await anonymiseDueAccounts(sql);
  check('the job anonymises both due accounts', res.done >= 2 && !res.failed.length, res);

  [row] = await sql`SELECT * FROM users WHERE id = ${cu.id}`;
  check('user: phone, email, name and bio are gone', row.phone === null && row.email === null && row.full_name === 'Deleted user' && row.bio === null && row.anonymised_at, row);
  const [cprof] = await sql`SELECT default_address, saved_addresses FROM customer_profiles WHERE user_id = ${cu.id}`;
  check('customer addresses are gone', cprof.default_address === null && cprof.saved_addresses === null, cprof);
  const [{ c: ids }] = await sql`SELECT COUNT(*)::int c FROM social_identities WHERE user_id = ${cu.id}`;
  check('social sign-in links are gone', ids === 0, { ids });
  const [{ c: health }] = await sql`SELECT COUNT(*)::int c FROM customer_health_profiles WHERE user_id = ${cu.id}`;
  check('the health profile is gone', health === 0, { health });
  const [{ c: ord }] = await sql`SELECT COUNT(*)::int c FROM orders WHERE id = ${open.id}`;
  check('the order (a money record) is kept', ord === 1, { ord });
  const [{ c: rev }] = await sql`SELECT COUNT(*)::int c FROM reviews WHERE order_id = ${open.id}`;
  check('their review stays, now from "Deleted user"', rev === 1, { rev });

  cp = (await sql`SELECT display_name, bank_account_number, nin_number, location, username FROM cook_profiles WHERE id = ${cook.id}`)[0];
  check('cook: bank, NIN, address and handle are gone', cp.display_name === 'Deleted creator' && cp.bank_account_number === null && cp.nin_number === null && cp.location === null && cp.username === null, cp);

  res = await anonymiseDueAccounts(sql);
  check('a second run has nothing to do', !res.failed.length && !(await sql`SELECT 1 FROM users WHERE id = ${cu.id} AND anonymised_at IS NULL`).length, res);

  // ── The phone and email are free for a new account ────────────────────────
  await sql`DELETE FROM otp_codes WHERE phone = ${cu.phone}`;
  await sql`INSERT INTO otp_codes (phone, code, expires_at) VALUES (${cu.phone}, '654321', NOW() + INTERVAL '5 minutes')`;
  r = await call('POST', '/api/auth/verify-otp', null, { phone: cu.phone, otp: '654321', tos_accepted: true });
  check('the same phone can sign up again as a new account', r.s === 200 && r.b.is_new_user === true && r.b.user?.id !== cu.id, r);

  console.log(`\n${checks - fails}/${checks} passed`);
  await sql.end();
  process.exit(fails ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
