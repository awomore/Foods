-- Full-text indexes for search.
--
-- routes/search.js matches dishes, creators, diary posts and courses with
-- to_tsvector('english', ...) @@ plainto_tsquery(...), but no index covered
-- those expressions, so every search recomputed to_tsvector over every row.
-- In the local stress test (26k dishes) the dish search took 80% of all
-- database time: 1.3 s on average under load, growing with the catalogue.
--
-- Each index uses the exact expression the query uses, so the planner can
-- combine it with the existing trigram index (BitmapOr) for the ILIKE half.

CREATE INDEX IF NOT EXISTS idx_menu_items_fts ON menu_items
  USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(description, '')))
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_cook_profiles_fts ON cook_profiles
  USING gin (to_tsvector('english', coalesce(display_name, '') || ' ' || coalesce(bio, '')));

CREATE INDEX IF NOT EXISTS idx_cook_diary_posts_fts ON cook_diary_posts
  USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, '')))
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_courses_fts ON courses
  USING gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(description, '')))
  WHERE is_published = true;

-- The search ILIKE on a creator's name runs over all creators; the existing
-- trigram index is partial (approved only) and the query doesn't filter on that.
CREATE INDEX IF NOT EXISTS idx_cook_profiles_trgm_display_name ON cook_profiles
  USING gin (display_name gin_trgm_ops);
