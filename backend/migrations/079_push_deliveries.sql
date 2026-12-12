-- Did the push arrive? An email when it did not.
--
-- Expo answers each push with a ticket; "ok" there only means Expo took it.
-- Whether Apple or Google delivered it is in the receipt, readable about 15
-- minutes later and kept for 24 hours. Nothing read receipts, so a cook whose
-- phone dropped the "new order" push never heard about the order.
--
-- One row per device per push, kept only for the messages that matter
-- (services/pushDelivery.js EMAIL_FALLBACK_TYPES). send_id groups the rows of
-- one notification to one person; when every row of a send has failed, or the
-- person had no device at all, the send gets one fallback email.
-- Rows hold the message text, so the daily job deletes them after 7 days.
CREATE TABLE IF NOT EXISTS push_deliveries (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  send_id     UUID        NOT NULL,
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT        NOT NULL,
  token       TEXT,
  ticket_id   TEXT,
  status      TEXT        NOT NULL CHECK (status IN ('accepted', 'delivered', 'failed', 'no_device')),
  reason      TEXT,
  lang        TEXT,
  title       TEXT,
  body        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  checked_at  TIMESTAMPTZ
);

-- The receipt job's lookup: accepted tickets waiting for their receipt.
CREATE INDEX IF NOT EXISTS idx_push_deliveries_awaiting
  ON push_deliveries (created_at) WHERE status = 'accepted';
CREATE INDEX IF NOT EXISTS idx_push_deliveries_send ON push_deliveries (send_id);

-- At most one email per send: the primary key is the claim.
CREATE TABLE IF NOT EXISTS push_email_fallbacks (
  send_id  UUID        PRIMARY KEY,
  user_id  UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type     TEXT        NOT NULL,
  ok       BOOLEAN,
  error    TEXT,
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_push_email_fallbacks_sent ON push_email_fallbacks (sent_at);
