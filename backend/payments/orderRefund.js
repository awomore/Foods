'use strict';

/**
 * Give a customer their money back for a cancelled order.
 *
 * Every way a paid order is cancelled — the customer, the cook, or the system
 * (cook went dark, a real-time order nobody confirmed) — used to set
 * status = 'cancelled' and stop there: the money stayed with the platform
 * unless the cook later pressed "refund", and even that moved no money for a
 * wallet-paid order or one without a stored gateway transaction id.
 *
 * refundCancelledOrder is the one path now:
 *   1. Claims the refund (cancelled → refunded, refunded_at set) in one guarded
 *      UPDATE, so concurrent callers and retries can't refund twice.
 *   2. Moves the money: a wallet-paid order goes back to the wallet; a card
 *      order is refunded by the gateway that took it, and if that gateway
 *      can't (Bachs bank transfers, missing transaction id, a rejected refund)
 *      the amount goes to the customer's wallet instead.
 *   3. If no money could move at all, releases the claim (back to cancelled,
 *      refunded_at NULL) so it can be retried, and reports failure.
 *   4. Reverses the ledger capture and tells the customer.
 * An order that was never paid (cancelled from pending_payment) is left alone.
 */

const { toMinor } = require('./money');
const { orchestrator } = require('./orchestrator');
const { creditWallet } = require('./walletCredit');

/** Statuses a paid order passes through before delivery. */
const PAID_STATUSES = new Set(['payment_confirmed', 'accepted', 'preparing', 'ready', 'out_for_delivery', 'in_transit']);

/**
 * Was this order paid? `previousStatus` is the status it had before it was
 * cancelled. Without it (a later refund of an already-cancelled order), a card
 * order counts as paid only if the gateway confirmed it (transaction id) or a
 * cook accepted it — never on the customer's word, or an unpaid order could be
 * "refunded" money that never arrived.
 */
function wasPaid(order, previousStatus) {
  if (order.payment_method === 'wallet') return true;
  if (previousStatus) return PAID_STATUSES.has(previousStatus);
  return Boolean(order.flutterwave_tx_id) || Boolean(order.accepted_at);
}

/**
 * Reverse an order's capture in the double-entry ledger on a full refund — the
 * exact inverse of the capture posting. Only posts if a capture was recorded
 * (ref order-capture:<id>); idempotent per ref order-refund:<id>.
 * (Moved here from routes/orders.js so every refund path posts it.)
 */
async function postOrderRefundReversal(sql, order) {
  const ledger = require('./ledger');
  const crypto = require('crypto');
  const total    = Number(order.total_amount_minor ?? 0);
  const payout   = Number(order.cook_payout_minor ?? 0);
  const delivery = Number(order.delivery_fee_minor ?? 0);
  const revenue  = total - payout - delivery;
  if (total <= 0) return;

  const captured = await sql`SELECT 1 FROM ledger_entries WHERE ref = ${`order-capture:${order.id}`} LIMIT 1`;
  if (!captured.length) return;
  const already = await sql`SELECT 1 FROM ledger_entries WHERE ref = ${`order-refund:${order.id}`} LIMIT 1`;
  if (already.length) return;

  const currency = order.currency_code ?? 'NGN';
  await sql.begin(async sql => {
    const gateway = await ledger.ensureAccount(sql, { ownerType: 'platform', accountType: 'gateway_clearing', currency });
    const legs = [{ accountId: gateway, direction: 'credit', amount_minor: total }];
    if (payout > 0) {
      const escrow = await ledger.ensureAccount(sql, { ownerType: 'cook', ownerId: order.cook_id, accountType: 'escrow', currency });
      legs.push({ accountId: escrow, direction: 'debit', amount_minor: payout });
    }
    if (revenue > 0) {
      const rev = await ledger.ensureAccount(sql, { ownerType: 'platform', accountType: 'revenue', currency });
      legs.push({ accountId: rev, direction: 'debit', amount_minor: revenue });
    }
    if (delivery > 0) {
      const deliveryClearing = await ledger.ensureAccount(sql, { ownerType: 'platform', accountType: 'delivery_clearing', currency });
      legs.push({ accountId: deliveryClearing, direction: 'debit', amount_minor: delivery });
    }
    await ledger.post(sql, {
      transactionId: crypto.randomUUID(), currency, entryType: 'order_refund',
      description: 'Order refund (capture reversed)', ref: `order-refund:${order.id}`, legs,
    });
  });
}

