-- Account deletion that actually happens.
--
-- POST /auth/delete-account promised "permanently removed within 30 days", but
-- nothing ever removed anything: the row kept its phone, email, name, health
-- profile, addresses, ID documents and bank details forever.
-- services/accountDeletion.js now anonymises an account 30 days after the
-- request. The row itself stays, because orders, payouts and the ledger point
-- at it and must stay intact for the money records (orders.customer_id is
-- ON DELETE RESTRICT). anonymised_at records that the personal data is gone.
ALTER TABLE users ADD COLUMN IF NOT EXISTS anonymised_at TIMESTAMPTZ;

-- The daily job's lookup: requested, not yet anonymised.
CREATE INDEX IF NOT EXISTS idx_users_deletion_due
  ON users (deletion_requested_at)
  WHERE deletion_requested_at IS NOT NULL AND anonymised_at IS NULL;
