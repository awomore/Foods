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

const { toMinor, fromMinor } = require('./money');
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
        try {
          refund = await orchestrator.refund({ providerTxId, reference }, { amount, currency });
        } catch (e) {
          // No readable answer: the gateway may already have refunded the card.
          // Crediting the wallet too could pay the customer twice, and releasing
          // the claim would let a retry do the same. Keep the claim; a person
          // checks the gateway.
          console.error(`[Refund] order ${order.id}: gateway refund outcome unknown — ${e.message}`);
          require('../services/email').sendAdminAlert(
            `[FOODSbyme] Refund outcome unknown for order ${order.id}`,
            `The gateway did not answer a refund of ${currency} ${amount.toFixed(2)} for order ${order.id} ` +
            `(tx_ref ${reference ?? '-'}, transaction ${providerTxId ?? '-'}): ${e.message}\n\n` +
            'The order is marked refunded so it cannot be refunded twice. Check the transaction in the gateway dashboard: ' +
            'if no refund was made, refund the card there or credit the customer\'s wallet.',
          ).catch(() => {});
          return { refunded: false, unknown: true, error: e.message };
        }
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

/** Move `amount` back to the customer: wallet orders to the wallet, card orders to the card or, failing that, the wallet. */
async function returnMoney(sql, order, { amount, amountMinor, currency, ref }) {
  const toWallet = async () => {
    const w = await sql.begin(tx => creditWallet(tx, {
      userId: order.customer_id, amountMinor, currency, ref, description: 'Order refunded',
    }));
    return w.credited ? { to: 'wallet' } : { error: w.reason ?? 'wallet credit failed' };
  };
  if (order.payment_method === 'wallet') return toWallet();
  const reference = order.flutterwave_tx_ref ?? null;
  const providerTxId = order.flutterwave_tx_id ? String(order.flutterwave_tx_id) : null;
  if (providerTxId || reference) {
    let refund;
    try {
      refund = await orchestrator.refund({ providerTxId, reference }, { amount, currency });
    } catch (e) {
      // The gateway may have made the refund before the connection failed.
      // Crediting the wallet too could pay the customer twice.
      return { error: `The payment provider did not answer (${e.message}). Check whether it made the refund before retrying.`, unknown: true };
    }
    if (refund.accepted) return { to: 'card' };
    console.warn(`[Refund] gateway refund failed for order ${order.id} (${refund.failureReason ?? refund.code}); crediting wallet`);
  }
  return toWallet();
}

/** Reverse part of an order's capture: the creator's share, then the platform's. */
async function postPartialRefund(sql, order, { amountMinor, creatorMinor }) {
  const ledger = require('./ledger');
  const crypto = require('crypto');
  const ref = `order-partial-refund:${order.id}`;
  const [captured] = await sql`SELECT 1 FROM ledger_entries WHERE ref = ${`order-capture:${order.id}`} LIMIT 1`;
  const [already] = await sql`SELECT 1 FROM ledger_entries WHERE ref = ${ref} LIMIT 1`;
  if (!captured || already) return;
  const [released] = await sql`SELECT 1 FROM ledger_entries WHERE ref = ${`escrow-release:${order.id}`} LIMIT 1`;
  const currency = order.currency_code ?? 'NGN';
  await sql.begin(async sql => {
    const gateway = await ledger.ensureAccount(sql, { ownerType: 'platform', accountType: 'gateway_clearing', currency });
    const legs = [{ accountId: gateway, direction: 'credit', amount_minor: amountMinor }];
    if (creatorMinor > 0) {
      const acct = await ledger.ensureAccount(sql, { ownerType: 'cook', ownerId: order.cook_id, accountType: released ? 'earnings' : 'escrow', currency });
      legs.push({ accountId: acct, direction: 'debit', amount_minor: creatorMinor });
    }
    if (amountMinor > creatorMinor) {
      const rev = await ledger.ensureAccount(sql, { ownerType: 'platform', accountType: 'revenue', currency });
      legs.push({ accountId: rev, direction: 'debit', amount_minor: amountMinor - creatorMinor });
    }
    await ledger.post(sql, { transactionId: crypto.randomUUID(), currency, entryType: 'order_refund', description: 'Order partly refunded', ref, legs });
  });
}

/**
 * An admin refunds a paid order, in full or in part: the Refund button and a
 * dispute decided for the customer. Cancelled orders go through
 * refundCancelledOrder. An order is refunded once (refunded_at).
 *
 * Full: the order becomes 'refunded', so it can't be paid out. Partial: it
 * keeps its status and the creator's payout shrinks by the same proportion.
 * The claim takes the creator's payout lock, so a payout can't be calculated
 * on one amount and settled on another. If the creator was already paid, the
 * refund still happens and `creatorAlreadyPaid` says so.
 *
 * @param {{amount?:number, reason?:string}} opts amount in major units; omit for a full refund
 * @returns {Promise<{refunded:boolean, to?:string, amount?:number, creatorAlreadyPaid?:boolean, status?:number, error?:string}>}
 */
