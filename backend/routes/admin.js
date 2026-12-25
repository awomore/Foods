const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { roleGuard } = require('../middleware/roleGuard');
const { refundPaidOrder, refundCancelledOrder } = require('../payments/orderRefund');
const { resolveDispute } = require('../payments/disputeResolution');

const { sql } = require('../supabase/db');
const { insertNotification, notifyAndPush } = require('../services/push');
const { msg } = require('../notifications/i18n');

const guard = [authenticate, roleGuard('admin')];

// ── Stats ────────────────────────────────────────────────────

router.get('/stats', ...guard, async (req, res) => {
  try {
    const [users, cooks, orders, revenue, pendingPayouts, pendingVerifications] = await Promise.all([
      sql`SELECT COUNT(*) FROM users WHERE is_active = true`,
      sql`SELECT COUNT(*) FROM cook_profiles WHERE is_active = true`,
      sql`SELECT COUNT(*), status FROM orders GROUP BY status`,
      sql`SELECT COALESCE(SUM(platform_fee),0) AS total FROM orders WHERE status IN ('delivered','completed')`,
      sql`SELECT COALESCE(SUM(amount),0) AS total, COUNT(*) FROM payouts WHERE status = 'pending'`,
      sql`SELECT COUNT(*) FROM cook_profiles WHERE verification_status = 'pending'`,
    ]);

    const ordersByStatus = {};
    for (const row of orders) ordersByStatus[row.status] = Number(row.count);

    res.json({
      total_users:            Number(users[0].count),
      total_active_cooks:     Number(cooks[0].count),
      orders_by_status:       ordersByStatus,
      total_orders:           Object.values(ordersByStatus).reduce((a, b) => a + b, 0),
      platform_revenue:       Number(revenue[0].total),
      pending_payout_amount:  Number(pendingPayouts[0].total),
      pending_payout_count:   Number(pendingPayouts[0].count),
      pending_verifications:  Number(pendingVerifications[0].count),
    });
  } catch (err) {
    console.error('admin stats error:', err);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

router.get('/stats/chart', ...guard, async (req, res) => {
  try {
    const { days = 30 } = req.query;
    const rows = await sql`
      SELECT
        DATE(created_at) AS day,
        COUNT(*) AS orders,
        COALESCE(SUM(platform_fee), 0) AS revenue
      FROM orders
      WHERE created_at >= NOW() - INTERVAL '1 day' * ${Number(days)}
      GROUP BY day
      ORDER BY day
    `;
    res.json({ chart: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch chart data' });
  }
});

// ── Cooks ────────────────────────────────────────────────────

router.get('/cooks', ...guard, async (req, res) => {
  try {
    const { q, status, verified, limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT
        c.id, c.display_name, c.username, c.location, c.is_live, c.is_active,
        c.food_safety_verified, c.id_verified, c.verification_status,
        c.average_rating, c.total_orders, c.platform_follower_count,
        c.created_at,
        u.phone, u.email, u.full_name
      FROM cook_profiles c
      JOIN users u ON u.id = c.user_id
      WHERE (
        ${q ? sql`(c.display_name ILIKE ${'%' + q + '%'} OR c.username ILIKE ${'%' + q + '%'} OR u.phone ILIKE ${'%' + q + '%'})` : sql`TRUE`}
      )
      AND (${status === 'active' ? sql`c.is_active = true` : status === 'suspended' ? sql`c.is_active = false` : sql`TRUE`})
      AND (${verified === 'true' ? sql`c.food_safety_verified = true` : verified === 'false' ? sql`c.food_safety_verified = false` : sql`TRUE`})
      ORDER BY c.created_at DESC
      LIMIT ${Math.min(Number(limit), 100)} OFFSET ${Number(offset)}
    `;

    const total = await sql`
      SELECT COUNT(*) FROM cook_profiles c JOIN users u ON u.id = c.user_id
      WHERE (${q ? sql`(c.display_name ILIKE ${'%' + q + '%'} OR u.phone ILIKE ${'%' + q + '%'})` : sql`TRUE`})
    `;

    res.json({ cooks: rows, total: Number(total[0].count) });
  } catch (err) {
    console.error('admin cooks error:', err);
    res.status(500).json({ error: 'Failed to fetch cooks' });
  }
});

router.get('/cooks/:id', ...guard, async (req, res) => {
  try {
    const rows = await sql`
      SELECT c.*, u.phone, u.email, u.full_name, u.created_at AS joined_at
      FROM cook_profiles c JOIN users u ON u.id = c.user_id
      WHERE c.id = ${req.params.id}
    `;
    if (!rows.length) return res.status(404).json({ error: 'Cook not found' });

    const [orders, payouts, recentOrders] = await Promise.all([
      sql`SELECT COUNT(*), COALESCE(SUM(cook_payout),0) AS total_earned FROM orders WHERE cook_id = ${req.params.id} AND status IN ('delivered','completed')`,
      sql`SELECT * FROM payouts WHERE cook_id = ${req.params.id} ORDER BY created_at DESC LIMIT 5`,
      sql`SELECT id, status, total_amount, created_at FROM orders WHERE cook_id = ${req.params.id} ORDER BY created_at DESC LIMIT 10`,
    ]);

    res.json({
      cook: rows[0],
      stats: { total_orders: Number(orders[0].count), total_earned: Number(orders[0].total_earned) },
      recent_payouts: payouts,
      recent_orders: recentOrders,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch cook' });
  }
});

router.patch('/cooks/:id/verify', ...guard, async (req, res) => {
  try {
    const { food_safety_verified, id_verified, verification_status } = req.body;
    const updates = {};
    if (food_safety_verified != null) updates.food_safety_verified = food_safety_verified;
    if (id_verified != null) updates.id_verified = id_verified;
    if (verification_status) updates.verification_status = verification_status;

    const rows = await sql`
      UPDATE cook_profiles SET
        food_safety_verified = COALESCE(${updates.food_safety_verified ?? null}, food_safety_verified),
        id_verified          = COALESCE(${updates.id_verified ?? null}, id_verified),
        verification_status  = COALESCE(${updates.verification_status ?? null}, verification_status),
        updated_at           = NOW()
      WHERE id = ${req.params.id}
      RETURNING id, display_name, food_safety_verified, id_verified, verification_status
    `;
    res.json({ cook: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update verification' });
  }
});

router.patch('/cooks/:id/suspend', ...guard, async (req, res) => {
  try {
    const { suspended, reason } = req.body;
    const rows = await sql`
      UPDATE cook_profiles SET is_active = ${!suspended}, updated_at = NOW()
      WHERE id = ${req.params.id}
      RETURNING id, display_name, is_active
    `;
    if (reason) {
      await sql`
        INSERT INTO admin_actions (admin_user_id, target_type, target_id, action, reason)
        VALUES (${req.user.id}, 'cook', ${req.params.id}, ${suspended ? 'suspend' : 'reinstate'}, ${reason})
        ON CONFLICT DO NOTHING
      `.catch(() => {}); // table may not exist yet, ignore
    }
    res.json({ cook: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update cook status' });
  }
});

// ── Customers ────────────────────────────────────────────────

router.get('/customers', ...guard, async (req, res) => {
  try {
    const { q, limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT
        u.id, u.full_name, u.phone, u.email, u.is_active, u.created_at,
        COUNT(o.id) AS total_orders,
        COALESCE(SUM(o.total_amount),0) AS total_spent
      FROM users u
      LEFT JOIN orders o ON o.customer_id = u.id
      WHERE u.role = 'customer'
        AND (${q ? sql`(u.full_name ILIKE ${'%' + q + '%'} OR u.phone ILIKE ${'%' + q + '%'})` : sql`TRUE`})
      GROUP BY u.id
      ORDER BY u.created_at DESC
      LIMIT ${Math.min(Number(limit), 100)} OFFSET ${Number(offset)}
    `;
    const total = await sql`SELECT COUNT(*) FROM users WHERE role = 'customer'`;
    res.json({ customers: rows, total: Number(total[0].count) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch customers' });
  }
});

router.patch('/customers/:id/suspend', ...guard, async (req, res) => {
  try {
    const { suspended } = req.body;
    const rows = await sql`
      UPDATE users SET is_active = ${!suspended}, updated_at = NOW()
      WHERE id = ${req.params.id} AND role = 'customer'
      RETURNING id, full_name, phone, is_active
    `;
    res.json({ customer: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update customer status' });
  }
});

// ── Orders ───────────────────────────────────────────────────

router.get('/orders', ...guard, async (req, res) => {
  try {
    const { status, q, from, to, limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT
        o.*,
        c.display_name AS cook_name,
        u.full_name AS customer_name, u.phone AS customer_phone,
        mi.title AS item_title
      FROM orders o
      JOIN cook_profiles c ON c.id = o.cook_id
      JOIN users u ON u.id = o.customer_id
      LEFT JOIN menu_items mi ON mi.id = o.menu_item_id
      WHERE
        (${status ? sql`o.status = ${status}` : sql`TRUE`})
        AND (${q ? sql`(c.display_name ILIKE ${'%' + q + '%'} OR u.full_name ILIKE ${'%' + q + '%'} OR o.id::text ILIKE ${'%' + q + '%'})` : sql`TRUE`})
        AND (${from ? sql`o.created_at >= ${from}::timestamptz` : sql`TRUE`})
        AND (${to ? sql`o.created_at <= ${to}::timestamptz` : sql`TRUE`})
      ORDER BY o.created_at DESC
      LIMIT ${Math.min(Number(limit), 100)} OFFSET ${Number(offset)}
    `;
    const total = await sql`SELECT COUNT(*) FROM orders WHERE (${status ? sql`status = ${status}` : sql`TRUE`})`;
    res.json({ orders: rows, total: Number(total[0].count) });
  } catch (err) {
    console.error('admin orders error:', err);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

router.patch('/orders/:id/status', ...guard, async (req, res) => {
  try {
    const { status, note } = req.body;
    const rows = await sql`
      UPDATE orders SET status = ${status}, updated_at = NOW()
      WHERE id = ${req.params.id}
      RETURNING id, status, total_amount
    `;
    res.json({ order: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update order status' });
  }
});

router.post('/orders/:id/refund', ...guard, async (req, res) => {
  try {
    const { reason, amount } = req.body;
    const [order] = await sql`SELECT * FROM orders WHERE id = ${req.params.id}`;
    if (!order) return res.status(404).json({ error: 'Order not found' });

    let refund;
    if (order.status === 'cancelled') {
      refund = await refundCancelledOrder(sql, order, { reason: reason ?? 'Refunded by support' });
      if (!refund.refunded) {
        return res.status(refund.skipped ? 409 : 502).json({ error: refund.skipped === 'never paid'
          ? 'This order was never paid, so there is nothing to refund' : refund.skipped ? 'This order has already been refunded' : 'Refund failed', detail: refund.error });
      }
    } else {
      refund = await refundPaidOrder(sql, order.id, { amount, reason });
      if (!refund.refunded) return res.status(refund.status ?? 502).json({ error: refund.error ?? 'Refund failed' });
      notifyAndPush(order.customer_id, 'order_refunded', msg('order.refunded.title'), msg('order.refunded.body'),
        { order_id: order.id, refunded_to: refund.to, type: 'order_refunded' }).catch(() => {});
    }
    const [updated] = await sql`SELECT id, status, total_amount, customer_id, refund_amount FROM orders WHERE id = ${order.id}`;
    res.json({ order: updated, refund, message: 'Refund initiated' });
  } catch (err) {
    console.error('admin refund error:', err);
    res.status(500).json({ error: 'Failed to process refund' });
  }
});

// ── Payouts ──────────────────────────────────────────────────

router.get('/payouts', ...guard, async (req, res) => {
  try {
    const { status = 'pending', limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT cp.*, c.display_name AS cook_name, c.username AS cook_username, u.phone AS cook_phone
      FROM payouts cp
      JOIN cook_profiles c ON c.id = cp.cook_id
      JOIN users u ON u.id = c.user_id
      WHERE cp.status = ${status}
      ORDER BY cp.created_at DESC
      LIMIT ${Math.min(Number(limit), 100)} OFFSET ${Number(offset)}
    `;
    const total = await sql`SELECT COUNT(*), COALESCE(SUM(amount),0) AS total FROM payouts WHERE status = ${status}`;
    res.json({ payouts: rows, total: Number(total[0].count), total_amount: Number(total[0].total) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch payouts' });
  }
});

router.patch('/payouts/:id/process', ...guard, async (req, res) => {
  try {
    const { bank_reference } = req.body;
    const rows = await sql`
      UPDATE payouts
      SET status = 'completed', processed_at = NOW(), bank_reference = ${bank_reference ?? null}
      WHERE id = ${req.params.id} AND status = 'pending'
      RETURNING *
    `;
    if (!rows.length) return res.status(404).json({ error: 'Payout not found or already processed' });

    // A payout sent by hand is paid like one the gateway confirmed: what it
    // batched is paid out, not left queued forever.
    const batch = String(rows[0].id);
    await sql`UPDATE orders          SET payout_status = 'paid' WHERE payout_batch_id = ${rows[0].id}`;
    await sql`UPDATE tips            SET payout_status = 'paid' WHERE payout_batch_id = ${batch}`;
    await sql`UPDATE meal_plan_meals SET payout_status = 'paid' WHERE payout_batch_id = ${batch}`;
    await sql`UPDATE creator_sales   SET payout_status = 'paid' WHERE payout_batch_id = ${batch}`;

    const [payoutCook] = await sql`SELECT user_id FROM cook_profiles WHERE id = ${rows[0].cook_id}`.catch(() => []);
    if (payoutCook) {
      await insertNotification(payoutCook.user_id, 'payout_processed', msg('payout.sent.title'),
        msg('payout.sent.body', { amount: `${rows[0].currency_code} ${rows[0].amount}` }),
        { payout_id: rows[0].id }).catch(() => {});
    }

    res.json({ payout: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to process payout' });
  }
});

// ── Reviews ──────────────────────────────────────────────────

router.get('/reviews', ...guard, async (req, res) => {
  try {
    const { flagged, q, limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT
        r.*,
        c.display_name AS cook_name,
        u.full_name AS customer_name
      FROM reviews r
      JOIN cook_profiles c ON c.id = r.cook_id
      JOIN users u ON u.id = r.customer_id
      WHERE
        (${flagged === 'true' ? sql`r.is_flagged = true` : sql`TRUE`})
        AND (${q ? sql`(r.comment ILIKE ${'%' + q + '%'} OR u.full_name ILIKE ${'%' + q + '%'})` : sql`TRUE`})
      ORDER BY r.created_at DESC
      LIMIT ${Math.min(Number(limit), 100)} OFFSET ${Number(offset)}
    `;
    res.json({ reviews: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch reviews' });
  }
});

router.delete('/reviews/:id', ...guard, async (req, res) => {
  try {
    await sql`DELETE FROM reviews WHERE id = ${req.params.id}`;
    res.json({ message: 'Review removed' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove review' });
  }
});

router.patch('/reviews/:id/flag', ...guard, async (req, res) => {
  try {
    const { flagged } = req.body;
    const rows = await sql`
      UPDATE reviews SET is_flagged = ${flagged}, updated_at = NOW()
      WHERE id = ${req.params.id} RETURNING id, is_flagged
    `;
    res.json({ review: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to flag review' });
  }
});

// ── Platform config ──────────────────────────────────────────

router.get('/config', ...guard, async (req, res) => {
  try {
    const rows = await sql`SELECT * FROM country_config ORDER BY country_code`;
    res.json({
      platform_fee_rate: Number(process.env.PLATFORM_FEE_RATE ?? 0.0375),
      country_configs: rows,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch config' });
  }
});

// ── Dispute queue ────────────────────────────────────────────

router.get('/disputes', ...guard, async (req, res) => {
  try {
    const { status, limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT d.*,
             u.full_name AS customer_name,
             cp.display_name AS cook_name,
             o.total_amount AS order_total, o.currency_code
      FROM disputes d
      JOIN users u ON u.id = d.customer_id
      JOIN cook_profiles cp ON cp.id = d.cook_id
      JOIN orders o ON o.id = d.order_id
      WHERE (${status ? sql`d.status = ${status}` : sql`TRUE`})
      ORDER BY d.sla_deadline ASC
      LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
    `;
    const total = await sql`SELECT COUNT(*) FROM disputes WHERE (${status ? sql`status = ${status}` : sql`TRUE`})`;
    res.json({ disputes: rows, total: Number(total[0].count) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch disputes' });
  }
});

router.patch('/disputes/:id/resolve', ...guard, async (req, res) => {
  try {
    const r = await resolveDispute(sql, req.params.id, { ...req.body, adminId: req.user.id });
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ dispute: r.dispute, refund: r.refund });
  } catch (err) {
    console.error('dispute resolve:', err);
    res.status(500).json({ error: 'Failed to resolve dispute' });
  }
});

router.patch('/disputes/:id/escalate', ...guard, async (req, res) => {
  try {
    const [updated] = await sql`
      UPDATE disputes SET status = 'escalated', escalated_at = NOW(), updated_at = NOW()
      WHERE id = ${req.params.id} RETURNING *
    `;
    if (!updated) return res.status(404).json({ error: 'Dispute not found' });
    res.json({ dispute: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to escalate' });
  }
});

// ── Verification queue ────────────────────────────────────────

router.get('/verifications', ...guard, async (req, res) => {
  try {
    const { status = 'pending', limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT vs.*, cp.display_name AS cook_name, cp.avatar_url AS cook_avatar, u.phone
      FROM verification_submissions vs
      JOIN cook_profiles cp ON cp.id = vs.cook_id
      JOIN users u ON u.id = cp.user_id
      WHERE vs.status = ${status}
      ORDER BY vs.submitted_at ASC
      LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
    `;
    const total = await sql`SELECT COUNT(*) FROM verification_submissions WHERE status = ${status}`;
    res.json({ submissions: rows, total: Number(total[0].count) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch verifications' });
  }
});

router.patch('/verifications/:id/approve', ...guard, async (req, res) => {
  try {
    const { review_notes, expires_at } = req.body;
    const [updated] = await sql`
      UPDATE verification_submissions SET
        status = 'approved',
        review_notes = ${review_notes ?? null},
        expires_at = ${expires_at ?? null}::date,
        reviewed_at = NOW(),
        reviewed_by = ${req.user.id}
      WHERE id = ${req.params.id}
      RETURNING *
    `;
    if (!updated) return res.status(404).json({ error: 'Submission not found' });
    res.json({ submission: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to approve' });
  }
});

router.patch('/verifications/:id/reject', ...guard, async (req, res) => {
  try {
    const { review_notes } = req.body;
    const [updated] = await sql`
      UPDATE verification_submissions SET
        status = 'rejected',
        review_notes = ${review_notes ?? null},
        reviewed_at = NOW(),
        reviewed_by = ${req.user.id}
      WHERE id = ${req.params.id}
      RETURNING *
    `;
    if (!updated) return res.status(404).json({ error: 'Submission not found' });
    res.json({ submission: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to reject' });
  }
});

// ── Content moderation queue ──────────────────────────────────

router.get('/moderation', ...guard, async (req, res) => {
  try {
    const { limit = 50, offset = 0 } = req.query;
    const [flaggedReviews, reportedPosts, galleryReports, contentReports] = await Promise.all([
      sql`
        SELECT r.id, r.body AS comment, r.rating, r.report_reason, r.reported,
               r.created_at, 'review' AS entity_type,
               u.full_name AS reporter_name, cp.display_name AS cook_name
        FROM reviews r
        JOIN users u ON u.id = r.customer_id
        JOIN cook_profiles cp ON cp.id = r.cook_id
        WHERE r.reported = true
        ORDER BY r.created_at DESC LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
      `,
      sql`
        SELECT p.id, p.body, p.post_type, p.created_at, 'post' AS entity_type,
               cp.display_name AS cook_name
        FROM cook_diary_posts p
        JOIN cook_profiles cp ON cp.id = p.cook_id
        WHERE p.status = 'flagged'
        ORDER BY p.created_at DESC LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
      `.catch(() => []),
      // Open gallery reports, one row per reported album or photo.
      sql`
        SELECT COALESCE(gr.album_id, gr.photo_id) AS id,
               CASE WHEN gr.album_id IS NOT NULL THEN 'gallery_album' ELSE 'gallery_photo' END AS entity_type,
               COALESCE(a.name, pa.name) AS album_name,
               COALESCE(p.url, (SELECT gp.url FROM gallery_photos gp WHERE gp.album_id = a.id
                                ORDER BY gp.sort_order, gp.created_at DESC LIMIT 1)) AS photo_url,
               cp.display_name AS cook_name,
               count(*)::int AS report_count,
               array_agg(gr.reason ORDER BY gr.created_at DESC) AS reasons,
               max(gr.created_at) AS created_at
        FROM gallery_reports gr
        LEFT JOIN gallery_albums a ON a.id = gr.album_id
        LEFT JOIN gallery_photos p ON p.id = gr.photo_id
        LEFT JOIN gallery_albums pa ON pa.id = p.album_id
        JOIN cook_profiles cp ON cp.id = COALESCE(a.cook_id, p.cook_id)
        WHERE gr.resolved_at IS NULL
        GROUP BY gr.album_id, gr.photo_id, a.name, pa.name, p.url, a.id, cp.display_name
        ORDER BY max(gr.created_at) DESC LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
      `.catch(() => []),
      // Open reports on kitchens, users, posts, replies, reviews and stories
      // (routes/reports.js), one row per reported item.
      sql`
        SELECT cr.target_type, cr.target_id,
               count(*)::int AS report_count,
               array_agg(cr.reason ORDER BY cr.created_at DESC) AS reasons,
               array_remove(array_agg(cr.details ORDER BY cr.created_at DESC), NULL) AS details,
               max(cr.created_at) AS created_at,
               (array_agg(cr.owner_id))[1] AS owner_id,
               (SELECT full_name FROM users WHERE id = (array_agg(cr.owner_id))[1]) AS owner_name
        FROM content_reports cr
        WHERE cr.resolved_at IS NULL
        GROUP BY cr.target_type, cr.target_id
        ORDER BY max(cr.created_at) DESC LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
      `.catch(() => []),
    ]);
    // A preview of each reported item; removed = it no longer exists.
    const { TARGETS } = require('./reports');
    await Promise.all(contentReports.map(async (r) => {
      const rows = await TARGETS[r.target_type](r.target_id).catch(() => []);
      r.preview = rows[0]?.preview ?? null;
      r.removed = !rows.length;
    }));
    res.json({ flagged_reviews: flaggedReviews, reported_posts: reportedPosts, gallery_reports: galleryReports, content_reports: contentReports });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch moderation queue' });
  }
});

router.patch('/moderation/reviews/:id/dismiss', ...guard, async (req, res) => {
  try {
    await sql`UPDATE reviews SET reported = false, report_reason = null WHERE id = ${req.params.id}`;
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to dismiss' });
  }
});

router.delete('/moderation/reviews/:id', ...guard, async (req, res) => {
  try {
    await sql`DELETE FROM reviews WHERE id = ${req.params.id}`;
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete review' });
  }
});

// Gallery: :type is 'album' or 'photo'. Hide takes the item off the public
// profile (the creator still sees it, marked hidden); both close its reports.
router.patch('/moderation/gallery/:type/:id/:action', ...guard, async (req, res) => {
  const { type, id, action } = req.params;
  if (!['album', 'photo'].includes(type) || !['hide', 'unhide', 'dismiss'].includes(action)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid moderation action' });
  }
  try {
    const col = type === 'album' ? sql`album_id` : sql`photo_id`;
    const table = type === 'album' ? sql`gallery_albums` : sql`gallery_photos`;
    await sql.begin(async (tx) => {
      if (action !== 'dismiss') {
        const hide = action === 'hide';
        const rows = await tx`UPDATE ${table} SET is_hidden = ${hide}, hidden_at = ${hide ? sql`NOW()` : null}
                              WHERE id = ${id} RETURNING id`;
        if (!rows.length) throw Object.assign(new Error('Not found'), { status: 404 });
        await tx`INSERT INTO admin_actions (admin_user_id, target_type, target_id, action, reason)
                 VALUES (${req.user.id}, ${'gallery_' + type}, ${id}, ${action}, ${req.body?.reason ?? null})
                 ON CONFLICT DO NOTHING`;
      }
      if (action !== 'unhide') {
        await tx`UPDATE gallery_reports SET resolved_at = NOW(), resolution = ${action === 'hide' ? 'hidden' : 'dismissed'}
                 WHERE ${col} = ${id} AND resolved_at IS NULL`;
      }
    });
    res.json({ ok: true });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('PATCH /admin/moderation/gallery:', err);
    res.status(500).json({ error: 'Failed to moderate gallery item' });
  }
});

// Content reports (routes/reports.js): dismiss closes the item's open reports;
// remove takes the content down first (posts hidden, replies/reviews/stories
// deleted). Kitchens and users can only be dismissed here.
router.patch('/moderation/reports/:type/:id/:action', ...guard, async (req, res) => {
  const { type, id, action } = req.params;
  const { TARGETS, REMOVE } = require('./reports');
  if (!TARGETS[type] || !['dismiss', 'remove'].includes(action)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Invalid moderation action' });
  }
  if (action === 'remove' && !REMOVE[type]) {
    return res.status(400).json({ error: 'This can only be dismissed here' });
  }
  try {
    await sql.begin(async (tx) => {
      if (action === 'remove') {
        await REMOVE[type](tx, id);
        await tx`INSERT INTO admin_actions (admin_user_id, target_type, target_id, action, reason)
                 VALUES (${req.user.id}, ${type}, ${id}, 'remove', ${req.body?.reason ?? null})
                 ON CONFLICT DO NOTHING`;
      }
      await tx`UPDATE content_reports
               SET resolved_at = NOW(), resolution = ${action === 'remove' ? 'removed' : 'dismissed'}, resolved_by = ${req.user.id}
               WHERE target_type = ${type} AND target_id = ${id} AND resolved_at IS NULL`;
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('PATCH /admin/moderation/reports:', err);
    res.status(500).json({ error: 'Failed to moderate report' });
  }
});

// ── Fraud dashboard ───────────────────────────────────────────

router.get('/fraud', ...guard, async (req, res) => {
  try {
    const [
      highDisputes,
      refundRate,
      suspiciousOrders,
      fraudSignals,
      payoutAbuse,
      duplicateAccounts,
      velocityBreaches,
      highRiskUsers,
    ] = await Promise.all([
      // Cooks with 3+ disputes in 30 days
      sql`
        SELECT cp.id, cp.display_name, COUNT(d.id) AS dispute_count,
               cp.reliability_score, cp.average_rating
        FROM cook_profiles cp
        JOIN disputes d ON d.cook_id = cp.id
        WHERE d.created_at >= NOW() - INTERVAL '30 days'
        GROUP BY cp.id, cp.display_name, cp.reliability_score, cp.average_rating
        HAVING COUNT(d.id) >= 3
        ORDER BY dispute_count DESC LIMIT 20
      `,
      // Refund rate
      sql`
        SELECT
          COUNT(*) FILTER (WHERE status = 'refunded') AS refunded,
          COUNT(*) AS total,
          ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'refunded') / NULLIF(COUNT(*),0), 2) AS rate
        FROM orders
        WHERE created_at >= NOW() - INTERVAL '30 days'
      `,
      // Large orders (possible fake)
      sql`
        SELECT o.id, o.total_amount, o.currency_code, o.status, o.created_at,
               u.full_name AS customer_name, cp.display_name AS cook_name
        FROM orders o
        JOIN users u ON u.id = o.customer_id
        JOIN cook_profiles cp ON cp.id = o.cook_id
        WHERE o.total_amount > 500000
          AND o.created_at >= NOW() - INTERVAL '7 days'
        ORDER BY o.total_amount DESC LIMIT 10
      `,
      // Open fraud signals
      sql`
        SELECT fs.*, u.full_name, u.phone, u.account_risk_level
        FROM fraud_signals fs
        LEFT JOIN users u ON u.id = fs.user_id
        WHERE fs.resolved = false
        ORDER BY
          CASE fs.severity WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
          fs.created_at DESC
        LIMIT 50
      `.catch(() => []),
      // Payout abuse: cooks requesting payout immediately after delivery
      sql`
        SELECT cp.display_name, COUNT(p.id) AS payout_count,
               COALESCE(SUM(p.amount), 0) AS total_withdrawn,
               MAX(p.created_at) AS last_payout
        FROM payouts p
        JOIN cook_profiles cp ON cp.id = p.cook_id
        WHERE p.created_at >= NOW() - INTERVAL '7 days'
        GROUP BY cp.id, cp.display_name
        HAVING COUNT(p.id) >= 3
        ORDER BY payout_count DESC LIMIT 10
      `.catch(() => []),
      // Duplicate accounts: multiple users with same phone prefix (heuristic)
      sql`
        SELECT LEFT(phone, 11) AS phone_base, COUNT(*) AS account_count,
               ARRAY_AGG(full_name) AS names
        FROM users
        WHERE created_at >= NOW() - INTERVAL '90 days'
          AND phone IS NOT NULL
        GROUP BY LEFT(phone, 11)
        HAVING COUNT(*) >= 2
        ORDER BY account_count DESC LIMIT 10
      `.catch(() => []),
      // Velocity: customers with 5+ orders in 24h (possible fake order ring)
      sql`
        SELECT u.id, u.full_name, u.phone, COUNT(o.id) AS order_count,
               COALESCE(SUM(o.total_amount), 0) AS total_spent
        FROM orders o
        JOIN users u ON u.id = o.customer_id
        WHERE o.created_at >= NOW() - INTERVAL '24 hours'
          AND o.status NOT IN ('cancelled','refunded')
        GROUP BY u.id, u.full_name, u.phone
        HAVING COUNT(o.id) >= 5
        ORDER BY order_count DESC LIMIT 10
      `.catch(() => []),
      // High risk users
      sql`
        SELECT u.id, u.full_name, u.phone, u.account_risk_level,
               u.fraud_flagged, u.fraud_flagged_at, u.created_at
        FROM users u
        WHERE u.account_risk_level IN ('high','critical')
           OR u.fraud_flagged = true
        ORDER BY
          CASE u.account_risk_level WHEN 'critical' THEN 1 WHEN 'high' THEN 2 ELSE 3 END,
          u.fraud_flagged_at DESC NULLS LAST
        LIMIT 20
      `.catch(() => []),
    ]);

    res.json({
      high_dispute_cooks:  highDisputes,
      refund_rate:         refundRate[0],
      large_orders:        suspiciousOrders,
      fraud_signals:       fraudSignals,
      payout_abuse:        payoutAbuse,
      duplicate_accounts:  duplicateAccounts,
      velocity_breaches:   velocityBreaches,
      high_risk_users:     highRiskUsers,
    });
  } catch (err) {
    console.error('admin fraud:', err);
    res.status(500).json({ error: 'Failed to fetch fraud data' });
  }
});

// ── Fraud signal management ───────────────────────────────────

router.post('/fraud/signals', ...guard, async (req, res) => {
  try {
    const { user_id, signal_type, severity, details } = req.body;
    if (!user_id || !signal_type) {
      return res.status(400).json({ error: 'user_id and signal_type required' });
    }
    const validTypes = ['rapid_refunds','fake_order','payout_abuse','duplicate_account','velocity_breach','chargeback_abuse','multi_device','suspicious_ip'];
    if (!validTypes.includes(signal_type)) {
      return res.status(400).json({ error: 'Invalid signal_type' });
    }
    const [signal] = await sql`
      INSERT INTO fraud_signals (user_id, signal_type, severity, details, auto_detected)
      VALUES (${user_id}, ${signal_type}, ${severity ?? 'medium'}, ${sql.json(details ?? {})}::jsonb, false)
      RETURNING *
    `;
    // Escalate risk level
    if (severity === 'critical' || severity === 'high') {
      await sql`UPDATE users SET account_risk_level = ${severity}, fraud_flagged = true, fraud_flagged_at = NOW() WHERE id = ${user_id}`;
    }
    res.status(201).json({ signal });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create fraud signal' });
  }
});

router.patch('/fraud/signals/:id/resolve', ...guard, async (req, res) => {
  try {
    const { resolution_note } = req.body;
    const [signal] = await sql`
      UPDATE fraud_signals SET
        resolved = true, resolved_by = ${req.user.id},
        resolved_at = NOW(), resolution_note = ${resolution_note ?? null}
      WHERE id = ${req.params.id}
      RETURNING *
    `;
    if (!signal) return res.status(404).json({ error: 'Signal not found' });
    res.json({ signal });
  } catch (err) {
    res.status(500).json({ error: 'Failed to resolve signal' });
  }
});

router.patch('/fraud/users/:id/risk-level', ...guard, async (req, res) => {
  try {
    const { risk_level, flagged } = req.body;
    const valid = ['low','medium','high','critical'];
    if (risk_level && !valid.includes(risk_level)) return res.status(400).json({ error: 'Invalid risk_level' });
    const [user] = await sql`
      UPDATE users SET
        account_risk_level = COALESCE(${risk_level ?? null}, account_risk_level),
        fraud_flagged      = COALESCE(${flagged ?? null}, fraud_flagged),
        fraud_flagged_at   = CASE WHEN ${flagged ?? null} = true THEN NOW() ELSE fraud_flagged_at END
      WHERE id = ${req.params.id}
      RETURNING id, full_name, account_risk_level, fraud_flagged
    `;
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update risk level' });
  }
});

// ── Platform settings ─────────────────────────────────────────

router.get('/settings', ...guard, async (req, res) => {
  res.json({
    platform_fee_rate:   Number(process.env.PLATFORM_FEE_RATE ?? 0.0375),
    min_order_amount:    Number(process.env.MIN_ORDER_AMOUNT ?? 1000),
    max_delivery_radius: Number(process.env.MAX_DELIVERY_RADIUS_KM ?? 20),
    dispute_sla_hours:   Number(process.env.DISPUTE_SLA_HOURS ?? 48),
    escrow_hold_days:    Number(process.env.ESCROW_HOLD_DAYS ?? 3),
    max_refund_days:     Number(process.env.MAX_REFUND_DAYS ?? 7),
  });
});

// ── Refund queue ──────────────────────────────────────────────

router.get('/refunds', ...guard, async (req, res) => {
  try {
    const { limit = 50, offset = 0 } = req.query;
    const rows = await sql`
      SELECT d.id AS dispute_id, d.refund_amount, d.resolution_type,
             d.resolved_at, d.order_id,
             o.total_amount, o.currency_code, o.flutterwave_tx_ref AS payment_tx_ref,
             u.full_name AS customer_name, u.phone AS customer_phone
      FROM disputes d
      JOIN orders o ON o.id = d.order_id
      JOIN users u ON u.id = d.customer_id
      WHERE d.status = 'resolved'
        AND d.resolution_type IN ('full_refund','partial_refund')
      ORDER BY d.resolved_at DESC
      LIMIT ${Math.min(+limit, 100)} OFFSET ${+offset}
    `;
    const total = await sql`
      SELECT COUNT(*) FROM disputes
      WHERE status = 'resolved' AND resolution_type IN ('full_refund','partial_refund')
    `;
    res.json({ refunds: rows, total: Number(total[0].count) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch refunds' });
  }
});

// ── Dispatch console ──────────────────────────────────────────────────────────

router.get('/dispatch', ...guard, async (req, res) => {
  try {
    const [unassignedOrders, availableRiders] = await Promise.all([
      sql`
        SELECT o.id, o.status, o.total_amount, o.delivery_address,
               o.delivery_fee, o.created_at,
               cp.display_name AS cook_name, cp.location AS cook_address,
               u.full_name AS customer_name, u.phone AS customer_phone,
               mi.title AS item_title
        FROM orders o
        JOIN cook_profiles cp ON cp.id = o.cook_id
        JOIN users u ON u.id = o.customer_id
        LEFT JOIN LATERAL (
          SELECT m.title
          FROM menu_items m
          WHERE m.id = o.menu_item_id
          LIMIT 1
        ) mi ON true
        WHERE o.status IN ('ready','preparing')
          AND o.assigned_rider_id IS NULL
          AND o.delivery_address IS NOT NULL
        ORDER BY o.created_at ASC
        LIMIT 50
      `,
      sql`
        SELECT rp.id, rp.vehicle_type,
               u.full_name AS rider_name, u.phone AS rider_phone
        FROM rider_profiles rp
        JOIN users u ON u.id = rp.user_id
        WHERE rp.status = 'approved' AND rp.is_available = true
        ORDER BY rp.updated_at DESC
        LIMIT 50
      `.catch(() => []),
    ]);
    res.json({ orders: unassignedOrders, riders: availableRiders });
  } catch (err) {
    console.error('GET /admin/dispatch:', err);
    res.status(500).json({ error: 'Failed to fetch dispatch data' });
  }
});

router.post('/dispatch/assign', ...guard, async (req, res) => {
  try {
    const { order_id, rider_profile_id } = req.body;
    if (!order_id || !rider_profile_id) {
      return res.status(400).json({ error: 'order_id and rider_profile_id required' });
    }

    const orders = await sql`SELECT * FROM orders WHERE id = ${order_id}`;
    if (!orders.length) return res.status(404).json({ error: 'Order not found' });
    const order = orders[0];
    if (!['ready', 'preparing'].includes(order.status)) {
      return res.status(409).json({ error: `Order is '${order.status}', cannot dispatch` });
    }

    const riders = await sql`
      SELECT rp.*, u.full_name, u.phone FROM rider_profiles rp
      JOIN users u ON u.id = rp.user_id
      WHERE rp.id = ${rider_profile_id} AND rp.status = 'approved'
    `;
    if (!riders.length) return res.status(404).json({ error: 'Rider not found or not approved' });
    const rider = riders[0];

    const [updated] = await sql`
      UPDATE orders SET
        assigned_rider_id = ${rider_profile_id},
        status = 'rider_assigned',
        updated_at = NOW()
      WHERE id = ${order_id}
      RETURNING *
    `;

    // Notify rider
    const { notifyAndPush } = require('../services/push');
    notifyAndPush(rider.user_id, 'order_assigned', msg('delivery.assigned.title'),
      updated.delivery_address
        ? msg('delivery.assigned.body', { address: updated.delivery_address })
        : msg('delivery.assigned.body_no_address'),
      { type: 'order_assigned', order_id }
    ).catch(() => {});

    res.json({ order: updated, rider });
  } catch (err) {
    console.error('POST /admin/dispatch/assign:', err);
    res.status(500).json({ error: 'Failed to assign rider' });
  }
});

// ── GET /api/admin/riders/earnings — all riders + earnings for admin ────────────
router.get('/riders/earnings', ...guard, async (req, res) => {
  try {
    const rows = await sql`
      SELECT
        rp.id,
        u.full_name,
        u.phone,
        rp.vehicle_type,
        rp.status,
        rp.is_available,
        rp.total_deliveries,
        fo.business_name             AS fleet_name,
        COALESCE(w.total_gross, 0)   AS week_gross,
        COALESCE(w.week_count, 0)    AS week_deliveries,
        COALESCE(a.total_gross, 0)   AS all_time_gross,
        rp.created_at
      FROM rider_profiles rp
      JOIN users u ON u.id = rp.user_id
      LEFT JOIN fleet_operators fo ON fo.id = rp.fleet_operator_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS week_count, COALESCE(SUM(o.delivery_fee), 0) AS total_gross
        FROM orders o
        WHERE o.assigned_rider_id = rp.id
          AND o.status IN ('delivered','completed')
          AND o.delivered_at >= NOW() - INTERVAL '7 days'
      ) w ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(o.delivery_fee), 0) AS total_gross
        FROM orders o
        WHERE o.assigned_rider_id = rp.id AND o.status IN ('delivered','completed')
      ) a ON true
      ORDER BY a.total_gross DESC
      LIMIT 200
    `;
    res.json({ riders: rows });
  } catch (err) {
    console.error('GET /admin/riders/earnings:', err);
    res.status(500).json({ error: 'Failed to fetch rider earnings' });
  }
});

module.exports = router;
