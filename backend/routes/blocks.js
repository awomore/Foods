'use strict';

// Blocking another user (migration 080, utils/blocks.js).
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { sql } = require('../supabase/db');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── GET /api/blocks — the people I have blocked ─────────────────────────────
router.get('/', authenticate, async (req, res) => {
  try {
    const blocks = await sql`
      SELECT b.blocked_id AS user_id, b.created_at,
             u.full_name, u.avatar_url,
             cp.id AS cook_id, cp.display_name AS cook_name, cp.avatar_url AS cook_avatar
      FROM user_blocks b
      JOIN users u ON u.id = b.blocked_id
      LEFT JOIN LATERAL (
        SELECT id, display_name, avatar_url FROM cook_profiles WHERE user_id = b.blocked_id LIMIT 1
      ) cp ON true
      WHERE b.blocker_id = ${req.user.id}
      ORDER BY b.created_at DESC
    `;
    res.json({ blocks });
  } catch (err) {
    console.error('GET /blocks:', err);
    res.status(500).json({ error: 'Failed to load blocked accounts' });
  }
});

// ── POST /api/blocks — { user_id | cook_id, reason? } ───────────────────────
// Also ends any follow between the two, in both directions.
router.post('/', authenticate, async (req, res) => {
  try {
    const { user_id, cook_id } = req.body ?? {};
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) || null : null;
    let target = null;
    if (user_id && UUID_RE.test(String(user_id))) {
      const rows = await sql`SELECT id FROM users WHERE id = ${user_id}`;
      target = rows[0]?.id ?? null;
    } else if (cook_id && UUID_RE.test(String(cook_id))) {
      const rows = await sql`SELECT user_id FROM cook_profiles WHERE id = ${cook_id}`;
      target = rows[0]?.user_id ?? null;
    }
    if (!target) return res.status(404).json({ error: 'User not found' });
    if (target === req.user.id) return res.status(400).json({ error: 'You cannot block yourself' });

    await sql.begin(async (tx) => {
      await tx`
        INSERT INTO user_blocks (blocker_id, blocked_id, reason)
        VALUES (${req.user.id}, ${target}, ${reason})
        ON CONFLICT (blocker_id, blocked_id) DO UPDATE SET reason = COALESCE(EXCLUDED.reason, user_blocks.reason)
      `;
      await tx`
        DELETE FROM follows
        WHERE (customer_id = ${req.user.id} AND cook_id IN (SELECT id FROM cook_profiles WHERE user_id = ${target}))
           OR (customer_id = ${target} AND cook_id IN (SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}))
      `;
    });
    res.status(201).json({ ok: true, user_id: target });
  } catch (err) {
    console.error('POST /blocks:', err);
    res.status(500).json({ error: 'Failed to block' });
  }
});

// ── DELETE /api/blocks/:userId — unblock ────────────────────────────────────
router.delete('/:userId', authenticate, async (req, res) => {
  try {
    if (!UUID_RE.test(req.params.userId)) return res.status(404).json({ error: 'Not found' });
    await sql`DELETE FROM user_blocks WHERE blocker_id = ${req.user.id} AND blocked_id = ${req.params.userId}`;
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE /blocks/:userId:', err);
    res.status(500).json({ error: 'Failed to unblock' });
  }
});

module.exports = router;
