// Talks to the real Bachs API with BACHS_SECRET_KEY (sandbox by default) to prove
// the connector's requests and response mapping against the live service.
//
//   node scripts/bachs-sandbox-check.js              create a ₦1,500 checkout, print its link
//   node scripts/bachs-sandbox-check.js <ref> <chk>  verify it (after paying with a test card),
//                                                    then refund it
//
// Refuses a live key unless BACHS_ALLOW_LIVE=1: a live checkout takes real money.
require('dotenv').config();
const { BachsConnector } = require('../payments/connectors/BachsConnector');

(async () => {
  const key = process.env.BACHS_SECRET_KEY ?? '';
  if (!key) throw new Error('BACHS_SECRET_KEY is not set');
  if (key.startsWith('sk_live_') && process.env.BACHS_ALLOW_LIVE !== '1') throw new Error('refusing a live key (set BACHS_ALLOW_LIVE=1 to mean it)');

  const bx = new BachsConnector({ appBaseUrl: process.env.BACHS_CHECK_RETURN_BASE ?? 'https://foodsbyme-api-production.up.railway.app' });
  console.log('API base:', bx._base);
  const me = await bx._request('GET', '/v1/accounts/me');
  console.log('account:', JSON.stringify({ id: me.id, name: me.name, country: me.country, capabilities: me.enabled_capabilities, currencies: me.balance_currencies }));

  const [ref, checkoutId] = process.argv.slice(2);
  if (!ref) {
    const reference = `FBM-SANDBOX-${Date.now()}`;
    const c = await bx.createCharge({
      amount: 1500, currency: 'NGN', reference,
      customer: { email: 'sandbox-buyer@example.com', name: 'Sandbox Buyer' },
      meta: { user_id: 'sandbox-check' },
    });
    const v = await bx.verifyCharge({ reference, providerCheckoutId: c.providerCheckoutId });
    console.log('created checkout:', c.providerCheckoutId);
    console.log('verify before paying:', JSON.stringify({ successful: v.successful, amount: v.amount, currency: v.currency, session: v.raw.status, payment_status: v.raw.payment_status, meta: v.meta }));
    console.log('\nPay it with a sandbox test card:\n  ' + c.redirectLink);
    console.log(`\nThen run:\n  node scripts/bachs-sandbox-check.js ${reference} ${c.providerCheckoutId}`);
    return;
  }

  const v = await bx.verifyCharge({ reference: ref, providerCheckoutId: checkoutId });
  console.log('verify after paying:', JSON.stringify({ successful: v.successful, amount: v.amount, currency: v.currency, method: v.method, providerTxId: v.providerTxId, session: v.raw.status, charge: v.raw.charge?.status, meta: v.meta }));
  if (v.successful && v.providerTxId) {
    const r = await bx.refund({ providerTxId: v.providerTxId, reference: ref }, { amount: 500, currency: 'NGN' });
    console.log('partial refund (₦500):', JSON.stringify(r));
  }
})().catch(e => { console.error('ERR', e.message, JSON.stringify(e.detail ?? {})); process.exit(1); });
