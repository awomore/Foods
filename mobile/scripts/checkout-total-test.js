// Property test: what checkout charges for a food cart is never less than what
// the server records for the orders it creates. If it were, the server's
// payment check (backend/payments/confirmOrderCharge.js) would cancel the paid
// order. Before 2026-11-27 checkout charged a flat 5% instead of the server's
// 3.75% per line, so this could not be checked at all.
//
// Server side: the real backend/payments/money.js and the fee rule from
// backend/routes/orders.js. App side: the real ceilMoney from
// src/utils/format.ts (transpiled with the app's compiler) and checkout.tsx's
// fee line, repeated here.
//
// Usage: node scripts/checkout-total-test.js   (from mobile/)
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

function loadTs(rel, deps = {}) {
  const src = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
  const m = { exports: {} };
  new Function('module', 'exports', 'require', outputText)(m, m.exports, (id) => deps[id] ?? require(id));
  return m.exports;
}
const currency = loadTs('src/utils/currency.ts');
const { ceilMoney } = loadTs('src/utils/format.ts', { './currency': currency });
const { toMinor } = require('../../backend/payments/money.js');

const RATE = 0.0375; // orders.js PLATFORM_FEE_RATE === checkout.tsx FOOD_PLATFORM_FEE_RATE

// Server: one order per cart line.
const serverMinor = (lines, cur) => lines.reduce((sum, { price, qty }) => {
  const subtotal = Number(price) * qty;
  const fee = parseFloat((subtotal * RATE).toFixed(2));
  return sum + toMinor(subtotal, cur) + toMinor(fee, cur);
}, 0);

// App: checkout.tsx foodPlatformFee + orderTotal.
const appCharge = (lines, tip, cur) => {
  const total = lines.reduce((s, l) => s + Number(l.price) * l.qty, 0);
  const fee = lines.reduce((s, l) => s + parseFloat((Number(l.price) * l.qty * RATE).toFixed(2)), 0);
  return ceilMoney(total + tip + fee, cur);
};

const currencies = ['NGN', 'KES', 'GHS', 'ZAR', 'GBP', 'USD', 'EUR'];
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

let short = 0, worstOver = 0;
const CASES = 20000;
for (let i = 0; i < CASES; i++) {
  const cur = currencies[i % currencies.length];
  const whole = cur === 'NGN' || cur === 'KES';
  const lines = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({
    price: whole ? String(Math.floor(rnd() * 20000) + 100) : (rnd() * 60 + 1).toFixed(2), // numeric strings, as the API sends
    qty: 1 + Math.floor(rnd() * 5),
  }));
  const tip = rnd() < 0.3 ? (whole ? Math.round(rnd() * 1000) : Math.round(rnd() * 500) / 100) : 0;
  const charged = toMinor(appCharge(lines, tip, cur), cur);
  const need = serverMinor(lines, cur) + toMinor(tip, cur);
  if (charged < need && ++short <= 5) console.log('SHORT', cur, JSON.stringify(lines), 'tip', tip, charged, '<', need);
  worstOver = Math.max(worstOver, charged - need);
}
console.log(`${CASES} carts: ${short} undercharged; largest overcharge ${worstOver} minor units (must be < 100, one whole unit)`);
process.exit(short || worstOver >= 100 ? 1 : 0);
