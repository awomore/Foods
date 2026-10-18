-- Vendor-priced meal plans that a customer can split across vendors.
--
-- A cook publishes a plan with a PRICE PER MEAL (plus the slots, delivery days,
-- an optional long-plan rate, minimum stint, notice and daily capacity). A
-- customer buys a period made of back-to-back stints, each with one vendor; a
-- stint costs the meals that vendor actually delivers in it at that vendor's
-- rate. The server prices it (mealPlans/quote.js), the customer pays once, every
-- meal is booked into the cook's queue, and each cook is paid per delivered meal
-- once its 24-hour complaint window has passed.
--
-- This replaces the old gifted "meal_subscriptions" flow, which took no payment,
-- trusted the app's price and never created a meal.

CREATE TABLE IF NOT EXISTS cook_meal_plans (
  id                       UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  cook_id                  UUID          NOT NULL REFERENCES cook_profiles(id) ON DELETE CASCADE,
  title                    TEXT          NOT NULL,
  description              TEXT,
  slots                    TEXT[]        NOT NULL,                 -- subset of breakfast/lunch/dinner
  price_per_meal           NUMERIC(12,2) NOT NULL CHECK (price_per_meal > 0),
  currency_code            CHAR(3)       NOT NULL,
  delivery_days            SMALLINT[]    NOT NULL,                 -- 0 = Sunday … 6 = Saturday
  delivery_fee_per_drop    NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (delivery_fee_per_drop >= 0),
  discount_min_meals       INTEGER       CHECK (discount_min_meals IS NULL OR discount_min_meals > 0),
  discount_price_per_meal  NUMERIC(12,2) CHECK (discount_price_per_meal IS NULL OR discount_price_per_meal > 0),
  min_days                 INTEGER       NOT NULL DEFAULT 3 CHECK (min_days >= 3),
  notice_hours             INTEGER       NOT NULL DEFAULT 48 CHECK (notice_hours >= 0),
  max_per_day              INTEGER       CHECK (max_per_day IS NULL OR max_per_day > 0),
  delivery_areas           TEXT[]        NOT NULL DEFAULT '{}',
  is_active                BOOLEAN       NOT NULL DEFAULT true,
  created_at               TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT cook_meal_plans_discount_pair CHECK ((discount_min_meals IS NULL) = (discount_price_per_meal IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_cook_meal_plans_cook ON cook_meal_plans (cook_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS meal_plan_orders (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id            UUID        NOT NULL REFERENCES users(id),
  is_gift             BOOLEAN     NOT NULL DEFAULT false,
  recipient_name      TEXT        NOT NULL,
  recipient_phone     TEXT        NOT NULL,
  recipient_address   TEXT        NOT NULL,
  preferences         TEXT,
  start_date          DATE        NOT NULL,
  end_date            DATE        NOT NULL,
  currency_code       CHAR(3)     NOT NULL,
  meals_count         INTEGER     NOT NULL,
  subtotal_minor      BIGINT      NOT NULL,
  delivery_fee_minor  BIGINT      NOT NULL DEFAULT 0,
  platform_fee_minor  BIGINT      NOT NULL,
  total_minor         BIGINT      NOT NULL,
  tx_ref              TEXT        NOT NULL UNIQUE,
  payment_method      TEXT        NOT NULL DEFAULT 'card',
  status              TEXT        NOT NULL DEFAULT 'active'
                        CHECK (status IN ('active', 'completed', 'cancelled')),
  refunded_minor      BIGINT      NOT NULL DEFAULT 0,
  cancelled_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT meal_plan_orders_dates CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_meal_plan_orders_buyer ON meal_plan_orders (buyer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS meal_plan_segments (
  id                    UUID      PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id              UUID      NOT NULL REFERENCES meal_plan_orders(id) ON DELETE CASCADE,
  cook_plan_id          UUID      NOT NULL REFERENCES cook_meal_plans(id),
  cook_id               UUID      NOT NULL REFERENCES cook_profiles(id),
  start_date            DATE      NOT NULL,
  end_date              DATE      NOT NULL,
  slots                 TEXT[]    NOT NULL,
  meals_count           INTEGER   NOT NULL,
  price_per_meal_minor  BIGINT    NOT NULL,
  subtotal_minor        BIGINT    NOT NULL,
  delivery_fee_minor    BIGINT    NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_meal_plan_segments_order ON meal_plan_segments (order_id);

-- One row per meal to cook and deliver. payout_minor is what the cook earns for
-- it (meal price + that drop's delivery fee); the platform fee was charged on top.
CREATE TABLE IF NOT EXISTS meal_plan_meals (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         UUID        NOT NULL REFERENCES meal_plan_orders(id) ON DELETE CASCADE,
  segment_id       UUID        NOT NULL REFERENCES meal_plan_segments(id) ON DELETE CASCADE,
  cook_id          UUID        NOT NULL REFERENCES cook_profiles(id),
  delivery_date    DATE        NOT NULL,
  slot             TEXT        NOT NULL,
  price_minor      BIGINT      NOT NULL,
  payout_minor     BIGINT      NOT NULL,
  currency_code    CHAR(3)     NOT NULL,
  status           TEXT        NOT NULL DEFAULT 'scheduled'
                     CHECK (status IN ('scheduled', 'delivered', 'cancelled')),
  delivered_at     TIMESTAMPTZ,
  -- held: not earned yet · pending: earned, joins the next payout · queued/paid:
  -- in a payout batch · refunded: returned to the buyer
  payout_status    TEXT        NOT NULL DEFAULT 'held'
                     CHECK (payout_status IN ('held', 'pending', 'queued', 'paid', 'refunded')),
  payout_batch_id  TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT meal_plan_meals_one_per_slot UNIQUE (order_id, delivery_date, slot)
);
CREATE INDEX IF NOT EXISTS idx_meal_plan_meals_cook_date ON meal_plan_meals (cook_id, delivery_date);
CREATE INDEX IF NOT EXISTS idx_meal_plan_meals_payout ON meal_plan_meals (cook_id, payout_status);
