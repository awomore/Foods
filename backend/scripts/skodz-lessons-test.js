// Fixes carried over from Skodz, checked without a database or a provider:
//   node scripts/skodz-lessons-test.js
// fetch is stubbed per case; the refund path runs against a recording fake sql.
'use strict';
process.env.DATABASE_URL ||= 'postgres://unused@localhost:1/unused';
let checks = 0, fails = 0;
const check = (name, ok, d) => { checks++; if (!ok) fails++; console.log(ok ? 'PASS ' : 'FAIL ', name, ok ? '' : JSON.stringify(d ?? null)); };
const reply = (status, body) => async () => ({ status, ok: status < 400, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), json: async () => body });

const { FlutterwaveConnector } = require('../payments/connectors/FlutterwaveConnector');
const fw = new FlutterwaveConnector({ secret: 'test', webhookHash: 'h' });
const charge = { providerTxId: '123', reference: 'FBM-1' };
const dest = { bankCode: '058', accountNumber: '0123456789', accountName: 'A' };
const money = { amount: 5000, currency: 'NGN', reference: 'payout_x' };

(async () => {
  // ── Refund: Flutterwave's "successfully logged" 400 is a success ──────────
  global.fetch = reply(400, { status: 'error', message: 'Some error occured', data: { data: null, message: 'Refund request successfully logged' } });
  let r = await fw.refund(charge, { amount: 10 });
  check('refund: 400 "successfully logged" is accepted', r.accepted === true, r);

  global.fetch = reply(200, { status: 'error', message: 'Refund request successfully logged' });
  r = await fw.refund(charge, { amount: 10 });
  check('refund: 200 "successfully logged" is accepted', r.accepted === true, r);

  global.fetch = reply(200, { status: 'success', data: { id: 9 } });
  r = await fw.refund(charge, {});
  check('refund: plain success is accepted', r.accepted === true && r.providerTransferId === '9', r);

  global.fetch = reply(400, { status: 'error', message: 'Transaction already refunded' });
  r = await fw.refund(charge, {});
  check('refund: a readable refusal is not accepted', r.accepted === false && /already refunded/.test(r.failureReason), r);

  for (const [label, f] of [
    ['network failure', async () => { throw new Error('socket hang up'); }],
    ['HTML error page', reply(502, '<html>Bad gateway</html>')],
    ['JSON 5xx', reply(503, { status: 'error', message: 'Service unavailable' })],
  ]) {
    global.fetch = f;
    const e = await fw.refund(charge, {}).then(() => null, x => x);
    check(`refund: ${label} is outcome-unknown, not a refusal`, e?.code === 'CONNECTOR_OUTCOME_UNKNOWN', e?.message);
  }

  // ── Payout: only a readable refusal is a refusal ──────────────────────────
  global.fetch = reply(200, { status: 'success', data: { id: 77 } });
  r = await fw.payout(dest, money);
  check('payout: success is accepted with the transfer id', r.accepted === true && r.providerTransferId === '77', r);

  global.fetch = reply(400, { status: 'error', message: 'Insufficient balance' });
  r = await fw.payout(dest, money);
  check('payout: a readable refusal is not accepted', r.accepted === false && /Insufficient/.test(r.failureReason), r);

  for (const [label, f] of [
    ['network failure', async () => { throw new Error('ETIMEDOUT'); }],
    ['HTML error page', reply(504, '<html>Gateway timeout</html>')],
  ]) {
    global.fetch = f;
    const e = await fw.payout(dest, money).then(() => null, x => x);
    check(`payout: ${label} is outcome-unknown`, e?.code === 'CONNECTOR_OUTCOME_UNKNOWN', e?.message);
  }

  // ── refundCancelledOrder: an unknown outcome never also credits the wallet ─
  const { orchestrator } = require('../payments/orchestrator');
  const email = require('../services/email');
  const queries = [];
  let alerts = 0;
  email.sendAdminAlert = async () => { alerts++; };
  const fakeSql = (strings) => {
    const q = strings.join('?');
    queries.push(q);
    return Promise.resolve(/UPDATE orders SET status = 'refunded'/.test(q) ? [{ id: 'o1' }] : []);
  };
  let walletTouched = false;
  fakeSql.begin = async () => { walletTouched = true; return { credited: true }; };
  const order = { id: 'o1', customer_id: 'c1', cook_id: 'k1', payment_method: 'card', currency_code: 'NGN',
    total_amount: 5000, total_amount_minor: 500000, flutterwave_tx_ref: 'FBM-1', flutterwave_tx_id: '123' };
  const { refundCancelledOrder } = require('../payments/orderRefund');

  orchestrator.refund = async () => { const e = new Error('no answer'); e.code = 'CONNECTOR_OUTCOME_UNKNOWN'; throw e; };
  r = await refundCancelledOrder(fakeSql, order, { previousStatus: 'accepted', notify: async () => {} });
  check('cancel refund: unknown outcome reports unknown', r.refunded === false && r.unknown === true, r);
  check('cancel refund: unknown outcome does not credit the wallet', walletTouched === false);
  check('cancel refund: unknown outcome keeps the claim (no release)', !queries.some(q => /SET status = 'cancelled', refund_amount = NULL/.test(q)), queries);
  check('cancel refund: unknown outcome alerts a person', alerts === 1, { alerts });

  queries.length = 0; walletTouched = false;
  orchestrator.refund = async () => ({ accepted: false, failureReason: 'refused' });
  r = await refundCancelledOrder(fakeSql, order, { previousStatus: 'accepted', notify: async () => {} });
  check('cancel refund: a refusal still falls back to the wallet', walletTouched === true && r.refunded === true && r.to === 'wallet', r);

  queries.length = 0; walletTouched = false;
  orchestrator.refund = async () => ({ accepted: true });
  r = await refundCancelledOrder(fakeSql, order, { previousStatus: 'accepted', notify: async () => {} });
  check('cancel refund: an accepted card refund does not touch the wallet', walletTouched === false && r.to === 'card', r);

  // ── Push: Expo's per-ticket outcome is read, dead tokens are reported ─────
  const { sendPush } = require('../services/push');
  global.fetch = reply(200, { data: [
    { status: 'ok', id: 'a' },
    { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } },
    { status: 'error', message: 'too big', details: { error: 'MessageTooBig' } },
  ] });
  const p = await sendPush(['t1', 't2', 't3'], { title: 'x', body: 'y' });
  check('push: counts ok and refused tickets', p.ok === 1 && p.failed === 2, p);
  check('push: only DeviceNotRegistered tokens are dead', p.invalidTokens.length === 1 && p.invalidTokens[0] === 't2', p);

  global.fetch = reply(500, 'oops');
  const p2 = await sendPush(['t1', 't2'], { title: 'x', body: 'y' });
  check('push: an HTTP failure counts every message as failed', p2.ok === 0 && p2.failed === 2, p2);

  // ── Webhook: a delivery that fails mid-way does not block its retry ───────
  // A fake database that enforces processed_webhooks' unique key, and an
  // orders UPDATE that fails the first time (a dropped connection).
  const seen = new Set();
  let updateCalls = 0;
  const hookSql = (strings, ...v) => {
    const q = strings.join('?');
    if (/INSERT INTO processed_webhooks/.test(q)) {
      const k = v.join('|');
      if (seen.has(k)) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; return Promise.reject(e); }
      seen.add(k); return Promise.resolve([]);
    }
    if (/DELETE FROM processed_webhooks/.test(q)) { seen.delete(v.join('|')); return Promise.resolve([]); }
    if (/UPDATE orders/.test(q)) { updateCalls++; return updateCalls === 1 ? Promise.reject(new Error('Connection terminated')) : Promise.resolve([]); }
    return Promise.resolve([]);
  };
  const dbPath = require.resolve('../supabase/db');
  require(dbPath);
  require.cache[dbPath].exports = { ...require.cache[dbPath].exports, sql: hookSql };
  orchestrator.ingestWebhook = () => ({ ok: true, event: { type: 'charge.failed', reference: 'FBM-9', dedupeKey: 'FBM-9' } });
  const paymentsRouter = require('../routes/payments');
  const hook = paymentsRouter.stack.find(l => l.route?.path === '/webhook').route.stack[0].handle;
  const deliver = async () => {
    const out = {};
    const res = { status(c) { out.code = c; return res; }, send(b) { out.body = b; return res; } };
    await hook({ headers: {}, body: { event: 'charge.completed' } }, res);
    return out;
  };
  const errLog = console.error; console.error = () => {};
  const first = await deliver();
  console.error = errLog;
  check('webhook: a failure mid-way answers 500 so the gateway retries', first.code === 500, first);
  check('webhook: the failed delivery releases its dedupe row', seen.size === 0, [...seen]);
  const retry = await deliver();
  check('webhook: the retry is processed, not skipped as a duplicate', retry.code === 200 && updateCalls === 2, { retry, updateCalls });
  const dup = await deliver();
  check('webhook: a true duplicate after success is still skipped', dup.code === 200 && updateCalls === 2, { dup, updateCalls });

  console.log(`\n${checks - fails}/${checks} passed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
