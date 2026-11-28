'use strict';

/**
 * creatorSales.js — a creator's earnings from digital sales (recipe books,
 * courses, memberships). See migration 074_creator_sales.sql.
 *
 * Each paid sale is recorded once, in the same transaction that grants the
 * buyer access, so a sale can't be granted without the creator being owed
 * for it. The creator's share joins their next payout after a 24-hour hold.
 */

const { toMinor } = require('./money');

/** The platform's share of a digital sale. Same as food (routes/orders.js PLATFORM_FEE_RATE). */
const DIGITAL_COMMISSION_RATE = 0.0375;

/** The creator's share of a sale, in minor units. */
function splitSale(priceMinor) {
  const commission = Math.round(priceMinor * DIGITAL_COMMISSION_RATE);
  return { commissionMinor: commission, payoutMinor: priceMinor - commission };
}

/**
 * Record a paid digital sale. Idempotent per payment reference.
 *
 * @param {object} sql  transaction client
 * @param {{cookId:string, sourceType:'recipe_book'|'course'|'membership', sourceId:string,
 *          buyerId:string, txRef:string, price:number|string, currency:string}} sale
 *   price is the item's listed price in major units — not what the buyer paid,
 *   which for a recipe book includes the buyer-side platform fee.
 */
async function recordSale(sql, { cookId, sourceType, sourceId, buyerId, txRef, price, currency }) {
  const priceMinor = toMinor(price, currency);
  if (!(priceMinor > 0) || !txRef) return;
  const { commissionMinor, payoutMinor } = splitSale(priceMinor);
  await sql`
    INSERT INTO creator_sales (cook_id, source_type, source_id, buyer_id, tx_ref,
                               price_minor, commission_minor, payout_minor, currency_code)
    VALUES (${cookId}, ${sourceType}, ${sourceId}, ${buyerId}, ${txRef},
            ${priceMinor}, ${commissionMinor}, ${payoutMinor}, ${currency})
    ON CONFLICT (tx_ref) DO NOTHING
  `;
}

module.exports = { DIGITAL_COMMISSION_RATE, splitSale, recordSale };
