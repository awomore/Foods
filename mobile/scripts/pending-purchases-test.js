// Tests for src/utils/pendingPurchases.ts: the record that lets a paid purchase
// be finished after the app was closed or the fulfilment call failed.
// Storage and every API module are stubbed; the module itself is transpiled
// with the app's compiler.
//
// Usage: node scripts/pending-purchases-test.js   (from mobile/)
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const store = new Map();
const AsyncStorage = {
  getItem: async k => (store.has(k) ? store.get(k) : null),
  setItem: async (k, v) => { store.set(k, v); },
  removeItem: async k => { store.delete(k); },
};

// Scripted gateway + endpoints.
let verifyResult = 'paid';            // 'paid' | 'unpaid' | 'down'
const calls = [];
const fail = msg => { throw Object.assign(new Error(msg), { status: 400 }); };
const stubs = {
  '@react-native-async-storage/async-storage': { __esModule: true, default: AsyncStorage },
  '../api/payments': { paymentsApi: { verify: async d => {
    calls.push(['verify', d.tx_ref]);
    if (verifyResult === 'unpaid') fail('Payment not successful');
    if (verifyResult === 'down') fail('Request failed (502)');
    return { verified: true };
  } } },
  '../api/orders': { ordersApi: { place: async d => { calls.push(['place', d.payment_tx_ref]); return { orders: [{ id: 'o1' }] }; } } },
  '../api/digitalProducts': { digitalProductsApi: { purchase: async (id, d) => { calls.push(['product', id, d.tx_ref]); return {}; } } },
  '../api/courses': { coursesApi: { enroll: async (id, d) => { calls.push(['course', id, d.tx_ref]); return {}; } } },
  '../api/catering': { cateringApi: { depositPaid: async () => ({ event: {} }) } },
  '../api/privateChef': { privateChefApi: { depositPaid: async () => ({ booking: {} }) } },
  '../api/gifting': { giftingApi: { purchaseGiftCard: async () => ({ gift_card: { code: 'X' } }) } },
  '../api/wallet': { walletApi: { topup: async d => { calls.push(['topup', d.tx_ref]); return { balance: 1, currency: 'NGN' }; } } },
  '../api/subscriptions': { subscriptionsApi: { subscribe: async d => { calls.push(['sub', d.tier_id, d.tx_ref]); return { subscription: {} }; } } },
};

const src = fs.readFileSync(path.join(__dirname, '../src/utils/pendingPurchases.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
const m = { exports: {} };
new Function('module', 'exports', 'require', outputText)(m, m.exports, id => {
  if (!(id in stubs)) throw new Error('unexpected import ' + id);
  return stubs[id];
});
const P = m.exports;

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => { ok ? passed++ : failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`); };
const reset = () => { store.clear(); calls.length = 0; verifyResult = 'paid'; };

(async () => {
  // 1. A food payment recorded before the gateway opens is placed by recovery.
  reset();
  await P.addPending({ ref: 'R1', kind: 'food', expectedAmount: 100, payload: { items: [{ menu_item_id: 'm1', quantity: 1 }] } });
  let out = await P.recoverPending();
  check('food: recovered and placed with its ref', out[0]?.status === 'completed' && calls.some(c => c[0] === 'place' && c[1] === 'R1'));
  check('food: entry removed after success', (await P.listPending()).length === 0);
  check('food: result names the order', out[0]?.result.route === '/confirmation?orderId=o1');

  // 2. A ref a screen is handling is left alone.
  reset();
  await P.addPending({ ref: 'R2', kind: 'product', payload: { id: 'p1' } });
  P.markInFlight('R2');
  out = await P.recoverPending();
  check('in-flight ref skipped', out.length === 0 && calls.length === 0);
  P.clearInFlight('R2');

  // 3. Unpaid and recent: kept for later. Unpaid and old: dropped.
  reset();
  verifyResult = 'unpaid';
  await P.addPending({ ref: 'R3', kind: 'course', payload: { id: 'c1' } });
  out = await P.recoverPending();
  check('unpaid + recent: waiting, kept', out[0]?.status === 'waiting' && (await P.listPending()).length === 1);
  const list = JSON.parse(store.get('@pending_purchases_v1'));
  list[0].createdAt = Date.now() - 3 * 60 * 60 * 1000;
  store.set('@pending_purchases_v1', JSON.stringify(list));
  out = await P.recoverPending();
  check('unpaid + 3h old: abandoned, removed', out[0]?.status === 'abandoned' && (await P.listPending()).length === 0);
  check('unpaid: fulfilment never called', !calls.some(c => c[0] === 'course'));

  // 4. Paid but the server fails: kept, attempts counted.
  reset();
  verifyResult = 'down';
  await P.addPending({ ref: 'R4', kind: 'subscription', payload: { id: 't1' } });
  await P.recoverPending();
  out = await P.recoverPending();
  check('server error: failing with attempts=2, kept', out[0]?.status === 'failing' && out[0].attempts === 2 && (await P.listPending()).length === 1);

  // 5. A wallet debit is not a gateway charge: no verify call.
  reset();
  await P.addPending({ ref: 'W1', kind: 'food', skipVerify: true, payload: { items: [] } });
  await P.recoverPending();
  check('wallet ref: placed without gateway verify', calls.some(c => c[0] === 'place') && !calls.some(c => c[0] === 'verify'));

  // 6. Each kind reaches its own endpoint.
  reset();
  await P.addPending({ ref: 'S1', kind: 'subscription', payload: { id: 'tier9' } });
  await P.addPending({ ref: 'T1', kind: 'wallet_topup', payload: { amount: 5, currency: 'NGN' } });
  await P.recoverPending();
  check('subscription → subscribe(tier, ref)', calls.some(c => c[0] === 'sub' && c[1] === 'tier9' && c[2] === 'S1'));
  check('wallet_topup → topup(ref)', calls.some(c => c[0] === 'topup' && c[1] === 'T1'));

  // 7. Concurrent adds don't lose entries.
  reset();
  await Promise.all(['A', 'B', 'C', 'D'].map(ref => P.addPending({ ref, kind: 'product', payload: { id: ref } })));
  check('concurrent adds all kept', (await P.listPending()).length === 4);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
