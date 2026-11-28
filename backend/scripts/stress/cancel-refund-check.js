// Cancelling a paid order gives the customer their money back, once.
// Run with the isolation preload, against the local stress server:
//   node -r ./scripts/stress/preload.js scripts/stress/cancel-refund-check.js
// Places real orders through the API (card and wallet), cancels them every way
// the app can (customer, cook, cook-went-dark, real-time timeout), and checks
// the refund: amount, where it went, that it happens once, and that an unpaid
// order is not "refunded" money that never arrived.
'use strict';
if (!process.env.DATABASE_URL?.includes('localhost:5544')) throw new Error('run with -r ./scripts/stress/preload.js');
const jwt = require('jsonwebtoken');
const { sql } = require('../../supabase/db');
const { cancelWentDarkOrders, cancelUnconfirmedRealtime } = require('../../services/orderTimeouts');

const BASE = process.env.STRESS_BASE ?? 'http://localhost:5055', SECRET = process.env.JWT_SECRET;
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: ok ? 'PASS' : 'FAIL', detail });
const H = (t, ip) => ({ 'content-type': 'application/json', authorization: `Bearer ${t}`, 'x-forwarded-for': ip });
const api = async (method, path, tok, body, ip = '10.252.0.1') => {
  const r = await fetch(BASE + path, { method, headers: H(tok, ip), body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

(async () => {
  const [item] = await sql`SELECT mi.id, mi.unit_price, cp.user_id AS cook_user FROM menu_items mi JOIN cook_profiles cp ON cp.id = mi.cook_id
                           WHERE cp.currency_code = 'NGN' AND mi.is_active AND mi.realtime_available LIMIT 1`;
  const cook = jwt.sign({ userId: item.cook_user }, SECRET);
  const total = Math.round(Number(item.unit_price) * 1.0375 * 100) / 100;
  let n = 0;
  const customer = async () => {
    const [u] = await sql`INSERT INTO users (full_name, phone, role, is_active) VALUES ('Refund check', ${'+234601' + String(Date.now() + n++).slice(-7)}, 'customer', true) RETURNING id`;
    await sql`INSERT INTO customer_profiles (user_id) VALUES (${u.id})`;
    return { id: u.id, tok: jwt.sign({ userId: u.id }, SECRET) };
  };
  const cardOrder = async (c) => {
    const init = await api('POST', '/api/payments/initiate', c.tok, { amount: total, currency: 'NGN', redirect_url: 'x://y' });
    const placed = await api('POST', '/api/orders', c.tok, { items: [{ menu_item_id: item.id, quantity: 1 }], payment_tx_ref: init.body.tx_ref, payment_method: 'card', delivery_address: 'PICKUP', allergen_acknowledged: true });
    return placed.body.orders[0];
  };
  const walletBalance = async (c) => Number((await sql`SELECT COALESCE(balance_minor, 0) b FROM wallet_balances WHERE customer_id = ${c.id}`)[0]?.b ?? 0);
  const row = async (id) => (await sql`SELECT status, refund_amount_minor, refunded_at, total_amount_minor FROM orders WHERE id = ${id}`)[0];

  // 1. Customer cancels a paid card order → refunded to the card.
  {
    const c = await customer(); const o = await cardOrder(c);
    const r = await api('POST', `/api/orders/${o.id}/cancel`, c.tok, {});
    const after = await row(o.id);
    check('customer cancel: refunded, full amount', r.status === 200 && after.status === 'refunded' && Number(after.refund_amount_minor) === Number(after.total_amount_minor),
      `${r.status} ${after.status} ${after.refund_amount_minor}/${after.total_amount_minor}`);
    check('customer cancel: went back to the card', r.body.refund?.to === 'card', JSON.stringify(r.body.refund));
    const again = await api('POST', `/api/orders/${o.id}/refund`, cook, {});
    check('cook "refund" afterwards: refused, no second refund', again.status === 409, String(again.status));
  }
  // 2. Cook cancels an accepted order → refunded.
  {
    const c = await customer(); const o = await cardOrder(c);
    await api('PATCH', `/api/orders/${o.id}/status`, cook, { status: 'accepted', prep_time_minutes: 30 });
    const r = await api('PATCH', `/api/orders/${o.id}/status`, cook, { status: 'cancelled' });
    const after = await row(o.id);
    check('cook cancel: refunded', r.status === 200 && after.status === 'refunded' && r.body.refund?.refunded === true, `${r.status} ${after.status}`);
  }
  // 3. Wallet-paid order cancelled → back in the wallet.
  {
    const c = await customer();
    const init = await api('POST', '/api/payments/initiate', c.tok, { amount: total * 2, currency: 'NGN', redirect_url: 'x://y' });
    await api('POST', '/api/wallet/topup', c.tok, { amount: total * 2, tx_ref: init.body.tx_ref, currency: 'NGN' });
    const pay = await api('POST', '/api/wallet/pay', c.tok, { amount: total, currency: 'NGN' });
    const placed = await api('POST', '/api/orders', c.tok, { items: [{ menu_item_id: item.id, quantity: 1 }], payment_tx_ref: pay.body.wallet_tx_ref, payment_method: 'wallet', delivery_address: 'PICKUP', allergen_acknowledged: true });
    const o = placed.body.orders[0];
    const before = await walletBalance(c);
    const r = await api('POST', `/api/orders/${o.id}/cancel`, c.tok, {});
    const gained = (await walletBalance(c)) - before;
    check('wallet order cancel: amount back in the wallet', r.body.refund?.to === 'wallet' && gained === Number((await row(o.id)).total_amount_minor), `+${gained} minor`);
  }
  // 4. Unpaid order (pending_payment) cancelled → nothing refunded.
  {
    const c = await customer();
    const placed = await api('POST', '/api/orders', c.tok, { items: [{ menu_item_id: item.id, quantity: 1 }], payment_tx_ref: `NEVER-PAID-${Date.now()}`, payment_method: 'card', delivery_address: 'PICKUP', allergen_acknowledged: true });
    const o = placed.body.orders?.[0];
    if (o) {
      const r = await api('POST', `/api/orders/${o.id}/cancel`, c.tok, {});
      const after = await row(o.id);
      check('unpaid order cancel: cancelled, NOT refunded', after.status === 'cancelled' && !after.refunded_at && (await walletBalance(c)) === 0, `${after.status} ${JSON.stringify(r.body.refund)}`);
      const cookTry = await api('POST', `/api/orders/${o.id}/refund`, cook, {});
      check('unpaid order: cook "refund" refused', cookTry.status === 400, String(cookTry.status));
    } else check('unpaid order cancel: order placed', false, JSON.stringify(placed.body).slice(0, 120));
  }
  // 5. Cook went dark: a fresh accept is left alone; one whose window ended 90+ min ago is cancelled and refunded.
  {
    const c = await customer(); const o = await cardOrder(c);
    await api('PATCH', `/api/orders/${o.id}/status`, cook, { status: 'accepted', prep_time_minutes: 30 });
    await cancelWentDarkOrders(sql, { log: { warn() {}, error() {} } });
    check('went dark: order accepted just now (30-min prep) is NOT cancelled', (await row(o.id)).status === 'accepted', (await row(o.id)).status);
    await cancelWentDarkOrders(sql, { now: Date.now() + 4 * 3600e3, log: { warn() {}, error() {} } });
    const after = await row(o.id);
    check('went dark: 4 hours later it is cancelled and refunded', after.status === 'refunded' && Number(after.refund_amount_minor) > 0, after.status);
  }
  // 6. Real-time order nobody confirmed → cancelled and refunded.
  {
    const c = await customer(); const o = await cardOrder(c);
    await cancelUnconfirmedRealtime(sql, { now: Date.now() + 60 * 60e3 });
    const after = await row(o.id);
    check('real-time timeout: cancelled and refunded', after.status === 'refunded', after.status);
  }

  const pad = (s, k) => String(s).padEnd(k);
  console.log('\n──── CANCEL → REFUND CHECK ────');
  for (const r of results) console.log(`${pad(r.ok, 5)} ${pad(r.name, 66)} ${r.detail}`);
  const fails = results.filter(r => r.ok === 'FAIL').length;
  console.log(`\n${results.length} checks, ${fails} failed`);
  await sql.end();
  process.exit(fails ? 1 : 0);
})().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
