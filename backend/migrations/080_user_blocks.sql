-- Blocking another user (App Store guideline 1.2, Google Play UGC policy).
--
-- A block works both ways for what each person sees: neither sees the other's
-- posts, reviews, replies, stories or kitchen, and the blocked person cannot
-- post to, reply to, message or follow the person who blocked them. Only the
-- blocker can lift it. reason is optional and is read by moderators alongside
-- reports (a block is often the first sign of abuse).
CREATE TABLE IF NOT EXISTS user_blocks (
  blocker_id  UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id  UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

-- "Who blocked me" lookup, the other half of every filter.
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON user_blocks (blocked_id);
