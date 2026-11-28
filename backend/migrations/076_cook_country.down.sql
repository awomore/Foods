DROP INDEX IF EXISTS idx_cook_profiles_country_approved;
ALTER TABLE cook_profiles DROP COLUMN IF EXISTS country_code;
