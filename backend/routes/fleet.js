const express  = require('express');
const router   = express.Router();
const { authenticate, requireRole } = require('../middleware/auth');
const { sql }  = require('../supabase/db');
const { notifyAndPush } = require('../services/push');
const { msg } = require('../notifications/i18n');

/** "Your application was not approved[: reason]" — the reason is the reviewer's own words. */
const rejectedBody = reason =>
  reason ? msg('application.rejected.body_reason', { reason }) : msg('application.rejected.body');
const { orchestrator } = require('../payments/orchestrator');
const { publicIdTypes, validateId } = require('../utils/nationalIds');
const { storePrivateImage, privateImageUrl } = require('../utils/privateDocuments');

// ── POST /api/fleet/operators ────────────────────────────────────────────────
// Register a new fleet operator (company or individual owning multiple vehicles).
router.post('/operators', authenticate, async (req, res) => {
  try {
    const {
      operator_type,         // 'company' | 'individual'
      business_name,
      contact_name,
      contact_phone,
      contact_email,
      vehicle_types,         // ['bike','bicycle']
      vehicle_count,
      service_areas,         // ['Ikeja','Victoria Island',...]
      id_document_url,
      vehicle_docs_url,
      insurance_url,
      bank_name,
      bank_account_number,
      bank_account_name,
      bank_code,
    } = req.body;

    if (!operator_type || !business_name || !contact_name || !contact_phone) {
      return res.status(400).json({ error: 'operator_type, business_name, contact_name and contact_phone are required' });
    }
    if (!['company', 'individual'].includes(operator_type)) {
      return res.status(400).json({ error: 'operator_type must be company or individual' });
    }
    if (!vehicle_types?.length) {
      return res.status(400).json({ error: 'At least one vehicle_type is required' });
    }

    // Prevent duplicate pending application
    const existing = await sql`
      SELECT id FROM fleet_operators
      WHERE user_id = ${req.user.id} AND status IN ('pending','approved')
      LIMIT 1
    `;
    if (existing.length) {
      return res.status(409).json({ error: 'You already have a fleet operator application', id: existing[0].id });
    }

    const [op] = await sql`
      INSERT INTO fleet_operators (
        user_id, operator_type, business_name, contact_name, contact_phone, contact_email,
        vehicle_types, vehicle_count, service_areas,
        id_document_url, vehicle_docs_url, insurance_url,
        bank_name, bank_account_number, bank_account_name, bank_code,
        status
      ) VALUES (
        ${req.user.id}, ${operator_type}, ${business_name}, ${contact_name}, ${contact_phone},
        ${contact_email ?? null},
        ${vehicle_types}::text[], ${vehicle_count ?? 1}, ${service_areas ?? []}::text[],
        ${id_document_url ?? null}, ${vehicle_docs_url ?? null}, ${insurance_url ?? null},
        ${bank_name ?? null}, ${bank_account_number ?? null}, ${bank_account_name ?? null}, ${bank_code ?? null},
        'pending'
      )
      RETURNING *
    `;

    res.status(201).json({ fleet_operator: op });
  } catch (err) {
    console.error('POST /fleet/operators:', err);
    res.status(500).json({ error: 'Failed to register fleet operator' });
  }
});