/**
 * @param {object} sql base postgres client
 * @param {object} order the orders row (any status; must now be 'cancelled')
 * @param {{previousStatus?:string, reason?:string, onLedger?:(order)=>Promise<void>, notify?:Function}} opts
 * @returns {Promise<{refunded:boolean, to?:'wallet'|'card', amount?:number, skipped?:string, error?:string}>}
 */
async function refundCancelledOrder(sql, order, { previousStatus, reason = 'Order cancelled', notify } = {}) {
  if (!wasPaid(order, previousStatus)) return { refunded: false, skipped: 'never paid' };
  const currency = order.currency_code ?? 'NGN';
  const amount = Number(order.total_amount ?? 0);
  const amountMinor = Number(order.total_amount_minor ?? 0) || toMinor(amount, currency);
  if (!(amountMinor > 0)) return { refunded: false, skipped: 'nothing paid' };

  // 1. Claim.
  const [claimed] = await sql`
    UPDATE orders SET status = 'refunded', refund_amount = ${amount}, refund_amount_minor = ${amountMinor},
                      refund_reason = ${reason}, refunded_at = NOW(), updated_at = NOW()
    WHERE id = ${order.id} AND status = 'cancelled' AND refunded_at IS NULL
    RETURNING id
  `;
  if (!claimed) return { refunded: false, skipped: 'already refunded or not cancelled' };

  // 2. Move the money.
  let to = null, error = null;
  const toWallet = async () => {
    const w = await sql.begin(tx => creditWallet(tx, {
      userId: order.customer_id, amountMinor, currency, ref: `order-refund:${order.id}`, description: 'Order refunded',
    }));
    if (w.credited) to = 'wallet'; else error = w.reason ?? 'wallet credit failed';
  };
  try {
    if (order.payment_method === 'wallet') {
      await toWallet();
    } else {
      const reference = order.flutterwave_tx_ref ?? null;
      const providerTxId = order.flutterwave_tx_id ? String(order.flutterwave_tx_id) : null;
      let refund = null;
      if (providerTxId || reference) {
        refund = await orchestrator.refund({ providerTxId, reference }, { amount, currency }).catch(e => ({ accepted: false, failureReason: e.message }));
      }
      if (refund?.accepted) to = 'card';
      else {
        if (refund) console.warn(`[Refund] gateway refund failed for order ${order.id} (${refund.failureReason ?? refund.code}); crediting wallet`);
        await toWallet();
      }
    }
  } catch (e) {
    error = e.message;
  }

  // 3. Nothing moved: release the claim so it can be retried.
  if (!to) {
    await sql`
      UPDATE orders SET status = 'cancelled', refund_amount = NULL, refund_amount_minor = NULL, refunded_at = NULL, updated_at = NOW()
      WHERE id = ${order.id} AND status = 'refunded'
    `;
    console.error(`[Refund] order ${order.id}: no refund made — ${error}`);
    return { refunded: false, error };
  }

  // 4. Ledger + customer.
  await postOrderRefundReversal(sql, order).catch(e => console.error(`[Refund] ledger reversal failed for order ${order.id} (refund stands):`, e.message));
  // A held escrow for this order is released back, not to the cook.
  await sql`UPDATE escrow_holds SET status = 'refunded', released_at = NOW(), payout_blocked = false
            WHERE order_id = ${order.id} AND status = 'held'`.catch(() => {});
  const where = to === 'wallet' ? 'your FOODS wallet' : 'your card';
  const body = `${currency} ${amount.toFixed(2)} for your cancelled order is going back to ${where}.`;
  const send = notify ?? require('../services/push').notifyAndPush;
  await send(order.customer_id, 'order_refunded', 'Refund issued', body, { type: 'order_refunded', order_id: order.id, refunded_to: to }).catch(() => {});
  return { refunded: true, to, amount };
}

module.exports = { refundCancelledOrder, postOrderRefundReversal, wasPaid, PAID_STATUSES };
