-- Sign in with Apple: the refresh token Apple issues for each sign-in, kept so
-- it can be revoked when the person deletes their account (App Store guideline
-- 5.1.1(v)). Filled by services/appleSignIn.js; NULL for Google and for Apple
-- sign-ins made before this column existed.
ALTER TABLE social_identities ADD COLUMN IF NOT EXISTS refresh_token TEXT;