// ── GET /api/fleet/operators/me ──────────────────────────────────────────────
// Get the current user's fleet operator application.
router.get('/operators/me', authenticate, async (req, res) => {
  try {
    const rows = await sql`
      SELECT fo.*,
        (SELECT COUNT(*)::int FROM rider_profiles rp WHERE rp.fleet_operator_id = fo.id) AS rider_count,
        (SELECT COUNT(*)::int FROM fleet_vehicles fv WHERE fv.fleet_operator_id = fo.id) AS vehicle_count_actual
      FROM fleet_operators fo
      WHERE fo.user_id = ${req.user.id}
      ORDER BY fo.created_at DESC
      LIMIT 1
    `;
    if (!rows.length) return res.status(404).json({ error: 'No fleet operator application found' });
    res.json({ fleet_operator: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch fleet operator' });
  }
});

// ── POST /api/fleet/riders ───────────────────────────────────────────────────
// Register a solo rider or a rider under a fleet operator.
router.post('/riders', authenticate, async (req, res) => {
  try {
    const {
      fleet_operator_id,     // null = solo rider
      full_name,
      phone,
      vehicle_type,          // 'bike' | 'bicycle'
      vehicle_plate,
      government_id_url,
      vehicle_registration_url,
      service_areas,
      bank_name,
      bank_account_number,
      bank_account_name,
      bank_code,
    } = req.body;

    if (!full_name || !phone || !vehicle_type) {
      return res.status(400).json({ error: 'full_name, phone and vehicle_type are required' });
    }
    if (!['bike', 'bicycle'].includes(vehicle_type)) {
      return res.status(400).json({ error: 'vehicle_type must be bike or bicycle' });
    }

    // Prevent duplicate pending application
    const existing = await sql`
      SELECT id FROM rider_profiles
      WHERE user_id = ${req.user.id} AND status IN ('pending','approved')
      LIMIT 1
    `;
    if (existing.length) {
      return res.status(409).json({ error: 'You already have a rider application', id: existing[0].id });
    }

    // If fleet_operator_id provided, verify it's approved
    if (fleet_operator_id) {
      const op = await sql`SELECT id, status FROM fleet_operators WHERE id = ${fleet_operator_id} LIMIT 1`;
      if (!op.length) return res.status(404).json({ error: 'Fleet operator not found' });
      if (op[0].status !== 'approved') return res.status(400).json({ error: 'Fleet operator is not yet approved' });
    }

    const [rider] = await sql`
      INSERT INTO rider_profiles (
        user_id, fleet_operator_id,
        full_name, phone, vehicle_type, vehicle_plate,
        government_id_url, vehicle_registration_url,
        service_areas,
        bank_name, bank_account_number, bank_account_name, bank_code,
        status
      ) VALUES (
        ${req.user.id}, ${fleet_operator_id ?? null},
        ${full_name}, ${phone}, ${vehicle_type}, ${vehicle_plate ?? null},
        ${government_id_url ?? null}, ${vehicle_registration_url ?? null},
        ${service_areas ?? []}::text[],
        ${bank_name ?? null}, ${bank_account_number ?? null}, ${bank_account_name ?? null}, ${bank_code ?? null},
        'pending'
      )
      RETURNING *
    `;

    res.status(201).json({ rider });
  } catch (err) {
    console.error('POST /fleet/riders:', err);
    res.status(500).json({ error: 'Failed to register rider' });
  }
});

// ── GET /api/fleet/riders/me ─────────────────────────────────────────────────
router.get('/riders/me', authenticate, async (req, res) => {
  try {
    const rows = await sql`
      SELECT rp.*, fo.business_name AS fleet_name
      FROM rider_profiles rp
      LEFT JOIN fleet_operators fo ON fo.id = rp.fleet_operator_id
      WHERE rp.user_id = ${req.user.id}
      ORDER BY rp.created_at DESC
      LIMIT 1
    `;
    if (!rows.length) return res.status(404).json({ error: 'No rider profile found' });
    res.json({ rider: rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch rider profile' });
  }
});

// ── GET /api/fleet/operators (admin) ─────────────────────────────────────────
router.get('/operators', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { status, limit = 30, offset = 0 } = req.query;
    const rows = await sql`
      SELECT fo.*,
        u.full_name AS applicant_name, u.email AS applicant_email,
        (SELECT COUNT(*)::int FROM rider_profiles rp WHERE rp.fleet_operator_id = fo.id) AS rider_count
      FROM fleet_operators fo
      LEFT JOIN users u ON u.id = fo.user_id
      WHERE (${status ?? null}::text IS NULL OR fo.status = ${status ?? null})
      ORDER BY fo.created_at DESC
      LIMIT ${Math.min(parseInt(limit), 100)} OFFSET ${parseInt(offset)}
    `;
    res.json({ fleet_operators: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch fleet operators' });
  }
});

// ── GET /api/fleet/riders (admin) ────────────────────────────────────────────
router.get('/riders', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { status, limit = 30, offset = 0 } = req.query;
    const rows = await sql`
      SELECT rp.*,
        u.full_name AS applicant_name, u.email AS applicant_email,
        fo.business_name AS fleet_name
      FROM rider_profiles rp
      LEFT JOIN users u ON u.id = rp.user_id
      LEFT JOIN fleet_operators fo ON fo.id = rp.fleet_operator_id
      WHERE (${status ?? null}::text IS NULL OR rp.status = ${status ?? null})
      ORDER BY rp.created_at DESC
      LIMIT ${Math.min(parseInt(limit), 100)} OFFSET ${parseInt(offset)}
    `;
    res.json({ riders: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch riders' });
  }
});

// ── PATCH /api/fleet/operators/:id/review (admin) ────────────────────────────
router.patch('/operators/:id/review', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { status, rejection_reason } = req.body;
    if (!['approved', 'rejected', 'suspended'].includes(status)) {
      return res.status(400).json({ error: 'status must be approved, rejected or suspended' });
    }

    const rows = await sql`SELECT * FROM fleet_operators WHERE id = ${req.params.id}`;
    if (!rows.length) return res.status(404).json({ error: 'Fleet operator not found' });

    const [updated] = await sql`
      UPDATE fleet_operators SET
        status           = ${status},
        rejection_reason = ${rejection_reason ?? null},
        approved_by      = ${status === 'approved' ? req.user.id : null},
        approved_at      = ${status === 'approved' ? new Date().toISOString() : null}::timestamptz,
        updated_at       = NOW()
      WHERE id = ${req.params.id}
      RETURNING *
    `;

    // Notify the operator
    if (rows[0].user_id) {
      const title = msg(status === 'approved' ? 'fleet.approved.title' : status === 'rejected' ? 'fleet.rejected.title' : 'fleet.suspended.title');
      const body  = status === 'approved'
        ? msg('fleet.approved.body')
        : status === 'rejected'
        ? rejectedBody(rejection_reason)
        : msg('fleet.suspended.body');
      notifyAndPush(rows[0].user_id, `fleet_${status}`, title, body, { type: `fleet_${status}` }).catch(() => {});
    }

    res.json({ fleet_operator: updated });
  } catch (err) {
    console.error('PATCH /fleet/operators/:id/review:', err);
    res.status(500).json({ error: 'Failed to review fleet operator' });
  }
});

// ── PATCH /api/fleet/riders/:id/review (admin) ───────────────────────────────
router.patch('/riders/:id/review', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { status, rejection_reason } = req.body;
    if (!['approved', 'rejected', 'suspended'].includes(status)) {
      return res.status(400).json({ error: 'status must be approved, rejected or suspended' });
    }

    const rows = await sql`SELECT * FROM rider_profiles WHERE id = ${req.params.id}`;
    if (!rows.length) return res.status(404).json({ error: 'Rider not found' });

    const [updated] = await sql`
      UPDATE rider_profiles SET
        status           = ${status},
        rejection_reason = ${rejection_reason ?? null},
        approved_by      = ${status === 'approved' ? req.user.id : null},
        approved_at      = ${status === 'approved' ? new Date().toISOString() : null}::timestamptz,
        updated_at       = NOW()
      WHERE id = ${req.params.id}
      RETURNING *
    `;

    if (rows[0].user_id) {
      const title = msg(status === 'approved' ? 'rider.approved.title' : 'rider.rejected.title');
      const body  = status === 'approved' ? msg('rider.approved.body') : rejectedBody(rejection_reason);
      notifyAndPush(rows[0].user_id, `rider_${status}`, title, body, { type: `rider_${status}` }).catch(() => {});
    }

    res.json({ rider: updated });
  } catch (err) {
    console.error('PATCH /fleet/riders/:id/review:', err);
    res.status(500).json({ error: 'Failed to review rider' });
  }
});