async function refundPaidOrder(sql, orderId, { amount, reason = 'Refunded by support' } = {}) {
  const claim = await sql.begin(async tx => {
    const [o] = await tx`SELECT cook_id FROM orders WHERE id = ${orderId}`;
    if (!o) return { status: 404, error: 'Order not found' };
    await tx`SELECT pg_advisory_xact_lock(('x' || md5(${o.cook_id}))::bit(64)::bigint)`;
    const [order] = await tx`SELECT * FROM orders WHERE id = ${orderId} FOR UPDATE`;
    if (order.refunded_at || order.status === 'refunded') return { status: 409, error: 'This order has already been refunded' };
    if (!PAID_STATUSES.has(order.status) && !['delivered', 'completed'].includes(order.status)) {
      return { status: 409, error: 'This order was never paid, so there is nothing to refund' };
    }
    if (order.payout_status === 'queued') return { status: 409, error: "The creator's payout for this order is being sent. Try again when it finishes." };

    const currency = order.currency_code ?? 'NGN';
    const totalMinor = Number(order.total_amount_minor ?? 0) || toMinor(Number(order.total_amount), currency);
    const amountMinor = amount == null ? totalMinor : Number.isFinite(Number(amount)) ? toMinor(Number(amount), currency) : 0;
    if (!Number.isFinite(amountMinor) || amountMinor <= 0 || amountMinor > totalMinor) {
      return { status: 400, error: 'The refund must be more than zero and no more than the order total' };
    }
    const full = amountMinor === totalMinor;
    const paid = order.payout_status === 'paid';
    const payoutMinor = Number(order.cook_payout_minor ?? 0) || toMinor(Number(order.cook_payout ?? 0), currency);
    const creatorMinor = full || paid ? 0 : Math.round(payoutMinor * amountMinor / totalMinor);
    const major = fromMinor(amountMinor, currency);
    await tx`
      UPDATE orders SET status = ${full ? 'refunded' : order.status}, refunded_at = NOW(), refund_reason = ${reason},
        refund_amount = ${major}, refund_amount_minor = ${amountMinor},
        cook_payout = ${creatorMinor ? fromMinor(payoutMinor - creatorMinor, currency) : order.cook_payout},
        cook_payout_minor = ${creatorMinor ? payoutMinor - creatorMinor : order.cook_payout_minor},
        updated_at = NOW()
      WHERE id = ${orderId}
    `;
    return { order, currency, amountMinor, amount: major, full, paid, creatorMinor };
  });
  if (claim.error) return { refunded: false, status: claim.status, error: claim.error };

  const { order, currency, amountMinor, full, paid, creatorMinor } = claim;
  const moved = await returnMoney(sql, order, { amount: claim.amount, amountMinor, currency, ref: `order-refund:${order.id}` })
    .catch(e => ({ error: e.message }));
  if (moved.unknown) {
    // Keep the claim: a retry could refund twice. A person has to check.
    console.error(`[Refund] order ${order.id}: outcome unknown — ${moved.error}`);
    return { refunded: false, status: 502, error: moved.error, unknown: true };
  }
  if (!moved.to) {
    await sql`
      UPDATE orders SET status = ${order.status}, refunded_at = NULL, refund_reason = ${order.refund_reason},
        refund_amount = NULL, refund_amount_minor = NULL,
        cook_payout = ${order.cook_payout}, cook_payout_minor = ${order.cook_payout_minor}, updated_at = NOW()
      WHERE id = ${order.id}
    `;
    console.error(`[Refund] order ${order.id}: no refund made — ${moved.error}`);
    return { refunded: false, status: 502, error: moved.error };
  }

  const onLedgerError = e => console.error(`[Refund] ledger reversal failed for order ${order.id} (refund stands):`, e.message);
  if (full) await postOrderRefundReversal(sql, order).catch(onLedgerError);
  else await postPartialRefund(sql, order, { amountMinor, creatorMinor }).catch(onLedgerError);
  await sql`
    UPDATE escrow_holds SET status = ${full ? 'refunded' : 'partial_refund'}, refund_amount = ${claim.amount},
      released_at = NOW(), payout_blocked = false
    WHERE order_id = ${order.id}
  `.catch(() => {});
  return { refunded: true, to: moved.to, amount: claim.amount, creatorAlreadyPaid: paid };
}

module.exports = { refundPaidOrder, refundCancelledOrder, postOrderRefundReversal, wasPaid, PAID_STATUSES };
