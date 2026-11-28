const express = require('express');
const router = express.Router();
const { sql } = require('../supabase/db');

// ── Intent classification ─────────────────────────────────────────────────────
// Detects what kind of result the user most likely wants, used to bias limits
// and returned so the client can reorder result sections accordingly.
function classifyIntent(query) {
  const q = query.toLowerCase();
  if (/\b(cater|catering|private chef|chef for|book a chef|hire a chef|events? chef)\b/.test(q)) return 'SERVICE';
  if (/\b(learn|course|class|how to|tutorial|lesson|workshop|masterclass|cooking class)\b/.test(q)) return 'EDUCATIONAL';
  if (/\b(healthy|vegan|vegetarian|halal|kosher|gluten[- ]free|keto|organic|diet|low[- ]cal|budget|cheap)\b/.test(q)) return 'FILTERED_DISCOVERY';
  if (q.startsWith('@') || /^[a-z]+(\'s)?\s+[a-z]/.test(q)) return 'CREATOR';
  return 'FOOD_ITEM';
}

// Per-intent result limits: [primaryLimit, secondaryLimit]
const INTENT_LIMITS = {
  FOOD_ITEM:           { dishes: 30, cooks: 10, courses: 5,  services: 3  },
  CREATOR:             { cooks: 20,  dishes: 10, courses: 5,  services: 5  },
  EDUCATIONAL:         { courses: 20, cooks: 10, dishes: 10,  services: 3  },
  SERVICE:             { services: 20, cooks: 10, dishes: 5,  courses: 5   },
  FILTERED_DISCOVERY:  { cooks: 25,  dishes: 25, courses: 5,  services: 5  },
};

// ── GET /api/search?q=&type=&creator_type=&limit=&offset= ────────────────────
router.get('/', async (req, res) => {
  try {
    const { q, type, creator_type, limit = 20, offset = 0 } = req.query;
    if (!q || q.trim().length < 2) {
      return res.status(400).json({ error: 'Search query must be at least 2 characters' });
    }

    const query = q.trim();
    const lim = Math.min(+limit, 50);
    const off = +offset;

    const intent = classifyIntent(query);
    const intentLimits = INTENT_LIMITS[intent];

    // Record trending with unique_user_count tracking (fire and forget)
    // Increments unique count by 1 — coarse-grained but non-gameable from a single session
    // Matches on lower(trim(...)) because that is the key upsert_trending_search
    // stores; comparing the raw query never matched anything.
    sql`SELECT upsert_trending_search(${query})`.catch(() => {});
    sql`
      UPDATE search_trending
      SET unique_user_count = unique_user_count + 1
      WHERE query = lower(trim(${query}))
    `.catch(() => {});

    const types = type
      ? [type]
      : ['cooks','dishes','posts','courses','digital_products','services','weekly_menus','stories','customer_posts'];

    const results = {};

    if (types.includes('cooks')) {
      const ctFilter = creator_type
        ? sql`AND ${creator_type} = ANY(cp.creator_types)`
        : sql``;
      const cooksLim = type ? lim : (intentLimits.cooks ?? lim);

      results.cooks = await sql`
        SELECT
          cp.id, cp.display_name AS name, cp.avatar_url AS image,
          cp.bio AS description, cp.average_rating AS rating,
          cp.trust_score, cp.food_safety_verified,
          cp.accepts_private_chef, cp.accepts_catering,
          cp.creator_types, cp.profile_slug,
          'cook' AS entity_type,
          ts_rank(to_tsvector('english', coalesce(cp.display_name,'') || ' ' || coalesce(cp.bio,'')),
                  plainto_tsquery('english', ${query})) AS rank
        FROM cook_profiles cp
        WHERE cp.verification_status = 'approved'
          ${ctFilter}
          AND (
            to_tsvector('english', coalesce(cp.display_name,'') || ' ' || coalesce(cp.bio,''))
              @@ plainto_tsquery('english', ${query})
            OR cp.display_name ILIKE ${'%' + query + '%'}
          )
        ORDER BY rank DESC, cp.average_rating DESC
        LIMIT ${cooksLim} OFFSET ${off}
      `;
    }

    if (types.includes('dishes')) {
      const dishesLim = type ? lim : (intentLimits.dishes ?? lim);
      results.dishes = await sql`
        SELECT
          mi.id, mi.title AS name, mi.photos[1] AS image,
          mi.description, mi.unit_price AS price, mi.currency_code,
          mi.dietary_labels, mi.is_active AS is_available,
          mi.video_url, mi.slug,
          cp.display_name AS cook_name, cp.id AS cook_id, cp.profile_slug AS cook_slug,
          'dish' AS entity_type,
          ts_rank(to_tsvector('english', coalesce(mi.title,'') || ' ' || coalesce(mi.description,'')),
                  plainto_tsquery('english', ${query})) AS rank
        FROM menu_items mi
        JOIN cook_profiles cp ON cp.id = mi.cook_id
        WHERE mi.is_active = true
          AND (
            to_tsvector('english', coalesce(mi.title,'') || ' ' || coalesce(mi.description,''))
              @@ plainto_tsquery('english', ${query})
            OR mi.title ILIKE ${'%' + query + '%'}
          )
        ORDER BY rank DESC
        LIMIT ${dishesLim} OFFSET ${off}
      `;
    }

    if (types.includes('posts')) {
      results.posts = await sql`
        SELECT
          p.id, COALESCE(p.title, LEFT(p.body, 60)) AS name,
          COALESCE(p.photo_urls[1], p.video_thumbnail) AS image,
          p.body AS description,
          p.post_type,
          -- cook_diary_posts has no counter columns; count like routes/diary.js does.
          (SELECT COUNT(*) FROM likes WHERE target_type = 'diary_post' AND target_id = p.id)::int AS like_count,
          (SELECT COUNT(*) FROM diary_comments WHERE post_id = p.id AND deleted_at IS NULL)::int AS comment_count,
          p.video_url, p.video_thumbnail,
          cp.display_name AS cook_name, cp.id AS cook_id, cp.profile_slug AS cook_slug,
          'post' AS entity_type,
          ts_rank(to_tsvector('english', coalesce(p.title,'') || ' ' || coalesce(p.body,'')),
                  plainto_tsquery('english', ${query})) AS rank
        FROM cook_diary_posts p
        JOIN cook_profiles cp ON cp.id = p.cook_id
        WHERE p.status = 'published'
          AND to_tsvector('english', coalesce(p.title,'') || ' ' || coalesce(p.body,''))
              @@ plainto_tsquery('english', ${query})
        ORDER BY rank DESC, p.created_at DESC
        LIMIT ${lim} OFFSET ${off}
      `;
    }

    if (types.includes('courses')) {
      const coursesLim = type ? lim : (intentLimits.courses ?? lim);
      results.courses = await sql`
        SELECT
          c.id, c.title AS name, c.cover_image AS image,
          c.description, c.price, c.currency_code, c.enrollment_count, c.rating,
          c.difficulty_level, c.is_free, c.slug,
          cp.display_name AS cook_name, cp.id AS cook_id, cp.profile_slug AS cook_slug,
          'course' AS entity_type,
          ts_rank(to_tsvector('english', coalesce(c.title,'') || ' ' || coalesce(c.description,'')),
                  plainto_tsquery('english', ${query})) AS rank
        FROM courses c
        JOIN cook_profiles cp ON cp.id = c.cook_id
        WHERE c.is_published = true
          AND to_tsvector('english', coalesce(c.title,'') || ' ' || coalesce(c.description,''))
              @@ plainto_tsquery('english', ${query})
        ORDER BY rank DESC, c.enrollment_count DESC
        LIMIT ${coursesLim} OFFSET ${off}
      `;
    }

    if (types.includes('digital_products')) {
      results.digital_products = await sql`
        SELECT
          dp.id, dp.title AS name, dp.cover_image AS image,
          dp.description, dp.price, dp.currency_code, dp.type, dp.download_count, dp.slug,
          cp.display_name AS cook_name, cp.id AS cook_id, cp.profile_slug AS cook_slug,
          'digital_product' AS entity_type
        FROM digital_products dp
        JOIN cook_profiles cp ON cp.id = dp.cook_id
        WHERE dp.is_published = true
          AND (dp.title ILIKE ${'%' + query + '%'} OR dp.description ILIKE ${'%' + query + '%'})
        ORDER BY dp.download_count DESC
        LIMIT ${lim} OFFSET ${off}
      `;
    }

    if (types.includes('services')) {
      const servicesLim = type ? lim : (intentLimits.services ?? lim);
      results.services = await sql`
        SELECT
          cp.id, cp.display_name AS name, cp.avatar_url AS image,
          cp.bio AS description,
          cp.accepts_private_chef, cp.accepts_catering,
          cp.max_guest_count, cp.service_regions,
          cp.creator_types, cp.profile_slug,
          'service' AS entity_type
        FROM cook_profiles cp
        WHERE cp.verification_status = 'approved'
          AND (cp.accepts_private_chef = true OR cp.accepts_catering = true)
          AND (cp.display_name ILIKE ${'%' + query + '%'} OR cp.bio ILIKE ${'%' + query + '%'})
        ORDER BY cp.average_rating DESC
        LIMIT ${servicesLim} OFFSET ${off}
      `;
    }

    if (types.includes('weekly_menus')) {
      results.weekly_menus = await sql`
        SELECT
          wm.id, wm.title AS name, wm.description,
          wm.week_start, wm.items, wm.slug,
          cp.display_name AS cook_name, cp.id AS cook_id, cp.profile_slug AS cook_slug,
          'weekly_menu' AS entity_type
        FROM weekly_menus wm
        JOIN cook_profiles cp ON cp.id = wm.cook_id
        WHERE wm.is_published = true
          AND (wm.title ILIKE ${'%' + query + '%'} OR wm.description ILIKE ${'%' + query + '%'})
        ORDER BY wm.week_start DESC
        LIMIT ${lim} OFFSET ${off}
      `;
    }

    if (types.includes('stories')) {
      results.stories = await sql`
        SELECT
          s.id, s.caption AS name, s.media_url AS image,
          s.media_type, s.video_url, s.video_thumbnail,
          s.created_at,
          cp.display_name AS cook_name, cp.id AS cook_id, cp.profile_slug AS cook_slug,
          'story' AS entity_type
        FROM stories s
        JOIN cook_profiles cp ON cp.id = s.cook_id
        WHERE s.expires_at > now()
          AND (s.caption ILIKE ${'%' + query + '%'})
        ORDER BY s.created_at DESC
        LIMIT ${lim} OFFSET ${off}
      `;
    }

    if (types.includes('customer_posts')) {
      results.customer_posts = await sql`
        SELECT
          cp.id, LEFT(cp.body, 80) AS name, cp.photo_urls[1] AS image,
          cp.body AS description, cp.like_count,
          cp.video_url, cp.video_thumbnail,
          u.full_name AS author_name, u.avatar_url AS author_avatar,
          'customer_post' AS entity_type
        FROM customer_posts cp
        JOIN users u ON u.id = cp.user_id
        WHERE cp.status = 'published'
          AND cp.body ILIKE ${'%' + query + '%'}
        ORDER BY cp.created_at DESC
        LIMIT ${lim} OFFSET ${off}
      `;
    }

    // Autocomplete suggestions. Each branch of a UNION that has its own LIMIT
    // must be parenthesised, or Postgres rejects the whole query.
    const suggestions = await sql`
      (SELECT display_name AS label, 'cook' AS type, profile_slug AS slug FROM cook_profiles
       WHERE display_name ILIKE ${'%' + query + '%'} AND is_active = true LIMIT 3)
      UNION ALL
      (SELECT title AS label, 'dish' AS type, slug FROM menu_items
       WHERE is_active = true AND title ILIKE ${'%' + query + '%'} LIMIT 3)
      UNION ALL
      (SELECT title AS label, 'course' AS type, slug FROM courses
       WHERE is_published = true AND title ILIKE ${'%' + query + '%'} LIMIT 2)
      UNION ALL
      (SELECT title AS label, 'product' AS type, slug FROM digital_products
       WHERE is_published = true AND title ILIKE ${'%' + query + '%'} LIMIT 2)
      LIMIT 10
    `;

    res.json({ results, suggestions, query, intent });
  } catch (err) {
    console.error('search error:', err);
    res.status(500).json({ error: 'Search failed' });
  }
});

// ── GET /api/search/autocomplete?q= ─────────────────────────────────────────
router.get('/autocomplete', async (req, res) => {
  try {
    const { q } = req.query;
    if (!q || q.trim().length < 1) return res.json({ suggestions: [] });

    const query = q.trim();
    const suggestions = await sql`
      (SELECT display_name AS label, 'cook' AS type, id, profile_slug AS slug, avatar_url AS image
       FROM cook_profiles
       WHERE verification_status = 'approved' AND display_name ILIKE ${'%' + query + '%'} LIMIT 4)
      UNION ALL
      (SELECT title AS label, 'dish' AS type, id, slug, photos[1] AS image
       FROM menu_items
       WHERE is_active = true AND title ILIKE ${'%' + query + '%'} LIMIT 4)
      UNION ALL
      (SELECT title AS label, 'course' AS type, id, slug, cover_image AS image
       FROM courses
       WHERE is_published = true AND title ILIKE ${'%' + query + '%'} LIMIT 2)
      LIMIT 10
    `;
    res.json({ suggestions });
  } catch (err) {
    res.status(500).json({ error: 'Autocomplete failed' });
  }
});

// ── GET /api/search/trending ─────────────────────────────────────────────────
router.get('/trending', async (req, res) => {
  try {
    // `query`, not `term` — that is the column, and the mobile SearchTrending
    // type is { query, count }.
    const trending = await sql`
      SELECT query, count, unique_user_count, order_conversion_count
      FROM search_trending
      WHERE last_seen > now() - INTERVAL '7 days'
      ORDER BY (
        COALESCE(count, 0)         * 0.4 +
        order_conversion_count     * 0.4 +
        unique_user_count          * 0.2
      ) DESC
      LIMIT 10
    `;
    res.json({ trending });
  } catch (err) {
    console.error('GET /search/trending:', err);
    res.status(500).json({ error: 'Failed to load trending searches' });
  }
});

// ── GET /api/search/recent?userId= ──────────────────────────────────────────
router.get('/recent', async (req, res) => {
  try {
    const { userId } = req.query;
    if (!userId) return res.json({ recent: [] });

    const recent = await sql`
      SELECT DISTINCT ON (query) query, result_type, created_at
      FROM search_history
      WHERE user_id = ${userId}
      ORDER BY query, created_at DESC
      LIMIT 10
    `;
    res.json({ recent });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load recent searches' });
  }
});

// ── POST /api/search/recent ──────────────────────────────────────────────────
router.post('/recent', async (req, res) => {
  try {
    const { userId, query, result_type } = req.body;
    if (!userId || !query) return res.status(400).json({ error: 'userId and query required' });

    await sql`
      INSERT INTO search_history (user_id, query, result_type)
      VALUES (${userId}, ${query}, ${result_type ?? null})
    `;
    res.json({ saved: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save search' });
  }
});

// ── DELETE /api/search/recent/:userId ────────────────────────────────────────
router.delete('/recent/:userId', async (req, res) => {
  try {
    await sql`DELETE FROM search_history WHERE user_id = ${req.params.userId}`;
    res.json({ cleared: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to clear search history' });
  }
});

module.exports = router;