// ── GET /api/fleet/orders/available — orders available for a rider to claim ──
router.get('/orders/available', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT * FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    const rows = await sql`
      SELECT o.*, cp.display_name AS cook_name, cp.location AS cook_address
      FROM orders o
      LEFT JOIN cook_profiles cp ON cp.id = o.cook_id
      WHERE o.status = 'ready'
        AND o.logistics_type = 'foods_network'
        AND o.assigned_rider_id IS NULL
        AND o.delivery_address IS NOT NULL
        AND o.delivery_address != 'PICKUP'
      ORDER BY o.updated_at DESC
      LIMIT 20
    `;
    res.json({ orders: rows });
  } catch (err) {
    console.error('GET /fleet/orders/available:', err);
    res.status(500).json({ error: 'Failed to fetch available orders' });
  }
});

// ── GET /api/fleet/orders/mine — orders assigned to this rider ───────────────
router.get('/orders/mine', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT id FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    const rows = await sql`
      SELECT o.*, cp.display_name AS cook_name, cp.location AS cook_address
      FROM orders o
      LEFT JOIN cook_profiles cp ON cp.id = o.cook_id
      WHERE o.assigned_rider_id = ${rider[0].id}
        AND o.status IN ('ready','out_for_delivery','in_transit')
      ORDER BY o.updated_at DESC
    `;
    res.json({ orders: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch assigned orders' });
  }
});

// ── POST /api/fleet/orders/:id/claim — rider claims an available order ───────
router.post('/orders/:id/claim', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT id FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    const order = await sql`SELECT * FROM orders WHERE id = ${req.params.id} LIMIT 1`;
    if (!order.length) return res.status(404).json({ error: 'Order not found' });
    if (order[0].assigned_rider_id) return res.status(409).json({ error: 'Order already claimed by another rider' });
    if (order[0].status !== 'ready') return res.status(400).json({ error: 'Order is not in ready status' });

    const [updated] = await sql`
      UPDATE orders SET assigned_rider_id = ${rider[0].id}, updated_at = NOW()
      WHERE id = ${req.params.id} AND assigned_rider_id IS NULL
      RETURNING *
    `;
    if (!updated) return res.status(409).json({ error: 'Order was just claimed by someone else' });

    res.json({ order: updated });
  } catch (err) {
    console.error('POST /fleet/orders/:id/claim:', err);
    res.status(500).json({ error: 'Failed to claim order' });
  }
});

// ── POST /api/fleet/orders/:id/verify-collection-otp ─────────────────────────
// Rider enters the OTP the cook shows them to confirm pickup.
router.post('/orders/:id/verify-collection-otp', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT id FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    const { otp } = req.body;
    if (!otp) return res.status(400).json({ error: 'OTP is required' });

    const [order] = await sql`SELECT * FROM orders WHERE id = ${req.params.id} AND assigned_rider_id = ${rider[0].id} LIMIT 1`;
    if (!order) return res.status(404).json({ error: 'Order not found or not assigned to you' });
    if (!order.otp_enabled || !order.collection_otp) return res.status(400).json({ error: 'This order does not require a collection OTP' });
    if (order.collection_otp_verified_at) return res.status(400).json({ error: 'Collection OTP already verified' });
    if (otp !== order.collection_otp) return res.status(400).json({ error: 'Incorrect OTP. Please check with the cook.' });

    const [updated] = await sql`
      UPDATE orders SET
        collection_otp_verified_at = NOW(),
        status = 'out_for_delivery',
        updated_at = NOW()
      WHERE id = ${req.params.id}
      RETURNING *
    `;
    res.json({ order: updated });
  } catch (err) {
    console.error('POST /fleet/orders/:id/verify-collection-otp:', err);
    res.status(500).json({ error: 'Failed to verify collection OTP' });
  }
});

// ── POST /api/fleet/orders/:id/verify-delivery-otp ──────────────────────────
// Rider enters the OTP the customer shows them to confirm delivery.
router.post('/orders/:id/verify-delivery-otp', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT id FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    const { otp } = req.body;
    if (!otp) return res.status(400).json({ error: 'OTP is required' });

    const [order] = await sql`SELECT * FROM orders WHERE id = ${req.params.id} AND assigned_rider_id = ${rider[0].id} LIMIT 1`;
    if (!order) return res.status(404).json({ error: 'Order not found or not assigned to you' });
    if (!order.otp_enabled || !order.delivery_otp) return res.status(400).json({ error: 'This order does not require a delivery OTP' });
    if (order.delivery_otp_verified_at) return res.status(400).json({ error: 'Delivery OTP already verified' });
    if (otp !== order.delivery_otp) return res.status(400).json({ error: 'Incorrect OTP. Ask the customer to open the tracking screen.' });

    const now = new Date().toISOString();
    const { proof_photo_url } = req.body;
    const [updated] = await sql`
      UPDATE orders SET
        delivery_otp_verified_at = ${now}::timestamptz,
        status = 'delivered',
        delivered_at = ${now}::timestamptz,
        proof_photo_url = COALESCE(${proof_photo_url ?? null}, proof_photo_url),
        updated_at = NOW()
      WHERE id = ${req.params.id}
      RETURNING *
    `;

    // Update rider delivery count
    sql`UPDATE rider_profiles SET total_deliveries = total_deliveries + 1 WHERE id = ${rider[0].id}`.catch(() => {});

    res.json({ order: updated });
  } catch (err) {
    console.error('POST /fleet/orders/:id/verify-delivery-otp:', err);
    res.status(500).json({ error: 'Failed to verify delivery OTP' });
  }
});

// ── POST /api/fleet/orders/:id/skip-collection-otp ──────────────────────────
// Rider advances to out_for_delivery when OTP is not required.
router.post('/orders/:id/skip-collection-otp', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT id FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    const [order] = await sql`SELECT * FROM orders WHERE id = ${req.params.id} AND assigned_rider_id = ${rider[0].id} LIMIT 1`;
    if (!order) return res.status(404).json({ error: 'Order not found or not assigned to you' });
    if (order.otp_enabled) return res.status(400).json({ error: 'Collection OTP is required for this order' });

    const [updated] = await sql`
      UPDATE orders SET status = 'out_for_delivery', updated_at = NOW()
      WHERE id = ${req.params.id}
      RETURNING *
    `;
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to advance order' });
  }
});

