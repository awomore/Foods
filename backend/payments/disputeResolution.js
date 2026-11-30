'use strict';

const { refundPaidOrder } = require('./orderRefund');
const { notifyAndPush } = require('../services/push');
const { msg } = require('../notifications/i18n');

/**
 * Decide a dispute: the one path for both admin routes. The dispute is claimed
 * first, so two admins can't decide it twice; the money moves next; if it
 * can't, the dispute goes back to the status it had.
 * @returns {Promise<{status:number, error?:string, dispute?:object, refund?:object}>}
 */
async function resolveDispute(sql, disputeId, { adminId, resolution, resolution_type, refund_amount }) {
  if (!resolution || !['full_refund', 'partial_refund', 'no_refund'].includes(resolution_type)) {
    return { status: 400, error: 'resolution and a valid resolution_type are required' };
  }
  const partial = resolution_type === 'partial_refund';
  if (partial && !(Number(refund_amount) > 0)) return { status: 400, error: 'refund_amount is required for a partial refund' };

  const [before] = await sql`SELECT * FROM disputes WHERE id = ${disputeId}`;
  if (!before) return { status: 404, error: 'Dispute not found' };
  if (partial) {
    const [o] = await sql`SELECT total_amount FROM orders WHERE id = ${before.order_id}`;
    if (Number(refund_amount) >= Number(o?.total_amount ?? 0)) {
      return { status: 400, error: 'A partial refund must be less than the order total. Choose a full refund instead.' };
    }
  }
  const [claimed] = await sql`
    UPDATE disputes SET status = 'resolved', resolution = ${resolution}, resolution_type = ${resolution_type},
      refund_amount = ${partial ? Number(refund_amount) : null}, admin_id = ${adminId}, resolved_at = NOW(), updated_at = NOW()
    WHERE id = ${disputeId} AND status NOT IN ('resolved', 'closed')
    RETURNING *
  `;
  if (!claimed) return { status: 409, error: 'This dispute has already been resolved' };

  let refund = null;
  if (resolution_type !== 'no_refund') {
    refund = await refundPaidOrder(sql, claimed.order_id, {
      amount: partial ? Number(refund_amount) : undefined, reason: `Dispute: ${resolution}`,
    }).catch(e => ({ refunded: false, status: 502, error: e.message }));
    if (!refund.refunded) {
      await sql`
        UPDATE disputes SET status = ${before.status}, resolution = NULL, resolution_type = NULL, refund_amount = NULL,
          admin_id = NULL, resolved_at = NULL, updated_at = NOW()
        WHERE id = ${disputeId}
      `;
      return { status: refund.status ?? 502, error: refund.error ?? 'Refund failed' };
    }
  } else {
    // Freed, not paid: the escrow timer or the creator's payout releases it.
    await sql`UPDATE escrow_holds SET payout_blocked = false WHERE order_id = ${claimed.order_id}`;
  }
  await sql`UPDATE orders SET has_dispute = false WHERE id = ${claimed.order_id}`;

  const [cook] = await sql`SELECT user_id FROM cook_profiles WHERE id = ${claimed.cook_id}`;
  const data = { dispute_id: claimed.id, order_id: claimed.order_id, type: 'dispute_resolved' };
  // The resolution is written by a person, so it stays as written; the refund line is ours and is translated.
  notifyAndPush(claimed.customer_id, 'dispute_resolved', msg('dispute.resolved.title'),
    refund ? msg('dispute.resolved.body_refund', { resolution }) : resolution, data).catch(() => {});
  const { _recompute } = require('../routes/reliability');
  _recompute(claimed.customer_id).catch(() => {});
  if (cook) {
    notifyAndPush(cook.user_id, 'dispute_resolved', msg('dispute.resolved.title'), resolution, data).catch(() => {});
    _recompute(cook.user_id).catch(() => {});
  }
  return { status: 200, dispute: claimed, refund };
}

module.exports = { resolveDispute };
