-- Creators are paid for digital sales.
--
-- Recipe books, courses and memberships were sold and the payment verified,
-- but no earnings or payout code read those tables: every naira a customer
-- paid for them stayed with the platform and the creator was never paid.
--
-- creator_sales is one row per paid sale (a renewal of a membership is a new
-- sale), keyed by the payment reference so a retried request can't record a
-- sale twice. It moves through payouts exactly like meal_plan_meals:
--   pending  — earned; joins the next payout once available_at has passed
--   queued   — in a payout batch (payout_batch_id)
--   paid     — the batch's transfer completed
--   refunded — returned to the buyer, never paid out
-- available_at holds each sale for 24 hours, as a delivered meal is held for
-- its complaint window, so a disputed or reversed charge can be stopped.

CREATE TABLE IF NOT EXISTS creator_sales (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  cook_id          UUID        NOT NULL REFERENCES cook_profiles(id),
  source_type      TEXT        NOT NULL CHECK (source_type IN ('recipe_book', 'course', 'membership')),
  source_id        UUID        NOT NULL,           -- digital_products / courses / creator_subscription_tiers id
  buyer_id         UUID        REFERENCES users(id) ON DELETE SET NULL,
  tx_ref           TEXT        NOT NULL,
  price_minor      BIGINT      NOT NULL CHECK (price_minor >= 0),
  commission_minor BIGINT      NOT NULL CHECK (commission_minor >= 0),
  payout_minor     BIGINT      NOT NULL CHECK (payout_minor >= 0),
  currency_code    CHAR(3)     NOT NULL,
  available_at     TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '24 hours',
  payout_status    TEXT        NOT NULL DEFAULT 'pending'
                     CHECK (payout_status IN ('pending', 'queued', 'paid', 'refunded')),
  payout_batch_id  TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT creator_sales_one_per_payment UNIQUE (tx_ref)
);
CREATE INDEX IF NOT EXISTS idx_creator_sales_payout ON creator_sales (cook_id, payout_status);
CREATE INDEX IF NOT EXISTS idx_creator_sales_batch  ON creator_sales (payout_batch_id);

-- Backfill the sales already made. Only sales whose reference is a verified
-- payment (a payment_claims row with a real amount, i.e. made after migration
-- 069) are owed; references claimed by 069 itself (amount 0) were never
-- verified and are left for review. Old sales are available at once. The
-- commission is the same 3.75% as payments/creatorSales.js.
-- A membership row keeps only its latest payment's reference, so renewals paid
-- before this migration are not recoverable here.
WITH sales AS (
  SELECT dp.cook_id, 'recipe_book' AS source_type, dp.id AS source_id, p.user_id AS buyer_id,
         p.tx_ref, p.amount_paid, COALESCE(dp.currency_code, cp.currency_code, 'NGN') AS currency_code,
         p.purchased_at AS sold_at
  FROM digital_product_purchases p
  JOIN digital_products dp ON dp.id = p.product_id
  JOIN cook_profiles cp ON cp.id = dp.cook_id
  UNION ALL
  SELECT c.cook_id, 'course', c.id, e.user_id,
         e.tx_ref, e.amount_paid, COALESCE(c.currency_code, cp.currency_code, 'NGN'),
         e.enrolled_at
  FROM course_enrollments e
  JOIN courses c ON c.id = e.course_id
  JOIN cook_profiles cp ON cp.id = c.cook_id
  UNION ALL
  SELECT s.cook_id, 'membership', s.tier_id, s.subscriber_id,
         s.tx_ref, s.amount_paid, COALESCE(cp.currency_code, 'NGN'),
         s.started_at
  FROM creator_subscriptions s
  JOIN cook_profiles cp ON cp.id = s.cook_id
), priced AS (
  SELECT s.*,
         ROUND(s.amount_paid * CASE
           WHEN s.currency_code IN ('BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF') THEN 1
           WHEN s.currency_code IN ('BHD','IQD','JOD','KWD','LYD','OMR','TND') THEN 1000
           ELSE 100 END)::bigint AS price_minor
  FROM sales s
  JOIN payment_claims pc ON pc.reference = s.tx_ref AND pc.amount_minor > 0
  WHERE s.tx_ref IS NOT NULL AND s.amount_paid > 0
)
INSERT INTO creator_sales (cook_id, source_type, source_id, buyer_id, tx_ref,
                           price_minor, commission_minor, payout_minor, currency_code,
                           available_at, created_at)
SELECT cook_id, source_type, source_id, buyer_id, tx_ref,
       price_minor, ROUND(price_minor * 0.0375)::bigint, price_minor - ROUND(price_minor * 0.0375)::bigint,
       currency_code, NOW(), sold_at
FROM priced
ON CONFLICT (tx_ref) DO NOTHING;