// ── POST /api/fleet/orders/:id/skip-delivery-otp ────────────────────────────
// Rider marks delivered when OTP is not required.
router.post('/orders/:id/skip-delivery-otp', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT id FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    const [order] = await sql`SELECT * FROM orders WHERE id = ${req.params.id} AND assigned_rider_id = ${rider[0].id} LIMIT 1`;
    if (!order) return res.status(404).json({ error: 'Order not found or not assigned to you' });
    if (order.otp_enabled) return res.status(400).json({ error: 'Delivery OTP is required for this order' });

    const now = new Date().toISOString();
    const { proof_photo_url } = req.body;
    const [updated] = await sql`
      UPDATE orders SET
        status = 'delivered',
        delivered_at = ${now}::timestamptz,
        proof_photo_url = COALESCE(${proof_photo_url ?? null}, proof_photo_url),
        updated_at = NOW()
      WHERE id = ${req.params.id}
      RETURNING *
    `;
    sql`UPDATE rider_profiles SET total_deliveries = total_deliveries + 1 WHERE id = ${rider[0].id}`.catch(() => {});
    res.json({ order: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark delivered' });
  }
});

// ── GET /api/fleet/operators/me/earnings — fleet operator revenue dashboard ───
router.get('/operators/me/earnings', authenticate, async (req, res) => {
  try {
    const ops = await sql`SELECT * FROM fleet_operators WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!ops.length) return res.status(403).json({ error: 'Approved fleet operator account required' });
    const op = ops[0];

    const [aggregate, perRider, daily] = await Promise.all([
      // Total across all riders this week + all-time
      sql`
        SELECT
          COUNT(DISTINCT o.id)::int                                              AS total_deliveries,
          COALESCE(SUM(o.delivery_fee), 0)                                       AS total_gross,
          COUNT(DISTINCT o.id) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '7 days')::int AS week_deliveries,
          COALESCE(SUM(o.delivery_fee) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '7 days'), 0) AS week_gross,
          COUNT(DISTINCT rp.id)::int                                             AS rider_count,
          COUNT(DISTINCT rp.id) FILTER (WHERE rp.is_available = true)::int      AS active_riders
        FROM rider_profiles rp
        LEFT JOIN orders o ON o.assigned_rider_id = rp.id AND o.status IN ('delivered','completed')
        WHERE rp.fleet_operator_id = ${op.id}
      `,
      // Per-rider breakdown
      sql`
        SELECT
          rp.id,
          u.full_name,
          u.phone,
          rp.vehicle_type,
          rp.status,
          rp.is_available,
          rp.total_deliveries,
          COALESCE(SUM(o.delivery_fee), 0)                                                AS all_time_gross,
          COALESCE(SUM(o.delivery_fee) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '7 days'), 0) AS week_gross,
          COUNT(o.id) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '7 days')::int    AS week_deliveries
        FROM rider_profiles rp
        JOIN users u ON u.id = rp.user_id
        LEFT JOIN orders o ON o.assigned_rider_id = rp.id AND o.status IN ('delivered','completed')
        WHERE rp.fleet_operator_id = ${op.id}
        GROUP BY rp.id, u.full_name, u.phone, rp.vehicle_type, rp.status, rp.is_available, rp.total_deliveries
        ORDER BY all_time_gross DESC
      `,
      // 30-day daily aggregate
      sql`
        SELECT
          DATE_TRUNC('day', o.delivered_at)::date AS day,
          COUNT(o.id)::int                        AS deliveries,
          COALESCE(SUM(o.delivery_fee), 0)        AS gross
        FROM orders o
        JOIN rider_profiles rp ON rp.id = o.assigned_rider_id AND rp.fleet_operator_id = ${op.id}
        WHERE o.status IN ('delivered','completed')
          AND o.delivered_at >= NOW() - INTERVAL '30 days'
        GROUP BY 1 ORDER BY 1
      `,
    ]);

    res.json({
      operator: { id: op.id, business_name: op.business_name, status: op.status },
      aggregate: aggregate[0],
      per_rider: perRider,
      daily_breakdown: daily,
    });
  } catch (err) {
    console.error('GET /fleet/operators/me/earnings:', err);
    res.status(500).json({ error: 'Failed to fetch operator earnings' });
  }
});

// ── GET /api/fleet/earnings — rider earnings summary ─────────────────────────
router.get('/earnings', authenticate, async (req, res) => {
  try {
    const rider = await sql`SELECT * FROM rider_profiles WHERE user_id = ${req.user.id} AND status = 'approved' LIMIT 1`;
    if (!rider.length) return res.status(403).json({ error: 'Approved rider account required' });

    // Weekly deliveries (last 7 days)
    const thisWeek = await sql`
      SELECT COUNT(*)::int AS count, COALESCE(SUM(o.delivery_fee), 0) AS gross
      FROM orders o
      WHERE o.assigned_rider_id = ${rider[0].id}
        AND o.status IN ('delivered','completed')
        AND o.delivered_at >= NOW() - INTERVAL '7 days'
    `;
    // All-time
    const allTime = await sql`
      SELECT COUNT(*)::int AS count, COALESCE(SUM(o.delivery_fee), 0) AS gross
      FROM orders o
      WHERE o.assigned_rider_id = ${rider[0].id}
        AND o.status IN ('delivered','completed')
    `;
    // Last 30 days breakdown by day
    const daily = await sql`
      SELECT DATE_TRUNC('day', o.delivered_at)::date AS day,
             COUNT(*)::int AS deliveries,
             COALESCE(SUM(o.delivery_fee), 0) AS gross
      FROM orders o
      WHERE o.assigned_rider_id = ${rider[0].id}
        AND o.status IN ('delivered','completed')
        AND o.delivered_at >= NOW() - INTERVAL '30 days'
      GROUP BY 1 ORDER BY 1
    `;

    res.json({
      rider: {
        id: rider[0].id,
        full_name: rider[0].full_name,
        total_deliveries: rider[0].total_deliveries,
        status: rider[0].status,
      },
      this_week: thisWeek[0],
      all_time: allTime[0],
      daily_breakdown: daily,
    });
  } catch (err) {
    console.error('GET /fleet/earnings:', err);
    res.status(500).json({ error: 'Failed to fetch earnings' });
  }
});

// ── PATCH /api/fleet/riders/me/availability ─────────────────────────────────
router.patch('/riders/me/availability', authenticate, async (req, res) => {
  try {
    const { is_available } = req.body;
    const [updated] = await sql`
      UPDATE rider_profiles SET is_available = ${!!is_available}, updated_at = NOW()
      WHERE user_id = ${req.user.id} AND status = 'approved'
      RETURNING id, is_available
    `;
    if (!updated) return res.status(404).json({ error: 'Approved rider profile not found' });
    res.json({ is_available: updated.is_available });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update availability' });
  }
});

// ── POST /api/fleet/orders/:id/location — rider broadcasts GPS position ───────
router.post('/orders/:id/location', authenticate, async (req, res) => {
  try {
    const { latitude, longitude, heading, speed } = req.body;
    if (!latitude || !longitude) return res.status(400).json({ error: 'latitude and longitude required' });

    // Verify rider owns this order
    const orders = await sql`
      SELECT o.id FROM orders o
      JOIN rider_profiles rp ON rp.id = o.assigned_rider_id
      WHERE o.id = ${req.params.id} AND rp.user_id = ${req.user.id}
        AND o.status IN ('rider_assigned','picked_up','in_transit','out_for_delivery')
    `;
    if (!orders.length) return res.status(403).json({ error: 'Not your active order' });

    await sql`
      INSERT INTO rider_locations (order_id, rider_user_id, latitude, longitude, heading, speed)
      VALUES (${req.params.id}, ${req.user.id}, ${latitude}, ${longitude},
              ${heading ?? null}, ${speed ?? null})
      ON CONFLICT (order_id) DO UPDATE SET
        latitude = EXCLUDED.latitude,
        longitude = EXCLUDED.longitude,
        heading = EXCLUDED.heading,
        speed = EXCLUDED.speed,
        updated_at = NOW()
    `;

    res.json({ ok: true });
  } catch (err) {
    console.error('POST /fleet/orders/:id/location:', err);
    res.status(500).json({ error: 'Failed to update location' });
  }
});

// ── GET /api/fleet/orders/:id/location — customer polls rider GPS ─────────────
router.get('/orders/:id/location', authenticate, async (req, res) => {
  try {
    // Verify requester is the customer or the rider
    const orders = await sql`
      SELECT o.customer_id, o.cook_id, o.status, o.assigned_rider_id
      FROM orders o WHERE o.id = ${req.params.id}
    `;
    if (!orders.length) return res.status(404).json({ error: 'Order not found' });
    const order = orders[0];

    const isCustomer = order.customer_id === req.user.id;
    const cookRows = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    const isCook = cookRows.some(c => c.id === order.cook_id);
    if (!isCustomer && !isCook && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Access denied' });
    }

    const loc = await sql`SELECT * FROM rider_locations WHERE order_id = ${req.params.id}`;
    if (!loc.length) return res.json({ location: null });

    res.json({ location: loc[0], order_status: order.status });
  } catch (err) {
    console.error('GET /fleet/orders/:id/location:', err);
    res.status(500).json({ error: 'Failed to fetch location' });
  }
});

/**
 * Run the automated check for an ID, where its country has one.
 * @returns {{status:'verified'|'failed'|'unavailable'|'none', name?:string, dob?:string, phone?:string, error?:string}}
 */
async function lookupRiderId(spec, value) {
  if (spec.lookup !== 'flutterwave_nin') return { status: 'none' };
  try {
    const result = await orchestrator.kycLookup('nin', value);
    if (!result.ok) return { status: 'failed', error: result.data?.message ?? 'Verification failed' };
    const d = result.data?.data ?? {};
    return {
      status: 'verified',
      name: [d.first_name, d.middle_name, d.last_name].filter(Boolean).join(' ') || null,
      dob: d.date_of_birth ?? null,
      phone: d.phone_number ?? null,
    };
  } catch (err) {
    console.error('[KYC] lookup error:', err.message);
    return { status: 'unavailable', error: 'Verification service unavailable' };
  }
}

// ── GET /api/fleet/id-types?country=XX — which ID a rider verifies with ───────
router.get('/id-types', async (req, res) => {
  const country = String(req.query.country ?? '').toUpperCase();
  res.json({ country, id_types: publicIdTypes(country) });
});

// ── POST /api/fleet/riders/me/kyc — submit a national ID for verification ────
// Body: { country, type, value, document? } — document is a base64 image data URI
// of the ID. Countries with an automated check verify at once; everywhere else
// (or when that check is down) the photo goes to an admin. BVN is not accepted.
router.post('/riders/me/kyc', authenticate, async (req, res) => {
  try {
    const { country, type, value, document } = req.body;
    const checked = validateId(country, type, value);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const { spec, value: idNumber } = checked;

    const riders = await sql`SELECT id, kyc_status FROM rider_profiles WHERE user_id = ${req.user.id} LIMIT 1`;
    if (!riders.length) return res.status(404).json({ error: 'No rider profile found. Complete registration first.' });
    if (riders[0].kyc_status === 'verified') {
      return res.status(409).json({ error: 'Identity already verified' });
    }

    const lookup = await lookupRiderId(spec, idNumber);
    if (lookup.status === 'failed') {
      await sql`
        UPDATE rider_profiles SET kyc_type = ${spec.type}, kyc_country = ${country.toUpperCase()},
          kyc_id_suffix = ${idNumber.slice(-4)}, kyc_status = 'failed', kyc_error = ${lookup.error}, updated_at = NOW()
        WHERE id = ${riders[0].id}
      `;
      return res.status(422).json({ error: `Could not verify that ${spec.label}. Check the number and try again.`, kyc_error: lookup.error });
    }

    let status = 'verified';
    let documentId = null;
    if (lookup.status !== 'verified') {
      // No automated check (or it's down): an admin reviews a photo of the ID.
      if (!document) {
        return res.status(400).json({ error: `Add a clear photo of your ${spec.label} document so we can review it.`, needs_document: true });
      }
      documentId = await storePrivateImage(document, 'rider-kyc');
      status = 'pending_review';
    }

    await sql`
      UPDATE rider_profiles SET
        kyc_type           = ${spec.type},
        kyc_country        = ${country.toUpperCase()},
        kyc_id_suffix      = ${idNumber.slice(-4)},
        kyc_status         = ${status},
        kyc_document_id    = COALESCE(${documentId}, kyc_document_id),
        kyc_submitted_at   = NOW(),
        kyc_verified_name  = ${lookup.name ?? null},
        kyc_verified_dob   = ${lookup.dob ?? null},
        kyc_verified_phone = ${lookup.phone ?? null},
        kyc_verified_at    = ${status === 'verified' ? new Date().toISOString() : null}::timestamptz,
        kyc_reviewed_by    = NULL,
        kyc_reviewed_at    = NULL,
        kyc_error          = NULL,
        updated_at         = NOW()
      WHERE id = ${riders[0].id}
    `;

    if (status === 'verified') return res.json({ verified: true, status, verified_name: lookup.name ?? null });
    res.status(202).json({ verified: false, status, message: 'Thanks — your ID is with our team for review. We usually reply within 2 working days.' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('POST /fleet/riders/me/kyc:', err);
    res.status(500).json({ error: 'KYC verification failed' });
  }
});

// ── PATCH /api/fleet/riders/:id/kyc (admin) — decide a reviewed ID ───────────
router.patch('/riders/:id/kyc', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { decision, reason } = req.body;
    if (!['verified', 'rejected'].includes(decision)) return res.status(400).json({ error: 'decision must be verified or rejected' });

    const [rider] = await sql`
      UPDATE rider_profiles SET
        kyc_status      = ${decision},
        kyc_verified_at = ${decision === 'verified' ? new Date().toISOString() : null}::timestamptz,
        kyc_error       = ${decision === 'rejected' ? (reason ?? 'The ID could not be verified') : null},
        kyc_reviewed_by = ${req.user.id},
        kyc_reviewed_at = NOW(),
        updated_at      = NOW()
      WHERE id = ${req.params.id} AND kyc_status = 'pending_review'
      RETURNING id, user_id, kyc_status, kyc_error
    `;
    if (!rider) return res.status(409).json({ error: 'No ID awaiting review for this rider' });

    if (rider.user_id) {
      const ok = decision === 'verified';
      notifyAndPush(rider.user_id, `rider_kyc_${decision}`,
        msg(ok ? 'rider.kyc_verified.title' : 'rider.kyc_rejected.title'),
        ok ? msg('rider.kyc_verified.body')
          : reason ? msg('rider.kyc_rejected.body_reason', { reason }) : msg('rider.kyc_rejected.body'),
        { type: `rider_kyc_${decision}` }).catch(() => {});
    }
    res.json({ rider });
  } catch (err) {
    console.error('PATCH /fleet/riders/:id/kyc:', err);
    res.status(500).json({ error: 'Failed to record the decision' });
  }
});

// ── GET /api/fleet/riders/:id/kyc-document (admin) — short-lived photo link ──
router.get('/riders/:id/kyc-document', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const [rider] = await sql`SELECT kyc_document_id FROM rider_profiles WHERE id = ${req.params.id}`;
    if (!rider?.kyc_document_id) return res.status(404).json({ error: 'No ID document on file' });
    res.json({ url: privateImageUrl(rider.kyc_document_id, 600), expires_in: 600 });
  } catch (err) {
    res.status(500).json({ error: 'Failed to open the document' });
  }
});

// ── GET /api/fleet/riders/me/kyc — fetch KYC status ─────────────────────────
router.get('/riders/me/kyc', authenticate, async (req, res) => {
  try {
    const riders = await sql`
      SELECT kyc_type, kyc_country, kyc_id_suffix, kyc_status, kyc_verified_name,
             kyc_verified_dob, kyc_verified_phone, kyc_verified_at, kyc_submitted_at, kyc_error
      FROM rider_profiles WHERE user_id = ${req.user.id} LIMIT 1
    `;
    if (!riders.length) return res.status(404).json({ error: 'No rider profile found' });
    res.json({ kyc: riders[0] });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch KYC status' });
  }
});

// ── GET /api/fleet/dispatch/analytics (admin) ────────────────────────────────
router.get('/dispatch/analytics', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });

    const [summary, dailyVolume, topRiders, unassignedRate] = await Promise.all([
      // Overall dispatch summary (last 30 days)
      sql`
        SELECT
          COUNT(o.id)::int                                                                 AS total_dispatched,
          COUNT(o.id) FILTER (WHERE o.logistics_type = 'foods_network')::int              AS foods_network_count,
          COUNT(o.id) FILTER (WHERE o.logistics_type = 'off_platform')::int               AS off_platform_count,
          ROUND(AVG(
            EXTRACT(EPOCH FROM (o.delivered_at - o.updated_at)) / 60
          )::numeric, 1)                                                                   AS avg_delivery_minutes,
          ROUND(AVG(
            EXTRACT(EPOCH FROM (
              (SELECT MIN(o2.updated_at) FROM orders o2 WHERE o2.id = o.id AND o2.assigned_rider_id IS NOT NULL)
              - o.updated_at
            )) / 60
          )::numeric, 1)                                                                   AS avg_assign_minutes,
          COUNT(o.id) FILTER (WHERE o.status = 'delivered')::int                          AS completed,
          COUNT(o.id) FILTER (WHERE o.status = 'cancelled')::int                          AS cancelled
        FROM orders o
        WHERE o.logistics_type IN ('foods_network','off_platform')
          AND o.created_at >= NOW() - INTERVAL '30 days'
      `,
      // Daily dispatch volume (last 14 days)
      sql`
        SELECT
          DATE_TRUNC('day', o.created_at)::date AS day,
          COUNT(o.id) FILTER (WHERE o.logistics_type = 'foods_network')::int AS foods_network,
          COUNT(o.id) FILTER (WHERE o.logistics_type = 'off_platform')::int  AS off_platform,
          COUNT(o.id) FILTER (WHERE o.status = 'delivered')::int             AS delivered
        FROM orders o
        WHERE o.logistics_type IN ('foods_network','off_platform')
          AND o.created_at >= NOW() - INTERVAL '14 days'
        GROUP BY 1 ORDER BY 1
      `,
      // Top riders by deliveries (last 30 days)
      sql`
        SELECT
          rp.full_name,
          rp.vehicle_type,
          rp.total_deliveries,
          COUNT(o.id) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '30 days')::int AS month_deliveries,
          COALESCE(SUM(o.delivery_fee) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '30 days'), 0) AS month_gross
        FROM rider_profiles rp
        LEFT JOIN orders o ON o.assigned_rider_id = rp.id AND o.status IN ('delivered','completed')
        WHERE rp.status = 'approved'
        GROUP BY rp.id, rp.full_name, rp.vehicle_type, rp.total_deliveries
        ORDER BY month_deliveries DESC
        LIMIT 10
      `,
      // Unassigned foods_network orders (ready but no rider yet)
      sql`
        SELECT COUNT(*)::int AS unassigned_count
        FROM orders
        WHERE logistics_type = 'foods_network'
          AND status = 'ready'
          AND assigned_rider_id IS NULL
          AND updated_at >= NOW() - INTERVAL '2 hours'
      `,
    ]);

    res.json({
      summary: summary[0],
      daily_volume: dailyVolume,
      top_riders: topRiders,
      unassigned_count: unassignedRate[0]?.unassigned_count ?? 0,
    });
  } catch (err) {
    console.error('GET /fleet/dispatch/analytics:', err);
    res.status(500).json({ error: 'Failed to fetch dispatch analytics' });
  }
});

// ── GET /api/fleet/active-locations (admin) — all riders currently broadcasting ─
router.get('/active-locations', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });

    const rows = await sql`
      SELECT
        rl.order_id,
        rl.rider_user_id,
        rl.latitude,
        rl.longitude,
        rl.heading,
        rl.speed,
        rl.updated_at,
        rp.full_name AS rider_name,
        rp.vehicle_type,
        rp.phone AS rider_phone,
        o.delivery_address,
        o.status AS order_status
      FROM rider_locations rl
      JOIN orders o ON o.id = rl.order_id
      JOIN rider_profiles rp ON rp.user_id = rl.rider_user_id
      WHERE rl.updated_at >= NOW() - INTERVAL '10 minutes'
        AND o.status IN ('out_for_delivery', 'in_transit', 'ready')
      ORDER BY rl.updated_at DESC
    `;

    res.json({ locations: rows });
  } catch (err) {
    console.error('GET /fleet/active-locations:', err);
    res.status(500).json({ error: 'Failed to fetch active locations' });
  }
});

// ── POST /api/fleet/riders/:riderId/rate — customer rates their FOODS rider ───
router.post('/riders/:riderId/rate', authenticate, async (req, res) => {
  try {
    const { rating, order_id, note } = req.body;
    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'rating must be 1–5' });
    }
    if (!order_id) return res.status(400).json({ error: 'order_id required' });

    // Confirm the order belongs to this customer and this rider
    const [order] = await sql`
      SELECT id, customer_id, assigned_rider_id, status, rider_rated_at
      FROM orders
      WHERE id = ${order_id}
        AND assigned_rider_id = ${req.params.riderId}
        AND status IN ('delivered','completed')
    `;
    if (!order) return res.status(404).json({ error: 'Order not found or not eligible for rating' });
    if (order.customer_id !== req.user.id) return res.status(403).json({ error: 'Not your order' });
    if (order.rider_rated_at) return res.status(409).json({ error: 'Rider already rated for this order' });

    await sql`
      UPDATE orders SET
        rider_rating      = ${rating},
        rider_rated_at    = NOW(),
        rider_rating_note = ${note ?? null},
        updated_at        = NOW()
      WHERE id = ${order_id}
    `;

    // Recalculate rider aggregate rating
    await sql`
      UPDATE rider_profiles SET
        average_rating = (
          SELECT ROUND(AVG(o.rider_rating)::numeric, 2)
          FROM orders o
          WHERE o.assigned_rider_id = ${req.params.riderId}
            AND o.rider_rating IS NOT NULL
        ),
        rating_count = (
          SELECT COUNT(*)::int FROM orders
          WHERE assigned_rider_id = ${req.params.riderId}
            AND rider_rating IS NOT NULL
        ),
        updated_at = NOW()
      WHERE id = ${req.params.riderId}
    `;

    res.json({ ok: true });
  } catch (err) {
    console.error('POST /fleet/riders/:riderId/rate:', err);
    res.status(500).json({ error: 'Failed to submit rating' });
  }
});

// ── GET /api/fleet/zones — list delivery zones ───────────────────────────────
router.get('/zones', authenticate, async (req, res) => {
  try {
    const rows = await sql`SELECT * FROM zones ORDER BY name`;
    res.json({ zones: rows });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch zones' });
  }
});

// ── POST /api/fleet/zones — create zone (admin) ──────────────────────────────
router.post('/zones', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { name, description, service_areas, is_active } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'name required' });

    const [zone] = await sql`
      INSERT INTO zones (name, description, service_areas, is_active)
      VALUES (
        ${name.trim()},
        ${description ?? null},
        ${service_areas ?? []}::text[],
        ${is_active ?? true}
      )
      RETURNING *
    `;
    res.status(201).json({ zone });
  } catch (err) {
    console.error('POST /fleet/zones:', err);
    res.status(500).json({ error: 'Failed to create zone' });
  }
});

// ── PATCH /api/fleet/zones/:id — update zone (admin) ─────────────────────────
router.patch('/zones/:id', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const { name, description, service_areas, is_active } = req.body;

    const [zone] = await sql`
      UPDATE zones SET
        name          = COALESCE(${name ?? null}, name),
        description   = COALESCE(${description ?? null}, description),
        service_areas = COALESCE(${service_areas ?? null}::text[], service_areas),
        is_active     = COALESCE(${is_active ?? null}, is_active),
        updated_at    = NOW()
      WHERE id = ${req.params.id}
      RETURNING *
    `;
    if (!zone) return res.status(404).json({ error: 'Zone not found' });
    res.json({ zone });
  } catch (err) {
    console.error('PATCH /fleet/zones/:id:', err);
    res.status(500).json({ error: 'Failed to update zone' });
  }
});

// ── DELETE /api/fleet/zones/:id — delete zone (admin) ────────────────────────
router.delete('/zones/:id', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    await sql`DELETE FROM zones WHERE id = ${req.params.id}`;
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete zone' });
  }
});

// ── GET /api/fleet/economics — commission config per operator (admin) ─────────
router.get('/economics', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });

    const [operators, soloRiders, revenuePreview] = await Promise.all([
      sql`
        SELECT
          fo.id,
          fo.business_name,
          fo.contact_name,
          fo.contact_phone,
          fo.status,
          COALESCE(fo.commission_rate, 0.15) AS commission_rate,
          COUNT(DISTINCT rp.id)::int          AS rider_count,
          COALESCE(SUM(o.delivery_fee) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '30 days'), 0) AS month_gross,
          COALESCE(SUM(o.delivery_fee * COALESCE(fo.commission_rate, 0.15))
            FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '30 days'), 0) AS month_platform_revenue
        FROM fleet_operators fo
        LEFT JOIN rider_profiles rp ON rp.fleet_operator_id = fo.id
        LEFT JOIN orders o ON o.assigned_rider_id = rp.id AND o.status IN ('delivered','completed')
        WHERE fo.status = 'approved'
        GROUP BY fo.id, fo.business_name, fo.contact_name, fo.contact_phone, fo.status, fo.commission_rate
        ORDER BY month_gross DESC
      `,
      sql`
        SELECT
          rp.id,
          u.full_name,
          u.phone,
          rp.vehicle_type,
          COALESCE(rp.commission_rate, 0.15) AS commission_rate,
          rp.commission_rate IS NOT NULL       AS has_override,
          rp.total_deliveries,
          COALESCE(SUM(o.delivery_fee) FILTER (WHERE o.delivered_at >= NOW() - INTERVAL '30 days'), 0) AS month_gross
        FROM rider_profiles rp
        JOIN users u ON u.id = rp.user_id
        LEFT JOIN orders o ON o.assigned_rider_id = rp.id AND o.status IN ('delivered','completed')
        WHERE rp.fleet_operator_id IS NULL AND rp.status = 'approved'
        GROUP BY rp.id, u.full_name, u.phone, rp.vehicle_type, rp.commission_rate, rp.total_deliveries
        ORDER BY month_gross DESC
        LIMIT 50
      `,
      sql`
        SELECT
          COALESCE(SUM(o.delivery_fee), 0) AS total_month_gross,
          COALESCE(SUM(
            o.delivery_fee * COALESCE(rp.commission_rate, fo.commission_rate, 0.15)
          ), 0) AS total_month_platform_revenue
        FROM orders o
        JOIN rider_profiles rp ON rp.id = o.assigned_rider_id
        LEFT JOIN fleet_operators fo ON fo.id = rp.fleet_operator_id
        WHERE o.status IN ('delivered','completed')
          AND o.delivered_at >= NOW() - INTERVAL '30 days'
      `,
    ]);

    res.json({
      platform_default_rate: 0.15,
      summary: revenuePreview[0],
      operators,
      solo_riders: soloRiders,
    });
  } catch (err) {
    console.error('GET /fleet/economics:', err);
    res.status(500).json({ error: 'Failed to fetch economics data' });
  }
});

// ── PATCH /api/fleet/economics/operators/:id — update operator commission ─────
router.patch('/economics/operators/:id', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const rate = parseFloat(req.body.commission_rate);
    if (isNaN(rate) || rate < 0 || rate > 1) {
      return res.status(400).json({ error: 'commission_rate must be 0–1 (e.g. 0.15 for 15%)' });
    }
    const [op] = await sql`
      UPDATE fleet_operators SET commission_rate = ${rate}, updated_at = NOW()
      WHERE id = ${req.params.id} AND status = 'approved'
      RETURNING id, business_name, commission_rate
    `;
    if (!op) return res.status(404).json({ error: 'Operator not found' });
    res.json({ operator: op });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update operator commission' });
  }
});

// ── PATCH /api/fleet/economics/riders/:id — update solo rider commission ──────
router.patch('/economics/riders/:id', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    const rate = req.body.commission_rate === null ? null : parseFloat(req.body.commission_rate);
    if (rate !== null && (isNaN(rate) || rate < 0 || rate > 1)) {
      return res.status(400).json({ error: 'commission_rate must be 0–1 or null (to use platform default)' });
    }
    const [rider] = await sql`
      UPDATE rider_profiles SET commission_rate = ${rate}, updated_at = NOW()
      WHERE id = ${req.params.id} AND fleet_operator_id IS NULL
      RETURNING id, full_name, commission_rate
    `;
    if (!rider) return res.status(404).json({ error: 'Solo rider not found' });
    res.json({ rider });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update rider commission' });
  }
});

// ── POST /api/fleet/check-identity — instant check before a rider profile exists ─
// Called from rider registration. Only countries with an automated check can
// answer now; elsewhere it says the ID will be reviewed after registration.
router.post('/check-identity', authenticate, async (req, res) => {
  try {
    const { country, type, value } = req.body;
    const checked = validateId(country, type, value);
    if (!checked.ok) return res.status(400).json({ error: checked.error });

    const lookup = await lookupRiderId(checked.spec, checked.value);
    if (lookup.status === 'verified') return res.json({ verified: true, verified_name: lookup.name });
    if (lookup.status === 'failed') {
      return res.status(422).json({ error: `Could not verify that ${checked.spec.label}. Check the number and try again.` });
    }
    res.json({ verified: false, review: true });
  } catch (err) {
    console.error('POST /fleet/check-identity:', err.message);
    res.status(502).json({ error: 'Verification service temporarily unavailable. Your registration will still save.' });
  }
});

module.exports = router;
