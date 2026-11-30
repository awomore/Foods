// Refunds, disputes, payout hold, bank changes and invoices, through the real
// API and database. Local stress database only; no provider is contacted:
//   node -r ./scripts/stress/preload.js server.js      (terminal 1)
//   node -r ./scripts/stress/preload.js scripts/money-lifecycle-test.js
'use strict';
if (!process.env.DATABASE_URL?.includes('localhost:5544')) throw new Error('run with -r ./scripts/stress/preload.js');
const { sql } = require('../supabase/db');
const jwt = require('jsonwebtoken');
const { orchestrator } = require('../payments/orchestrator');
const { refundPaidOrder } = require('../payments/orderRefund');
const { resolveDispute } = require('../payments/disputeResolution');
const BASE = `http://localhost:${process.env.PORT}`;
let n = 0, fails = 0, checks = 0;
const check = (name, ok, d) => { checks++; if (!ok) fails++; console.log(ok ? 'PASS ' : 'FAIL ', name, ok ? '' : JSON.stringify(d ?? null)); };
const call = async (m, p, u, b) => {
  const r = await fetch(BASE + p, { method: m, headers: { 'content-type': 'application/json', 'x-real-ip': `10.77.0.${++n % 250}`, authorization: `Bearer ${u.tok}` }, body: b && JSON.stringify(b) });
  return { s: r.status, b: await r.json().catch(() => ({})) };
};
const user = async (role) => {
  const [u] = await sql`INSERT INTO users (full_name, phone, role, is_active) VALUES ('Money test', ${'+234603' + String(Date.now() * 10 + n++ % 10).slice(-8)}, ${role}, true) RETURNING id`;
  return { id: u.id, tok: jwt.sign({ userId: u.id }, process.env.JWT_SECRET) };
};
(async () => {
  const admin = await user('admin'), cu = await user('customer'), ck = await user('cook');
  const [cook] = await sql`INSERT INTO cook_profiles (user_id, display_name, username, verification_status, currency_code, is_active) VALUES (${ck.id}, 'Money', ${'mny' + Date.now()}, 'approved', 'NGN', true) RETURNING id`;
  const [item] = await sql`INSERT INTO menu_items (cook_id, title, unit_price, currency_code, mode, is_active, total_slots) VALUES (${cook.id}, 'D', 5000, 'NGN', 'meals', true, 50) RETURNING id`;
  // delivered 1 hour ago unless told otherwise
  const order = async (o = {}) => (await sql`
    INSERT INTO orders (customer_id, cook_id, menu_item_id, currency_code, order_type, status, quantity, unit_price, subtotal, total_amount, cook_payout,
      total_amount_minor, cook_payout_minor, payment_method, flutterwave_tx_ref, flutterwave_tx_id, delivered_at, dispute_window_closes_at, payout_status)
    VALUES (${cu.id}, ${cook.id}, ${item.id}, 'NGN', 'realtime', ${o.status ?? 'delivered'}, 1, 5000, 5000, 5000, 4000, 500000, 400000, ${o.method ?? 'card'},
      ${'mt-' + Date.now() + n++}, ${String(n)}, NOW() - ${(o.hours ?? 1) + ' hours'}::interval, ${o.noWindow ? null : sql`NOW() - ${(o.hours ?? 1) + ' hours'}::interval + interval '24 hours'`}, ${o.payout ?? 'pending'})
    RETURNING id`)[0].id;
  const row = async id => (await sql`SELECT * FROM orders WHERE id = ${id}`)[0];
  const balance = async () => (await call('GET', '/api/earnings', ck)).b.pending_payout;
  const wallet = async () => Number((await sql`SELECT balance_minor FROM wallet_balances WHERE customer_id = ${cu.id}`)[0]?.balance_minor ?? 0);
  const told = async (u) => { await new Promise(r => setTimeout(r, 500)); return (await sql`SELECT count(*)::int n FROM notifications WHERE user_id = ${u.id}`)[0].n; };
  const dispute = async id => (await call('POST', '/api/disputes', cu, { order_id: id, type: 'other', reason: 'bad' })).b.dispute?.id;
  const resolve = (d, t, a) => call('PATCH', `/api/admin/disputes/${d}/resolve`, admin, { resolution: 'Decided', resolution_type: t, refund_amount: a });
  let o, d, r;

  // payout hold
  o = await order(); check('hold: delivered 1 h ago is not payable', await balance() === 0, await balance());
  const o25 = await order({ hours: 25 }); check('hold: delivered 25 h ago is payable', await balance() === 4000, await balance());
  const oc = await order({ hours: 25, status: 'completed' }); check('hold: a completed order is payable too', await balance() === 8000, await balance());
  const on = await order({ hours: 25, noWindow: true }); check('hold: older order without a stored window is payable after 24 h', await balance() === 12000, await balance());
  await sql`UPDATE orders SET payout_status = 'paid' WHERE id IN ${sql([o25, oc, on])}`;

  // admin refund
  r = await call('POST', `/api/admin/orders/${o}/refund`, admin, { reason: 'x' });
  check('admin refund: works, to the card', r.s === 200 && r.b.refund?.to === 'card' && (await row(o)).status === 'refunded', r);
  r = await call('POST', `/api/admin/orders/${o}/refund`, admin, {}); check('admin refund: second one refused', r.s === 409, r);
  o = await order({ status: 'pending_payment' }); r = await call('POST', `/api/admin/orders/${o}/refund`, admin, {}); check('admin refund: unpaid order refused', r.s === 409, r);
  o = await order({ method: 'wallet' }); let w = await wallet(); await call('POST', `/api/admin/orders/${o}/refund`, admin, {}); check('admin refund: wallet order back in the wallet', await wallet() - w === 500000, await wallet() - w);
  o = await order({ method: 'wallet' }); w = await wallet(); await Promise.all([1, 2, 3, 4, 5].map(() => call('POST', `/api/admin/orders/${o}/refund`, admin, {}))); check('admin refund: five at once pay once', await wallet() - w === 500000, await wallet() - w);
  o = await order({ payout: 'queued' }); r = await call('POST', `/api/admin/orders/${o}/refund`, admin, {}); check('admin refund: refused while the payout is in flight', r.s === 409, r);
  o = await order({ payout: 'paid' }); r = await call('POST', `/api/admin/orders/${o}/refund`, admin, {}); check('admin refund: says the creator was already paid', r.b.refund?.creatorAlreadyPaid === true, r);
  o = await order(); for (const a of [-1, 0, 5001, 'abc']) { r = await call('POST', `/api/admin/orders/${o}/refund`, admin, { amount: a }); check(`admin refund: amount ${a} refused`, r.s >= 400 && (await row(o)).status === 'delivered', r); }
  r = await call('GET', '/api/admin/refunds', admin); check('admin refunds page loads', r.s === 200, r);
  r = await call('POST', `/api/admin/orders/${o}/refund`, cu, {}); check('admin refund: customers cannot call it', r.s === 403, r);

  // disputes
  o = await order({ method: 'wallet' }); d = await dispute(o); w = await wallet(); let t1 = await told(cu), t2 = await told(ck);
  r = await resolve(d, 'full_refund'); check('full refund: money returned', r.s === 200 && await wallet() - w === 500000, r);
  check('full refund: customer told', await told(cu) > t1); check('full refund: creator told', await told(ck) > t2);
  r = await resolve(d, 'full_refund'); check('full refund: cannot be decided twice', r.s === 409 && await wallet() - w === 500000, r);
  o = await order({ method: 'wallet' }); d = await dispute(o); w = await wallet();
  r = await resolve(d, 'partial_refund'); check('partial: amount required', r.s === 400, r);
  r = await resolve(d, 'partial_refund', 5000); check('partial: the whole total is not partial', r.s === 400, r);
  r = await resolve(d, 'partial_refund', 2000); let x = await row(o);
  check('partial: money returned', r.s === 200 && await wallet() - w === 200000, r);
  check('partial: creator payout cut by the same 40%', Number(x.cook_payout) === 2400 && Number(x.cook_payout_minor) === 240000 && x.status === 'delivered', x.cook_payout);
  await sql`UPDATE orders SET dispute_window_closes_at = NOW() - interval '1 hour' WHERE id = ${o}`; check('partial: exactly the rest becomes payable', await balance() === 2400, await balance());
  await sql`UPDATE orders SET payout_status = 'paid' WHERE id = ${o}`;
  r = await call('POST', `/api/admin/orders/${o}/refund`, admin, {}); check('partial: no second refund on top', r.s === 409, r);
  o = await order({ hours: 23 }); d = await dispute(o); await sql`UPDATE orders SET dispute_window_closes_at = NOW() - interval '1 hour' WHERE id = ${o}`;
  check('open dispute: not payable', await balance() === 0, await balance());
  r = await resolve(d, 'no_refund'); check('no refund: creator can be paid', r.s === 200 && await balance() === 4000, r);
  r = await call('POST', '/api/disputes', cu, { order_id: await order({ status: 'pending_payment' }), type: 'other', reason: 'x' }); check('dispute: unpaid order refused', r.s === 409, r);
  r = await call('POST', '/api/disputes', cu, { order_id: await order({ status: 'completed', hours: 30 }), type: 'other', reason: 'x' }); check('dispute: window also applies to completed orders', r.s === 409, r);
  o = await order(); d = await dispute(o); r = await call('PATCH', `/api/disputes/${d}/resolve`, admin, { resolution: 'x', resolution_type: 'full_refund' }); check('the other resolve route refunds too', r.s === 200 && (await row(o)).status === 'refunded', r);

  // failures (called directly, with a failing gateway in this process)
  const fw = orchestrator._connectors.find(c => c.id === 'flutterwave'); const real = fw.refund;
  const same = async (id) => { const y = await row(id); return y.status === 'delivered' && !y.refunded_at && Number(y.cook_payout) === 4000 && y.refund_amount == null; };
  fw.refund = async () => ({ accepted: false, failureReason: 'no' });
  o = await order(); w = await wallet(); r = await refundPaidOrder(sql, o, { amount: 1000 }); check('gateway says no: goes to the wallet', r.to === 'wallet' && await wallet() - w === 100000, r);
  await sql`UPDATE wallet_balances SET currency = 'USD' WHERE customer_id = ${cu.id}`;
  o = await order(); d = await dispute(o); r = await resolveDispute(sql, d, { adminId: admin.id, resolution: 'x', resolution_type: 'partial_refund', refund_amount: 1000 });
  const [dz] = await sql`SELECT status, resolution_type FROM disputes WHERE id = ${d}`;
  check('nothing could move: order and dispute go back as they were', r.status === 502 && await same(o) && dz.status === 'open' && !dz.resolution_type, [r, dz]);
  await sql`UPDATE wallet_balances SET currency = 'NGN' WHERE customer_id = ${cu.id}`;
  fw.refund = async () => { throw new Error('timeout'); };
  o = await order(); w = await wallet(); r = await refundPaidOrder(sql, o, {}); check('gateway timeout: no wallet credit on top, and no retry', r.unknown && await wallet() === w && (await refundPaidOrder(sql, o, {})).status === 409, r);
  fw.refund = real;
  await sql`UPDATE disputes SET status = 'closed' WHERE cook_id = ${cook.id}`;

  // ledger
  const bad = await sql`SELECT ref FROM ledger_entries WHERE created_at > NOW() - interval '5 minutes' GROUP BY ref HAVING SUM(CASE direction WHEN 'debit' THEN amount_minor ELSE -amount_minor END) <> 0`;
  check('ledger: every posting balances', bad.length === 0, bad);
  const ledger = require('../payments/ledger');
  o = await order({ method: 'wallet' });
  await sql.begin(async s => {
    const g = await ledger.ensureAccount(s, { ownerType: 'platform', accountType: 'gateway_clearing', currency: 'NGN' }), e = await ledger.ensureAccount(s, { ownerType: 'cook', ownerId: cook.id, accountType: 'escrow', currency: 'NGN' }), v = await ledger.ensureAccount(s, { ownerType: 'platform', accountType: 'revenue', currency: 'NGN' });
    await ledger.post(s, { transactionId: require('crypto').randomUUID(), currency: 'NGN', entryType: 'order_capture', description: 't', ref: `order-capture:${o}`, legs: [{ accountId: g, direction: 'debit', amount_minor: 500000 }, { accountId: e, direction: 'credit', amount_minor: 400000 }, { accountId: v, direction: 'credit', amount_minor: 100000 }] });
  });
  await refundPaidOrder(sql, o, { amount: 2000 });
  const legs = await sql`SELECT direction, amount_minor FROM ledger_entries WHERE ref = ${'order-partial-refund:' + o}`;
  check('ledger: partial refund posted, 160000 creator + 40000 platform', legs.map(l => l.direction + l.amount_minor).sort().join() === 'credit200000,debit160000,debit40000', legs);

  // bank
  const bank = async () => (await sql`SELECT bank_verified, bank_account_name FROM cook_profiles WHERE id = ${cook.id}`)[0];
  const set = () => sql`UPDATE cook_profiles SET bank_account_number = '0123456789', bank_code = '058', bank_verified = true WHERE id = ${cook.id}`;
  const [me] = await sql`SELECT username, display_name FROM cook_profiles WHERE id = ${cook.id}`;
  await set(); await call('POST', '/api/cooks/onboard', ck, { ...me, bank_account_number: '9999999999', bank_code: '058' }); check('bank: new account via onboarding clears verified', !(await bank()).bank_verified);
  await set(); await call('PATCH', `/api/cooks/${cook.id}`, ck, { bank_code: '044' }); check('bank: new bank via profile clears verified', !(await bank()).bank_verified);
  await set(); await call('PATCH', `/api/cooks/${cook.id}`, ck, { bio: 'x', bank_account_number: '0123456789' }); check('bank: an unrelated edit keeps it', (await bank()).bank_verified);
  await sql`UPDATE cook_profiles SET bank_verified = false, bank_account_name = 'Typed' WHERE id = ${cook.id}`;
  r = await call('POST', '/api/earnings/payout', ck, {}); check('bank: payout re-checks the saved account (lookup unreachable here → no payout)', [503, 403].includes(r.s) && !(await sql`SELECT 1 FROM payouts WHERE cook_id = ${cook.id}`).length, r);
  // two refunds racing a payout: the payout total must equal what it queued
  await set(); await sql`UPDATE orders SET payout_status = 'paid' WHERE cook_id = ${cook.id}`;
  for (let i = 0; i < 5; i++) {
    await sql`UPDATE orders SET payout_status = 'paid' WHERE cook_id = ${cook.id}`; await sql`UPDATE payouts SET status = 'completed' WHERE cook_id = ${cook.id}`;
    const ids = await Promise.all([1, 2, 3].map(() => order({ hours: 30, method: 'wallet' })));
    const [p] = await Promise.all([call('POST', '/api/earnings/payout', ck, {}), ...ids.slice(0, 2).map(i2 => call('POST', `/api/admin/orders/${i2}/refund`, admin, { amount: 2500 }))]);
    const [s] = await sql`SELECT COALESCE(SUM(cook_payout), 0) t FROM orders WHERE payout_batch_id = ${p.b.payout?.id ?? null}`;
    check(`race ${i + 1}: payout equals the orders in it`, p.s === 201 && Number(p.b.payout.amount) === Number(s.t), [p, s]);
  }

  // invoices
  const inv = async (status) => (await sql`INSERT INTO invoices (invoice_number, cook_id, customer_id, line_items, subtotal, total, currency, status) VALUES (${'MT-' + Date.now() + n++}, ${cook.id}, ${cu.id}, '[]'::jsonb, 100, 100, 'NGN', ${status}) RETURNING id`)[0].id;
  let i = await inv('sent'); r = await call('PATCH', `/api/invoices/${i}/paid`, cu, { paid_amount: 100 }); check('invoice: customer cannot mark it paid', r.s === 403, r);
  r = await call('PATCH', `/api/invoices/${i}/paid`, ck, { paid_amount: 40 }); check('invoice: creator records part payment', r.b.invoice?.status === 'partial', r);
  r = await call('PATCH', `/api/invoices/${i}/paid`, ck, {}); check('invoice: creator marks it paid', r.b.invoice?.status === 'paid', r);
  i = await inv('draft'); r = await call('PATCH', `/api/invoices/${i}/paid`, ck, {}); check('invoice: a draft cannot be paid', r.s === 409, r);
  console.log(`\n${checks} checks, ${fails} failed`); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
