'use strict';

// User blocks (migration 080). A block hides each person from the other, so
// every list of other people's content filters on both directions.
const { sql } = require('../supabase/db');

// User ids hidden from this viewer: people they blocked and people who blocked
// them. Empty for a signed-out viewer. Use as `NOT (x = ANY(${ids}::uuid[]))`.
async function hiddenUserIds(viewerId) {
  if (!viewerId) return [];
  const rows = await sql`
    SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = ${viewerId}
    UNION
    SELECT blocker_id AS id FROM user_blocks WHERE blocked_id = ${viewerId}
  `;
  return rows.map((r) => r.id);
}

// True when either user has blocked the other.
async function isBlockedBetween(a, b) {
  if (!a || !b || a === b) return false;
  const rows = await sql`
    SELECT 1 FROM user_blocks
    WHERE (blocker_id = ${a} AND blocked_id = ${b}) OR (blocker_id = ${b} AND blocked_id = ${a})
    LIMIT 1
  `;
  return rows.length > 0;
}

// The user behind a cook profile, or null.
async function cookUserId(cookId) {
  if (!cookId) return null;
  const rows = await sql`SELECT user_id FROM cook_profiles WHERE id::text = ${String(cookId)}`;
  return rows[0]?.user_id ?? null;
}

module.exports = { hiddenUserIds, isBlockedBetween, cookUserId };

// Cook profile ids owned by the hidden users, for lists keyed by cook_id.
async function hiddenCookIds(hiddenIds) {
  if (!hiddenIds?.length) return [];
  const rows = await sql`SELECT id FROM cook_profiles WHERE user_id = ANY(${hiddenIds}::uuid[])`;
  return rows.map((r) => r.id);
}

module.exports.hiddenCookIds = hiddenCookIds;
