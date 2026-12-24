'use strict';

const express = require('express');
const router  = express.Router();
const { optionalAuth } = require('../middleware/auth');
const { sql }          = require('../supabase/db');
const ranking          = require('../services/ranking');
const ig               = require('../services/interestGraph');
const { stripOwnerOnly } = require('../utils/cookPrivacy');
const { resolveFeedScope, widen, publicScope } = require('../utils/feedScope');
const { hiddenUserIds, hiddenCookIds, isBlockedBetween, cookUserId } = require('../utils/blocks');

// The menu_items columns a home-feed card reads (mobile app/(customer)/index.tsx,
// released and current), plus a few cheap descriptive ones.
const FEED_DISH_FIELDS = [
  'id', 'cook_id', 'mode', 'title', 'description', 'photos', 'unit_price', 'currency_code',
  'total_slots', 'slots_claimed', 'is_surprise_drop', 'is_gold_early_access',
  'cuisine_type', 'dietary_labels', 'allergens', 'available_date', 'realtime_available',
];
const feedDish = (d) => Object.fromEntries(FEED_DISH_FIELDS.filter(k => k in d).map(k => [k, d[k]]));

// ── GET /api/feed/home ────────────────────────────────────────────────────────
// Primary home feed. Works with or without auth; anonymous users get
// a generic ranked feed without personalisation.
//
// Query: lat/lng (precise location: 80 km radius), else country (ISO-2: the
// viewer's chosen content location or phone region). See utils/feedScope.js.
router.get('/home', optionalAuth, async (req, res) => {
  try {
    const { lat, lng, limit = 30 } = req.query;
    const userId = req.user?.id ?? null;
    const hasGeo = Number.isFinite(parseFloat(lat)) && Number.isFinite(parseFloat(lng));
    const latN   = hasGeo ? parseFloat(lat) : null;
    const lngN   = hasGeo ? parseFloat(lng) : null;
    const pageLimit = Math.min(parseInt(limit) || 30, 60);
    let scope = resolveFeedScope(req, { hasGeo });
    // People the viewer blocked, or who blocked them (migration 080).
    const hidden = await hiddenUserIds(userId);
    const hiddenCooks = await hiddenCookIds(hidden);

    // ── 1. Load user interest graph (authenticated only) ──────────────────
    let userGraph = null;
    if (userId) {
      try { userGraph = await ig.getOrCreateGraph(userId); } catch {}
    }

    // ── 2. Candidate generation — approved cooks with creator_score ───────
    let candidates = await loadCandidates(scope);
    // Nothing near the viewer, or in their country, yet: show the best
    // worldwide, and say so. Without this, a viewer who shared their location
    // anywhere with no kitchen within 80 km got an empty home screen.
    if (!candidates.length && (scope.type === 'country' || scope.type === 'nearby')) {
      scope = widen(scope);
      candidates = await loadCandidates(scope);
    }

    async function loadCandidates(sc) {
      const inCountry = sc.market.length > 0;
      const nearby = hasGeo && sc.type === 'nearby'; // the 80 km radius applies only here
      return sql`
      SELECT
        cp.*,
        u.full_name, u.avatar_url, u.country_code,
        COALESCE(csd.creator_score, 0)         AS creator_score,
        COALESCE(csd.avg_rating_90d, cp.average_rating, 0) AS display_rating,
        ${hasGeo ? sql`
          ROUND((
            6371 * acos(
              cos(radians(${latN})) * cos(radians(cp.latitude))
              * cos(radians(cp.longitude) - radians(${lngN}))
              + sin(radians(${latN})) * sin(radians(cp.latitude))
            )
          )::numeric, 1)
        ` : sql`0::numeric`} AS distance_km
      FROM cook_profiles cp
      JOIN users u ON u.id = cp.user_id
      LEFT JOIN creator_score_dimensions csd ON csd.cook_id = cp.id
      WHERE cp.verification_status = 'approved'
        AND NOT (cp.user_id = ANY(${hidden}::uuid[]))
        AND (
          ${!nearby}
          OR (
            cp.latitude IS NOT NULL AND cp.longitude IS NOT NULL
            AND (
              6371 * acos(
                cos(radians(${latN})) * cos(radians(cp.latitude))
                * cos(radians(cp.longitude) - radians(${lngN}))
                + sin(radians(${latN})) * sin(radians(cp.latitude))
              )
            ) <= 80
          )
        )
        AND (${!inCountry} OR cp.country_code::text = ANY(${sc.market}::text[]))
      ORDER BY COALESCE(csd.creator_score, 0) DESC
      LIMIT 200
    `;
    }

    if (!candidates.length) {
      return res.json({
        for_you: [], live: [], trending: [], new_this_week: [], order_again: [],
        weekly_menus: [], courses: [], scope: publicScope(scope),
      });
    }

    const cookIds = candidates.map(c => c.id);

    // ── 3. Batch-fetch enrichment data ────────────────────────────────────
    const [todayItems, modes, discounts, storyCounts, orderedByUser, trendingIds] = await Promise.all([
      // At most 4 of today's dishes per creator: the feed shows the first one or
      // two. Loading every dish of 200 creators (~1,600 full rows) on every
      // home-screen load was most of this endpoint's cost under load.
      sql`
        SELECT * FROM (
          SELECT mi.*, row_number() OVER (PARTITION BY mi.cook_id ORDER BY mi.created_at DESC) AS _rn
          FROM menu_items mi
          WHERE mi.cook_id = ANY(${cookIds}::uuid[]) AND mi.is_active = true
            AND (mi.available_date = CURRENT_DATE OR mi.realtime_available = true)
            AND mi.slots_claimed < mi.total_slots
        ) t WHERE _rn <= 4
        ORDER BY created_at DESC
      `,
      sql`SELECT cook_id, mode FROM cook_modes WHERE cook_id = ANY(${cookIds}::uuid[]) AND is_enabled = true`,
      sql`
        SELECT * FROM cook_discounts
        WHERE cook_id = ANY(${cookIds}::uuid[]) AND is_active = true
          AND (starts_at IS NULL OR starts_at <= NOW())
          AND (ends_at IS NULL OR ends_at > NOW())
      `,
      sql`
        SELECT cook_id, COUNT(*) AS story_count
        FROM stories
        WHERE cook_id = ANY(${cookIds}::uuid[]) AND is_active = true AND expires_at > NOW()
        GROUP BY cook_id
      `,
      userId ? sql`
        SELECT DISTINCT cook_id FROM orders
        WHERE customer_id = ${userId} AND cook_id = ANY(${cookIds}::uuid[]) AND status = 'delivered'
      ` : sql`SELECT null::uuid AS cook_id WHERE false`,
      sql`SELECT entity_id FROM trending_entities WHERE entity_type = 'creator' ORDER BY trending_score DESC LIMIT 20`,
    ]);

    const itemsByC     = todayItems.reduce((a, i) => { (a[i.cook_id] ??= []).push(i); return a; }, {});
    const modesByC     = modes.reduce((a, m) => { (a[m.cook_id] ??= []).push(m.mode); return a; }, {});
    const discByC      = discounts.reduce((a, d) => { (a[d.cook_id] ??= []).push(d); return a; }, {});
    const storyByC     = storyCounts.reduce((a, s) => { a[s.cook_id] = parseInt(s.story_count); return a; }, {});
    const orderedSet   = new Set(orderedByUser.map(r => r.cook_id));
    const trendingSet  = new Set(trendingIds.map(r => r.entity_id));

    // ── 4. Attach enrichment + score ──────────────────────────────────────
    const enriched = candidates.map(c => {
      const e = {
        ...c,
        today_items:      (itemsByC[c.id] ?? []).map(({ _rn, ...i }) => i),
        enabled_modes:    modesByC[c.id] ?? [],
        active_discounts: discByC[c.id]  ?? [],
        has_story:        (storyByC[c.id] ?? 0) > 0,
        _has_ordered:     orderedSet.has(c.id),
      };
      // Score the enriched creator: ranking reads today_items (availability,
      // menu cuisine), which the bare candidate row never had.
      e._feed_score = ranking.scoreFeed(e, userGraph, hasGeo ? { lat: latN, lng: lngN } : null);
      return e;
    });

    // ── 5. Score, anti-monopoly, and split into sections ──────────────────
    const sorted = enriched
      .sort((a, b) => b._feed_score - a._feed_score);
    const diversified = ranking.applyAntiMonopoly(sorted);

    const liveCooks      = enriched.filter(c => c.is_live).slice(0, 10);
    const newThisWeek    = [...enriched]
      .filter(c => {
        const d = new Date(c.joined_at ?? c.created_at ?? 0);
        return Date.now() - d.getTime() < 7 * 24 * 60 * 60 * 1000;
      })
      .sort((a, b) => new Date(b.joined_at ?? 0) - new Date(a.joined_at ?? 0))
      .slice(0, 8);

    const trendingCooks  = enriched
      .filter(c => trendingSet.has(c.id))
      .sort((a, b) => (b.creator_score ?? 0) - (a.creator_score ?? 0))
      .slice(0, 10);

    // Order-again: return cooks the user has ordered from before
    const orderAgainCooks = userId
      ? enriched.filter(c => c._has_ordered).sort((a, b) => b._feed_score - a._feed_score).slice(0, 5)
      : [];

    const forYou = diversified.slice(0, pageLimit);

    // ── 6. Weekly menus + courses (parallel) ─────────────────────────────
    const [weeklyMenusRows, coursesRows] = await Promise.all([
      sql`
        SELECT wmp.id, wmp.cook_id, wmp.week_start_date, wmp.is_published,
               cp.display_name AS cook_name, cp.avatar_url AS cook_avatar,
               COALESCE(csd.creator_score, 0) AS creator_score
        FROM weekly_meal_plans wmp
        JOIN cook_profiles cp ON cp.id = wmp.cook_id
        LEFT JOIN creator_score_dimensions csd ON csd.cook_id = wmp.cook_id
        WHERE wmp.is_published = true
          AND wmp.week_start_date >= date_trunc('week', CURRENT_DATE)
          AND (${scope.type !== 'country'} OR cp.country_code::text = ANY(${scope.market}::text[]))
        ORDER BY csd.creator_score DESC NULLS LAST, wmp.updated_at DESC
        LIMIT 6
      `,
      // Recent enrolments are counted once, not once per course in a
      // subquery (84 ms -> 10 ms on the stress database).
      sql`
        WITH recent_enrolments AS (
          SELECT course_id, COUNT(*) AS n FROM course_enrollments
          WHERE enrolled_at >= NOW() - INTERVAL '90 days'
          GROUP BY course_id
        )
        SELECT c.id, c.cook_id, c.title, c.cover_image, c.price, c.is_free,
               c.enrollment_count, c.lesson_count,
               cp.display_name AS cook_name,
               COALESCE(csd.creator_score, 0) AS creator_score
        FROM courses c
        JOIN cook_profiles cp ON cp.id = c.cook_id
        LEFT JOIN creator_score_dimensions csd ON csd.cook_id = c.cook_id
        LEFT JOIN recent_enrolments re ON re.course_id = c.id
        WHERE c.is_published = true
        -- Courses can be taken anywhere, so none are hidden: the viewer's own
        -- country's come first.
        ORDER BY (cp.country_code::text = ANY(${scope.market}::text[])) DESC,
                 COALESCE(re.n, 0) DESC, csd.creator_score DESC NULLS LAST, c.id
        LIMIT 10
      `,
    ]);

    // Strip private social handles and every owner-only column (bank, ID,
    // documents, exact location, social-login data) before responding: this
    // route needs no login. Ranking above has already used the coordinates.
    // Dishes go out with only what a feed card shows: whole menu_items rows
    // (about 50 columns, 4 per creator) were ~90% of a 300 KB response.
    // Ranking above has already read the full rows.
    const stripHandles = ({ instagram_handle, tiktok_handle, youtube_url, twitter_handle, _feed_score, _has_ordered, ...c }) =>
      stripOwnerOnly({ ...c, today_items: (c.today_items ?? []).map(feedDish) });

    res.json({
      for_you:      forYou.map(stripHandles),
      live:         liveCooks.map(stripHandles),
      trending:     trendingCooks.map(stripHandles),
      new_this_week: newThisWeek.map(stripHandles),
      order_again:  orderAgainCooks.map(stripHandles),
      weekly_menus: weeklyMenusRows.filter(w => !hiddenCooks.includes(w.cook_id)),
      courses:      coursesRows.filter(c => !hiddenCooks.includes(c.cook_id)),
      scope:        publicScope(scope),
    });
  } catch (err) {
    console.error('GET /feed/home:', err);
    res.status(500).json({ error: 'Failed to load feed' });
  }
});

module.exports = router;
