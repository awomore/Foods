'use strict';

// Reporting content or people (migration 081). Reports land in the admin
// moderation queue (GET /api/admin/moderation → content_reports).
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { sql } = require('../supabase/db');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REASONS = ['spam', 'harassment', 'hate', 'sexual', 'violence', 'false_info', 'scam', 'food_safety', 'impersonation', 'other'];

// For each reportable type: who owns the item, and a short preview for
// moderators. Each returns at most one row of { owner_id, preview }.
const TARGETS = {
  cook:            (id) => sql`SELECT user_id AS owner_id, display_name AS preview FROM cook_profiles WHERE id = ${id}`,
  user:            (id) => sql`SELECT id AS owner_id, full_name AS preview FROM users WHERE id = ${id}`,
  diary_post:      (id) => sql`SELECT cp.user_id AS owner_id, p.body AS preview FROM cook_diary_posts p JOIN cook_profiles cp ON cp.id = p.cook_id WHERE p.id = ${id}`,
  diary_comment:   (id) => sql`SELECT user_id AS owner_id, body AS preview FROM diary_comments WHERE id = ${id}`,
  chop_talk_post:  (id) => sql`SELECT customer_id AS owner_id, body AS preview FROM chop_talk_posts WHERE id = ${id}`,
  chop_talk_reply: (id) => sql`SELECT author_id AS owner_id, body AS preview FROM chop_talk_replies WHERE id = ${id}`,
  community_post:  (id) => sql`SELECT cp.user_id AS owner_id, p.body AS preview FROM cook_community_posts p JOIN cook_profiles cp ON cp.id = p.cook_id WHERE p.id = ${id}`,
  community_reply: (id) => sql`SELECT cp.user_id AS owner_id, r.body AS preview FROM cook_community_replies r JOIN cook_profiles cp ON cp.id = r.cook_id WHERE r.id = ${id}`,
  customer_post:   (id) => sql`SELECT user_id AS owner_id, body AS preview FROM customer_posts WHERE id = ${id}`,
  review:          (id) => sql`SELECT customer_id AS owner_id, body AS preview FROM reviews WHERE id = ${id}`,
  story:           (id) => sql`SELECT cp.user_id AS owner_id, s.caption AS preview FROM stories s JOIN cook_profiles cp ON cp.id = s.cook_id WHERE s.id = ${id}`,
};

// ── POST /api/reports — { target_type, target_id, reason, details? } ────────
router.post('/', authenticate, async (req, res) => {
  try {
    const { target_type, target_id } = req.body ?? {};
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const details = typeof req.body?.details === 'string' ? req.body.details.trim().slice(0, 1000) || null : null;
    const lookup = TARGETS[target_type];
    if (!lookup) return res.status(400).json({ error: 'Unknown content type' });
    if (!REASONS.includes(reason)) return res.status(400).json({ error: 'Choose a reason' });
    if (!UUID_RE.test(String(target_id ?? ''))) return res.status(404).json({ error: 'Not found' });

    const [target] = await lookup(target_id);
    if (!target) return res.status(404).json({ error: 'Not found' });
    if (target.owner_id === req.user.id) return res.status(400).json({ error: 'You cannot report your own content' });

    await sql`
      INSERT INTO content_reports (reporter_id, target_type, target_id, owner_id, reason, details)
      VALUES (${req.user.id}, ${target_type}, ${target_id}, ${target.owner_id ?? null}, ${reason}, ${details})
      ON CONFLICT (reporter_id, target_type, target_id) WHERE resolved_at IS NULL
      DO UPDATE SET reason = EXCLUDED.reason, details = COALESCE(EXCLUDED.details, content_reports.details), created_at = NOW()
    `;
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('POST /reports:', err);
    res.status(500).json({ error: 'Failed to send report' });
  }
});

// Taking reported content down, used by the admin moderation queue. Posts with
// a status column are taken out of every public list by status (a diary post
// becomes 'flagged', the only non-public value its CHECK allows; a customer
// post becomes 'removed'), so the owner keeps a record; everything else is
// deleted. Kitchens and users are not removed here: suspending an account is
// its own admin action.
const REMOVE = {
  diary_post:      (tx, id) => tx`UPDATE cook_diary_posts SET status = 'flagged' WHERE id = ${id} RETURNING id`,
  customer_post:   (tx, id) => tx`UPDATE customer_posts SET status = 'removed' WHERE id = ${id} RETURNING id`,
  diary_comment:   (tx, id) => tx`DELETE FROM diary_comments WHERE id = ${id} RETURNING id`,
  chop_talk_post:  (tx, id) => tx`DELETE FROM chop_talk_posts WHERE id = ${id} RETURNING id`,
  chop_talk_reply: (tx, id) => tx`DELETE FROM chop_talk_replies WHERE id = ${id} RETURNING id`,
  community_post:  (tx, id) => tx`DELETE FROM cook_community_posts WHERE id = ${id} RETURNING id`,
  community_reply: (tx, id) => tx`DELETE FROM cook_community_replies WHERE id = ${id} RETURNING id`,
  review:          (tx, id) => tx`DELETE FROM reviews WHERE id = ${id} RETURNING id`,
  story:           (tx, id) => tx`DELETE FROM stories WHERE id = ${id} RETURNING id`,
};

module.exports = router;
module.exports.TARGETS = TARGETS;
module.exports.REMOVE = REMOVE;
module.exports.REASONS = REASONS;
