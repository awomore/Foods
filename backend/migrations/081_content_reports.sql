-- Reporting content or people (App Store guideline 1.2, Google Play UGC policy).
--
-- One table for every kind of thing a person can report: a kitchen, a user,
-- a post, a comment or reply, a review or a story. target_id points into the
-- table named by target_type (routes/reports.js holds the map), so there is no
-- foreign key; a report outlives the content it is about, which moderators
-- still need to see. Gallery photos and albums keep their own gallery_reports.
-- One open report per person per item: reporting again updates the reason.
CREATE TABLE IF NOT EXISTS content_reports (
  id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id  UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type  TEXT        NOT NULL CHECK (target_type IN (
                 'cook', 'user', 'diary_post', 'diary_comment', 'chop_talk_post',
                 'chop_talk_reply', 'community_post', 'community_reply',
                 'customer_post', 'review', 'story')),
  target_id    UUID        NOT NULL,
  -- The person responsible for the content, kept so a report still names
  -- someone after the content is deleted.
  owner_id     UUID        REFERENCES users(id) ON DELETE SET NULL,
  reason       TEXT        NOT NULL,
  details      TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at  TIMESTAMPTZ,
  resolution   TEXT        CHECK (resolution IN ('dismissed', 'removed')),
  resolved_by  UUID        REFERENCES users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_content_reports_open
  ON content_reports (reporter_id, target_type, target_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_content_reports_queue
  ON content_reports (created_at DESC) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_content_reports_target
  ON content_reports (target_type, target_id);
