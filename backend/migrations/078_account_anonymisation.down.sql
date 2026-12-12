DROP INDEX IF EXISTS idx_users_deletion_due;
ALTER TABLE users DROP COLUMN IF EXISTS anonymised_at;
