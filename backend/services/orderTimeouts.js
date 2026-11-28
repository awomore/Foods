'use strict';

/**
 * The scheduler's two automatic order cancellations, as testable functions.
 *
 * Cook went dark: an accepted order whose delivery window ENDED more than
 * `cook_went_dark_minutes` (default 90) ago and still isn't ready. The job used
 * NOW() + 90 min as its cutoff, which matched every order whose window ends in
 * the next 90 minutes — a cook who accepted with a 30-minute prep time had the
 * order cancelled under them at the next 15-minute run.
 *
 * Real-time timeout: a paid real-time order no cook confirmed within
 * `realtime_confirm_minutes` (default 15).
 *
 * Both are paid orders, and both used to be cancelled with no refund. Each is
 * now refunded (payments/orderRefund.js). Each cancel is guarded on the status
 * it was selected in, so a cook advancing the order at the same moment wins.
 */

const { refundCancelledOrder } = require('../payments/orderRefund');

async function setting(sql, key, fallback) {
  const [row] = await sql`SELECT value FROM platform_settings WHERE key = ${key}`;
  const n = parseInt(row?.value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

async function cancelWentDarkOrders(sql, { now = Date.now(), log = console } = {}) {
  const minutes = await setting(sql, 'cook_went_dark_minutes', 90);
  const cutoff = new Date(now - minutes * 60 * 1000).toISOString();
  const orders = await sql`
    SELECT id, cook_id, status FROM orders
    WHERE status IN ('accepted', 'preparing') AND delivery_window_end IS NOT NULL AND delivery_window_end <= ${cutoff}
  `;
  let cancelled = 0;
  for (const o of orders) {
    const [row] = await sql`
      UPDATE orders SET status = 'cancelled', cancel_reason = 'Cook did not prepare in time',
                        cancelled_by = 'system', cancelled_at = NOW(), updated_at = NOW()
      WHERE id = ${o.id} AND status = ${o.status}
      RETURNING *
    `;
    if (!row) continue;
    cancelled++;
    await refundCancelledOrder(sql, row, { previousStatus: o.status, reason: 'Cook did not prepare in time' })
      .catch(e => log.error(`[went-dark] refund failed for order ${o.id}:`, e.message));
    await sql`INSERT INTO cook_verification_log (cook_id, action, details)
              VALUES (${o.cook_id}, 'went_dark', ${'Order ' + o.id + ' auto-cancelled'})`.catch(() => {});
    const [c] = await sql`SELECT COUNT(*)::int n FROM cook_verification_log
                          WHERE cook_id = ${o.cook_id} AND action = 'went_dark' AND created_at >= NOW() - INTERVAL '30 days'`;
    if ((c?.n ?? 0) >= 3) log.warn(`ADMIN ALERT: Cook ${o.cook_id} has 3+ went_dark in 30 days`);
  }
  return { cancelled };
}

async function cancelUnconfirmedRealtime(sql, { now = Date.now(), log = console } = {}) {
  const minutes = await setting(sql, 'realtime_confirm_minutes', 15);
  const cutoff = new Date(now - minutes * 60 * 1000).toISOString();
  const orders = await sql`
    SELECT id FROM orders WHERE order_type = 'realtime' AND status = 'payment_confirmed' AND created_at <= ${cutoff}
  `;
  let cancelled = 0;
  for (const o of orders) {
    const [row] = await sql`
      UPDATE orders SET status = 'cancelled', cancel_reason = 'Cook did not confirm in time',
                        cancelled_by = 'system', cancelled_at = NOW(), updated_at = NOW()
      WHERE id = ${o.id} AND status = 'payment_confirmed'
      RETURNING *
    `;
    if (!row) continue;
    cancelled++;
    await refundCancelledOrder(sql, row, { previousStatus: 'payment_confirmed', reason: 'Cook did not confirm in time' })
      .catch(e => log.error(`[realtime-timeout] refund failed for order ${o.id}:`, e.message));
  }
  return { cancelled };
}

module.exports = { cancelWentDarkOrders, cancelUnconfirmedRealtime };
