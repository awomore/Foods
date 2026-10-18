'use strict';

/**
 * Put money back in a customer's FOODS wallet: the fallback when a gateway
 * can't refund (Bachs refunds a payment once and never refunds NGN bank
 * transfers) and the default for meal-plan cancellations.
 *
 * A wallet holds one currency; a non-empty wallet in another currency can't
 * take the credit, so that returns { credited:false } for the caller to handle.
 * Idempotent per `ref`: a second credit with the same ref does nothing.
 *
 * @param {object} sql postgres client or transaction
 * @returns {Promise<{credited:boolean, reason?:string}>}
 */
async function creditWallet(sql, { userId, amountMinor, currency, ref, description }) {
  if (!(amountMinor > 0)) return { credited: false, reason: 'nothing to credit' };
  const [done] = await sql`SELECT 1 FROM wallet_transactions WHERE ref = ${ref} AND customer_id = ${userId} AND type = 'refund' LIMIT 1`;
  if (done) return { credited: true, alreadyCredited: true };
  const [wallet] = await sql`SELECT balance_minor, currency FROM wallet_balances WHERE customer_id = ${userId}`;
  if (wallet && wallet.currency !== currency && Number(wallet.balance_minor) !== 0) {
    return { credited: false, reason: `wallet holds ${wallet.currency}` };
  }
  await sql`
    INSERT INTO wallet_balances (customer_id, balance_minor, currency)
    VALUES (${userId}, ${amountMinor}, ${currency})
    ON CONFLICT (customer_id) DO UPDATE
    SET balance_minor = wallet_balances.balance_minor + ${amountMinor}, currency = ${currency}, updated_at = NOW()
  `;
  await sql`
    INSERT INTO wallet_transactions (customer_id, type, amount_minor, description, ref, currency)
    VALUES (${userId}, 'refund', ${amountMinor}, ${description}, ${ref}, ${currency})
  `;
  return { credited: true };
}

module.exports = { creditWallet };
