const express = require('express');
const router = express.Router();
const { authenticate, optionalAuth } = require('../middleware/auth');
const { sql } = require('../supabase/db');
const { phoneKey } = require('../utils/phone');
const { DEFAULT_CURRENCY, currencyForPhone, normalizeCurrency } = require('../utils/currency');
const { countryForPhone } = require('../utils/countries');
const { creatorTypesError } = require('../utils/creatorTypes');
const { sendPushByLang } = require('../services/push');
const { msg, render, langsOf } = require('../notifications/i18n');
const { verifiedHandleFor, publicSocialStanding, liveUrl } = require('./socialVerify');

// Both GET routes below are public (shared links resolve through /:id) and
// select cp.*, so owner-only columns are removed from every row a stranger receives.
const { stripOwnerOnly } = require('../utils/cookPrivacy');

// ── GET /api/cooks ──────────────────────────────────────────────────────────
// List cooks, optionally filtered by proximity / mode / health
router.get('/', async (req, res) => {
  try {
    const { lat, lng, radius = 20, mode, health, limit = 30, offset = 0 } = req.query;

    let cooks;
    if (lat && lng) {
      const latN = parseFloat(lat);
      const lngN = parseFloat(lng);
      const radKm = parseFloat(radius);
      cooks = await sql`
        SELECT
          cp.*,
          u.full_name, u.avatar_url, u.country_code,
          COALESCE(csd.creator_score, 0) AS creator_score,
          ROUND((
            6371 * acos(
              cos(radians(${latN})) * cos(radians(cp.latitude))
              * cos(radians(cp.longitude) - radians(${lngN}))
              + sin(radians(${latN})) * sin(radians(cp.latitude))
            )
          )::numeric, 1) AS distance_km
        FROM cook_profiles cp
        JOIN users u ON u.id = cp.user_id
        LEFT JOIN creator_score_dimensions csd ON csd.cook_id = cp.id
        WHERE cp.verification_status = 'approved'
          AND (${mode ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM cook_modes cm
            WHERE cm.cook_id = cp.id AND cm.mode = ${mode ?? null} AND cm.is_enabled = true
          ))
          AND (${health === 'true' ? 'true' : null}::boolean IS NULL
               OR cp.is_health_kitchen = true)
          AND cp.latitude IS NOT NULL AND cp.longitude IS NOT NULL
          AND (
            6371 * acos(
              cos(radians(${latN})) * cos(radians(cp.latitude))
              * cos(radians(cp.longitude) - radians(${lngN}))
              + sin(radians(${latN})) * sin(radians(cp.latitude))
            )
          ) <= ${radKm}
        ORDER BY
          cp.is_live DESC,
          (EXISTS(SELECT 1 FROM stories s WHERE s.cook_id = cp.id AND s.is_active = true AND s.expires_at > NOW()))::int DESC,
          COALESCE(csd.creator_score, 0) DESC
        LIMIT ${Math.min(parseInt(limit), 100)} OFFSET ${parseInt(offset)}
      `;
    } else {
      cooks = await sql`
        SELECT cp.*, u.full_name, u.avatar_url, u.country_code,
               COALESCE(csd.creator_score, 0) AS creator_score,
               0 AS distance_km
        FROM cook_profiles cp
        JOIN users u ON u.id = cp.user_id
        LEFT JOIN creator_score_dimensions csd ON csd.cook_id = cp.id
        WHERE cp.verification_status = 'approved'
          AND (${mode ?? null}::text IS NULL OR EXISTS (
            SELECT 1 FROM cook_modes cm
            WHERE cm.cook_id = cp.id AND cm.mode = ${mode ?? null} AND cm.is_enabled = true
          ))
          AND (${health === 'true' ? 'true' : null}::boolean IS NULL
               OR cp.is_health_kitchen = true)
        ORDER BY
          cp.is_live DESC,
          (EXISTS(SELECT 1 FROM stories s WHERE s.cook_id = cp.id AND s.is_active = true AND s.expires_at > NOW()))::int DESC,
          COALESCE(csd.creator_score, 0) DESC
        LIMIT ${Math.min(parseInt(limit), 100)} OFFSET ${parseInt(offset)}
      `;
    }

    if (!cooks.length) return res.json({ cooks: [], total: 0 });

    const cookIds = cooks.map(c => c.id);

    // Today's items per cook
    const todayItems = await sql`
      SELECT * FROM menu_items
      WHERE cook_id = ANY(${cookIds}::uuid[])
        AND is_active = true
        AND (available_date = CURRENT_DATE OR realtime_available = true)
        AND slots_claimed < total_slots
      ORDER BY created_at DESC
    `;

    // Enabled modes per cook
    const modes = await sql`
      SELECT cook_id, mode FROM cook_modes
      WHERE cook_id = ANY(${cookIds}::uuid[]) AND is_enabled = true
    `;

    // Active discounts per cook
    const discounts = await sql`
      SELECT * FROM cook_discounts
      WHERE cook_id = ANY(${cookIds}::uuid[])
        AND is_active = true
        AND (starts_at IS NULL OR starts_at <= NOW())
        AND (ends_at IS NULL OR ends_at > NOW())
    `;

    // Active story counts per cook
    const storyCounts = await sql`
      SELECT cook_id, COUNT(*) AS story_count
      FROM stories
      WHERE cook_id = ANY(${cookIds}::uuid[])
        AND is_active = true AND expires_at > NOW()
      GROUP BY cook_id
    `;

    const itemsByC   = todayItems.reduce((a, i) => { (a[i.cook_id] ??= []).push(i); return a; }, {});
    const modesByC   = modes.reduce((a, m) => { (a[m.cook_id] ??= []).push(m.mode); return a; }, {});
    const discByC    = discounts.reduce((a, d) => { (a[d.cook_id] ??= []).push(d); return a; }, {});
    const storyByC   = storyCounts.reduce((a, s) => { a[s.cook_id] = parseInt(s.story_count); return a; }, {});

    // Self-typed handles stay stripped — unverified, and a card is a public
    // endorsement. social_oauth_data is stripped too and replaced by the curated
    // verified-only block, so the platform user id never reaches a buyer.
    const result = cooks.map(({
      instagram_handle, tiktok_handle, youtube_url, twitter_handle,
      social_oauth_data, ...c
    }) => ({
      ...stripOwnerOnly(c),
      ...publicSocialStanding(social_oauth_data),
      today_items:      itemsByC[c.id] ?? [],
      enabled_modes:    modesByC[c.id] ?? [],
      active_discounts: discByC[c.id] ?? [],
      has_story:        (storyByC[c.id] ?? 0) > 0,
    }));

    res.json({ cooks: result, total: result.length });
  } catch (err) {
    console.error('GET /cooks:', err);
    res.status(500).json({ error: 'Failed to fetch cooks' });
  }
});

// Must stay ABOVE GET /:id. Express matches in definition order and /:id takes
// any single segment, so while this sat below it every call landed there instead
// and came back 500 "Failed to fetch cook" — invalid uuid "customer-lookup".
// ── GET /api/cooks/customer-lookup?phone=xxx ─────────────────────────────────
// Lets a cook look up a registered customer by phone to invoice/quote them.
router.get('/customer-lookup', authenticate, async (req, res) => {
  const { phone } = req.query;
  if (!phone) return res.status(400).json({ error: 'phone required' });
  // Same national-number key verify-otp uses. Full-digit equality still missed a
  // customer stored as "08020745675" when the cook typed "2348020745675".
  const key = phoneKey(phone);
  if (!key) return res.status(400).json({ error: 'phone required' });
  const rows = await sql`
    SELECT id, full_name, phone FROM users
    WHERE phone = ${phone}
       OR RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10) = ${key}
    ORDER BY (phone = ${phone}) DESC, created_at ASC
    LIMIT 1
  `;
  if (!rows.length) return res.status(404).json({ error: 'No user found with that phone number' });
  res.json({ user: { id: rows[0].id, name: rows[0].full_name, phone: rows[0].phone } });
});

// ── GET /api/cooks/:id ──────────────────────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Share links carry a username as often as an id; comparing a username with the
    // uuid column makes Postgres throw, so only match the column the value can be.
    const cooks = UUID_RE.test(id)
      ? await sql`
          SELECT cp.*, u.full_name, u.avatar_url, u.country_code
          FROM cook_profiles cp
          JOIN users u ON u.id = cp.user_id
          WHERE cp.id = ${id}
        `
      : await sql`
          SELECT cp.*, u.full_name, u.avatar_url, u.country_code
          FROM cook_profiles cp
          JOIN users u ON u.id = cp.user_id
          WHERE lower(cp.username) = lower(${id})
        `;
    if (!cooks.length) return res.status(404).json({ error: 'Cook not found' });
    // A kitchen that blocked the viewer is gone for them; one the viewer blocked
    // still opens, flagged, so they can unblock it (migration 080).
    const blockRows = req.user ? await sql`
      SELECT blocker_id FROM user_blocks
      WHERE (blocker_id = ${cooks[0].user_id} AND blocked_id = ${req.user.id})
         OR (blocker_id = ${req.user.id} AND blocked_id = ${cooks[0].user_id})` : [];
    if (blockRows.some(r => r.blocker_id === cooks[0].user_id)) return res.status(404).json({ error: 'Cook not found' });
    const viewerBlocked = blockRows.length > 0;
    const {
      instagram_handle, tiktok_handle, youtube_url, twitter_handle,
      social_oauth_data, ...cook
    } = cooks[0];
    if (req.user?.id !== cook.user_id) stripOwnerOnly(cook);

    const [modes, specs, todayItems, realtimeItems, weekPlan, discounts, storyRows] = await Promise.all([
      sql`SELECT mode FROM cook_modes WHERE cook_id = ${cook.id} AND is_enabled = true`,
      sql`SELECT specialisation FROM cook_health_specialisations WHERE cook_id = ${cook.id}`,
      sql`SELECT * FROM menu_items WHERE cook_id = ${cook.id} AND is_active = true AND available_date = CURRENT_DATE ORDER BY created_at DESC`,
      sql`SELECT * FROM menu_items WHERE cook_id = ${cook.id} AND is_active = true AND realtime_available = true AND realtime_slots_claimed < realtime_slots ORDER BY created_at DESC`,
      sql`
        SELECT wmp.*, json_agg(mi.* ORDER BY mi.available_date) FILTER (WHERE mi.id IS NOT NULL) AS items
        FROM weekly_meal_plans wmp
        LEFT JOIN menu_items mi ON mi.meal_plan_id = wmp.id AND mi.is_active = true
        WHERE wmp.cook_id = ${cook.id}
          AND wmp.week_start_date >= date_trunc('week', CURRENT_DATE)
          AND wmp.is_published = true
        GROUP BY wmp.id
        ORDER BY wmp.week_start_date DESC
        LIMIT 1
      `,
      sql`
        SELECT * FROM cook_discounts
        WHERE cook_id = ${cook.id} AND is_active = true
          AND (starts_at IS NULL OR starts_at <= NOW())
          AND (ends_at IS NULL OR ends_at > NOW())
      `,
      sql`SELECT COUNT(*) AS cnt FROM stories WHERE cook_id = ${cook.id} AND is_active = true AND expires_at > NOW()`,
    ]);

    res.json({
      cook: {
        ...cook,
        ...publicSocialStanding(social_oauth_data),
        enabled_modes: modes.map(m => m.mode),
        health_specialisations: specs.map(s => s.specialisation),
        active_discounts: discounts,
        has_story: parseInt(storyRows[0]?.cnt ?? 0) > 0,
        viewer_blocked: viewerBlocked,
      },
      today_items:    todayItems,
      realtime_items: realtimeItems,
      week_plan:      weekPlan[0] ?? null,
    });
  } catch (err) {
    console.error('GET /cooks/:id:', err);
    res.status(500).json({ error: 'Failed to fetch cook' });
  }
});

// ── PATCH /api/cooks/:id ────────────────────────────────────────────────────
router.patch('/:id', authenticate, async (req, res) => {
  try {
    // 'me' resolves to the caller's own profile (mobile saveBankAccount uses it)
    const cooks = req.params.id === 'me'
      ? await sql`SELECT id, user_id FROM cook_profiles WHERE user_id = ${req.user.id}`
      : await sql`SELECT id, user_id FROM cook_profiles WHERE id = ${req.params.id}`;
    if (!cooks.length || cooks[0].user_id !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const id = cooks[0].id;

    const {
      display_name, bio, location, admin_area,
      storefront_title, storefront_bio,
      open_time_default, close_time_default, open_hours_by_day,
      is_accepting_tips, instagram_handle, tiktok_handle, youtube_url, twitter_handle,
      bank_name, bank_code, bank_account_number, bank_account_name,
      health_credential_type, health_credential_number,
      otp_required,
    } = req.body;

    const updated = await sql`
      UPDATE cook_profiles SET
        display_name             = COALESCE(${display_name ?? null},   display_name),
        bio                      = COALESCE(${bio ?? null},            bio),
        location                 = COALESCE(${location ?? null},       location),
        admin_area               = COALESCE(${admin_area ?? null},     admin_area),
        storefront_title         = COALESCE(${storefront_title ?? null}, storefront_title),
        storefront_bio           = COALESCE(${storefront_bio ?? null}, storefront_bio),
        open_time_default        = COALESCE(${open_time_default ?? null}, open_time_default),
        close_time_default       = COALESCE(${close_time_default ?? null}, close_time_default),
        open_hours_by_day        = COALESCE(${open_hours_by_day ? sql.json(open_hours_by_day) : null}::jsonb, open_hours_by_day),
        is_accepting_tips        = COALESCE(${is_accepting_tips ?? null}, is_accepting_tips),
        instagram_handle         = COALESCE(${instagram_handle ?? null}, instagram_handle),
        tiktok_handle            = COALESCE(${tiktok_handle ?? null},  tiktok_handle),
        youtube_url              = COALESCE(${youtube_url ?? null},    youtube_url),
        twitter_handle           = COALESCE(${twitter_handle ?? null}, twitter_handle),
        bank_verified = CASE WHEN COALESCE(${bank_account_number ?? null}, bank_account_number) IS DISTINCT FROM bank_account_number
                               OR COALESCE(${bank_code ?? null}, bank_code) IS DISTINCT FROM bank_code
                             THEN false ELSE bank_verified END,
        bank_name                = COALESCE(${bank_name ?? null},      bank_name),
        bank_code                = COALESCE(${bank_code ?? null},      bank_code),
        bank_account_number      = COALESCE(${bank_account_number ?? null}, bank_account_number),
        bank_account_name        = COALESCE(${bank_account_name ?? null}, bank_account_name),
        health_credential_type   = COALESCE(${health_credential_type ?? null}, health_credential_type),
        health_credential_number = COALESCE(${health_credential_number ?? null}, health_credential_number),
        otp_required             = COALESCE(${otp_required ?? null}, otp_required)
      WHERE id = ${id}
      RETURNING *
    `;

    res.json({ cook: updated[0] });
  } catch (err) {
    console.error('PATCH /cooks/:id:', err);
    res.status(500).json({ error: 'Failed to update cook' });
  }
});

// ── POST /api/cooks/onboard ─────────────────────────────────────────────────
router.post('/onboard', authenticate, async (req, res) => {
  try {
    const {
      display_name, username, pronouns,
      location, lga, admin_area, latitude, longitude, bio,
      bank_name, bank_code, bank_account_number, bank_account_name,
      instagram_handle, tiktok_handle, youtube_url, twitter_handle,
      kitchen_photos, profile_video_url, currency_code, creator_types,
    } = req.body;

    if (!display_name || !username) {
      return res.status(400).json({ error: 'display_name and username are required' });
    }

    // Optional: when omitted, a new profile gets the column default (home_cook).
    if (creator_types != null) {
      const typesError = creatorTypesError(creator_types);
      if (typesError) return res.status(400).json({ error: typesError });
    }
    const requestedTypes = creator_types ?? null;

    // If social handles are provided, the username must match one to prevent impersonation
    const handles = [instagram_handle, tiktok_handle, twitter_handle]
      .filter(Boolean)
      .map(h => h.replace(/^@/, '').trim().toLowerCase());
    if (handles.length > 0 && !handles.includes(username.toLowerCase())) {
      return res.status(400).json({ error: `Your username must exactly match one of your social handles (${handles.join(', ')}). This protects popular creators from impersonation.` });
    }

    // Allow the cook to reuse their own username; only block if taken by someone else
    const taken = await sql`SELECT id FROM cook_profiles WHERE username = ${username} AND user_id != ${req.user.id}`;
    if (taken.length) return res.status(409).json({ error: 'Username already taken' });

    const requestedCurrency = currency_code == null ? null : normalizeCurrency(currency_code);
    if (currency_code != null && !requestedCurrency) {
      return res.status(400).json({ error: 'currency_code must be a 3-letter ISO currency code' });
    }

    // UPSERT — safe to call multiple times (e.g. user re-runs onboarding or skips bank)
    const existing = await sql`SELECT id, currency_code FROM cook_profiles WHERE user_id = ${req.user.id}`;

    // A cook's currency relabels every price they've set without converting it,
    // so it may change only until money has moved: once an order exists, those
    // amounts are denominated and the currency is fixed.
    const currencyChange = existing.length > 0 && requestedCurrency && requestedCurrency !== existing[0].currency_code;
    if (currencyChange) {
      const hasOrders = await sql`SELECT 1 FROM orders WHERE cook_id = ${existing[0].id} LIMIT 1`;
      if (hasOrders.length) {
        return res.status(409).json({ error: 'Your currency can no longer be changed because you have orders. Contact support to change it.' });
      }
    }

    let profile;
    if (existing.length) {
      profile = await sql`
        UPDATE cook_profiles SET
          display_name = ${display_name}, username = ${username}, pronouns = ${pronouns ?? 'she_her'},
          location = COALESCE(${location ?? null}, location),
          admin_area = COALESCE(${admin_area ?? null}, admin_area),
          bio = COALESCE(${bio ?? null}, bio),
          bank_verified = CASE WHEN COALESCE(${bank_account_number ?? null}, bank_account_number) IS DISTINCT FROM bank_account_number
                                 OR COALESCE(${bank_code ?? null}, bank_code) IS DISTINCT FROM bank_code
                               THEN false ELSE bank_verified END,
          bank_name = COALESCE(${bank_name ?? null}, bank_name),
          bank_code = COALESCE(${bank_code ?? null}, bank_code),
          bank_account_number = COALESCE(${bank_account_number ?? null}, bank_account_number),
          bank_account_name = COALESCE(${bank_account_name ?? null}, bank_account_name),
          instagram_handle = COALESCE(${instagram_handle ?? null}, instagram_handle),
          tiktok_handle = COALESCE(${tiktok_handle ?? null}, tiktok_handle),
          twitter_handle = COALESCE(${twitter_handle ?? null}, twitter_handle),
          youtube_url = COALESCE(${youtube_url ?? null}, youtube_url),
          currency_code = COALESCE(${requestedCurrency}, currency_code),
          creator_types = COALESCE(${requestedTypes}::text[], creator_types)
        WHERE user_id = ${req.user.id}
        RETURNING *
      `;
      if (currencyChange) {
        // Keep the catalogue's labels in step with the cook (no orders yet, so
        // nothing denominated is being rewritten).
        const cookId = existing[0].id;
        await sql`UPDATE menu_items        SET currency_code = ${requestedCurrency} WHERE cook_id = ${cookId}`;
        await sql`UPDATE courses           SET currency_code = ${requestedCurrency}, currency = ${requestedCurrency} WHERE cook_id = ${cookId}`;
        await sql`UPDATE digital_products  SET currency_code = ${requestedCurrency}, currency = ${requestedCurrency} WHERE cook_id = ${cookId}`;
        await sql`UPDATE health_meal_plans SET currency = ${requestedCurrency} WHERE creator_id = ${cookId}`;
      }
    } else {
      // New cook: their onboarding choice, else their phone's country.
      const userRows = await sql`SELECT phone FROM users WHERE id = ${req.user.id}`;
      const newCookCurrency = requestedCurrency ?? currencyForPhone(userRows[0]?.phone) ?? DEFAULT_CURRENCY;
      profile = await sql`
        INSERT INTO cook_profiles (
          user_id, display_name, username, pronouns,
          location, lga, admin_area, latitude, longitude, bio,
          bank_name, bank_code, bank_account_number, bank_account_name,
          instagram_handle, tiktok_handle, youtube_url, twitter_handle,
          kitchen_photos, profile_video_url, verification_status, currency_code,
          country_code, creator_types
        ) VALUES (
          ${req.user.id}, ${display_name}, ${username}, ${pronouns ?? 'she_her'},
          ${location ?? null}, ${lga ?? null}, ${admin_area ?? null},
          ${latitude ?? null}, ${longitude ?? null}, ${bio ?? null},
          ${bank_name ?? null}, ${bank_code ?? null}, ${bank_account_number ?? null}, ${bank_account_name ?? null},
          ${instagram_handle ?? null}, ${tiktok_handle ?? null}, ${youtube_url ?? null}, ${twitter_handle ?? null},
          ${kitchen_photos ?? []}::text[], ${profile_video_url ?? null},
          'pending', ${newCookCurrency},
          ${countryForPhone(userRows[0]?.phone)},
          COALESCE(${requestedTypes}::text[], '{home_cook}')
        )
        RETURNING *
      `;
    }

    await sql`UPDATE users SET role = 'cook', full_name = ${display_name} WHERE id = ${req.user.id}`;
    res.status(200).json({ cook: profile[0] });
  } catch (err) {
    console.error('POST /cooks/onboard:', err);
    res.status(500).json({ error: 'Failed to create cook profile' });
  }
});

// ── PATCH /api/cooks/:id/live ───────────────────────────────────────────────
router.patch('/:id/live', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { is_live } = req.body;

    // Where they are streaming, if anywhere. Neither TikTok nor Instagram exposes
    // live status to third parties, so this is a declaration, not a detection.
    const rawPlatform = req.body.live_platform ?? null;
    if (rawPlatform !== null && !['tiktok', 'instagram'].includes(rawPlatform)) {
      return res.status(400).json({ error: "live_platform must be 'tiktok', 'instagram', or null" });
    }

    const cooks = await sql`
      SELECT user_id, display_name, social_oauth_data FROM cook_profiles WHERE id = ${id}
    `;
    if (!cooks.length || cooks[0].user_id !== req.user.id) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const cook = cooks[0];

    // A watch link is an endorsement, so it may only point at a handle OAuth
    // proved. Refusing loudly beats silently dropping the platform and leaving the
    // creator to wonder why nobody saw their stream.
    let platform = is_live ? rawPlatform : null;
    let handle   = null;
    if (platform) {
      handle = verifiedHandleFor(cook.social_oauth_data, platform);
      if (!handle) {
        return res.status(409).json({
          error: `Connect and verify your ${platform === 'tiktok' ? 'TikTok' : 'Instagram'} account before going live there.`,
          code: 'handle_not_verified',
          platform,
        });
      }
    }
    const watchUrl = platform ? liveUrl(platform, handle) : null;

    await sql`
      UPDATE cook_profiles SET
        is_live         = ${!!is_live},
        live_platform   = ${platform},
        live_started_at = ${is_live ? new Date().toISOString() : null}
      WHERE id = ${id}
    `;

    if (is_live) {
      // Auto-create a LIVE story (expires in 24h like all stories)
      const [story] = await sql`
        INSERT INTO stories (cook_id, type)
        VALUES (${id}, 'live')
        RETURNING id
      `;

      // Followers and push tokens are two different questions, and joining them
      // answered both wrongly: the inner join dropped every follower without a
      // registered token, so they got no IN-APP notification either — though an
      // in-app row needs no token at all — and a follower with two devices got two
      // identical rows, one per token.
      const followers = await sql`
        SELECT f.customer_id
        FROM follows f
        WHERE f.cook_id = ${id} AND f.notify_live = true
      `;
      const tokenRows = followers.length ? await sql`
        SELECT DISTINCT pt.token, u.language_preference AS lang
        FROM push_tokens pt
        JOIN follows f ON f.customer_id = pt.user_id
        JOIN users u ON u.id = pt.user_id
        WHERE f.cook_id = ${id} AND f.notify_live = true AND pt.token IS NOT NULL
      ` : [];

      if (followers.length > 0) {
        const cookName = cook.display_name ?? msg('common.a_cook');

        // Only promise a stream when there is one to watch. The old copy said
        // "tap to watch and order in real-time" for every kitchen that opened,
        // and nothing streamed — a broken promise on every notification.
        const platformName = platform === 'tiktok' ? 'TikTok' : 'Instagram';
        const title = platform
          ? msg('live.title_platform', { cook: cookName, platform: platformName })
          : msg('live.title_open', { cook: cookName });
        const body = platform
          ? msg('live.body_platform', { platform: platformName })
          : msg('live.body_open');

        // In-app notifications, each in the follower's language
        const langs = await langsOf(followers.map(f => f.customer_id));
        for (const f of followers) {
          const lang = langs.get(f.customer_id) ?? 'en';
          await sql`
            INSERT INTO notifications (user_id, type, title, body, data)
            VALUES (
              ${f.customer_id}, 'cook_live',
              ${render(title, lang)}, ${render(body, lang)},
              ${{ cook_id: id, story_id: story.id, live_platform: platform, watch_url: watchUrl }}::jsonb
            )
          `;
        }

        // Push notifications (fire-and-forget) — only to followers who have a
        // device registered, which is a strict subset of those notified in-app.
        if (tokenRows.length) sendPushByLang(tokenRows, {
          title,
          body,
          data: { type: 'cook_live', cook_id: id, live_platform: platform, watch_url: watchUrl },
        }).catch(() => {});
      }
    }

    res.json({ is_live: !!is_live, live_platform: platform, watch_url: watchUrl });
  } catch (err) {
    console.error('PATCH /cooks/:id/live:', err);
    res.status(500).json({ error: 'Failed to update live status' });
  }
});

// ── GET /api/cooks/:id/menu ─────────────────────────────────────────────────
// All published menu items for a cook (not just today)
router.get('/:id/menu', async (req, res) => {
  try {
    const { id } = req.params;
    const { from_date, to_date } = req.query;

    const items = await sql`
      SELECT * FROM menu_items
      WHERE cook_id = ${id}
        AND is_active = true
        AND (${from_date ?? null}::date IS NULL OR available_date >= ${from_date ?? null}::date)
        AND (${to_date ?? null}::date IS NULL OR available_date <= ${to_date ?? null}::date)
      ORDER BY available_date ASC, created_at DESC
    `;

    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch menu' });
  }
});

// ── GET /api/cooks/me/archive ────────────────────────────────────────────────
// Cook's full meal archive — every dish ever created with stats
router.get('/me/archive', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });
    const cookId = cooks[0].id;

    const { limit = 50, offset = 0 } = req.query;

    const items = await sql`
      SELECT
        mi.id, mi.title, mi.photos, mi.unit_price, mi.currency_code,
        mi.dietary_labels, mi.allergens, mi.is_active,
        mi.available_date, mi.created_at,
        mi.slots_claimed AS orders_count,
        COALESCE((
          SELECT COUNT(*) FROM cravings c WHERE c.menu_item_id = mi.id
        ), 0)::int AS craving_count,
        COALESCE((
          SELECT COUNT(*) FROM reviews r
          JOIN orders o ON o.id = r.order_id
          WHERE o.menu_item_id = mi.id
        ), 0)::int AS review_count,
        COALESCE((
          SELECT ROUND(AVG(r.rating)::numeric, 1) FROM reviews r
          JOIN orders o ON o.id = r.order_id
          WHERE o.menu_item_id = mi.id
        ), 0)::numeric AS avg_rating,
        COALESCE((
          SELECT SUM(o.cook_payout) FROM orders o
          WHERE o.menu_item_id = mi.id AND o.status NOT IN ('cancelled','refunded','pending_payment')
        ), 0)::numeric AS revenue
      FROM menu_items mi
      WHERE mi.cook_id = ${cookId}
      ORDER BY mi.created_at DESC
      LIMIT ${Math.min(parseInt(limit), 100)} OFFSET ${parseInt(offset)}
    `;

    res.json({ items });
  } catch (err) {
    console.error('GET /cooks/me/archive:', err);
    res.status(500).json({ error: 'Failed to fetch archive' });
  }
});

// ── PATCH /api/cooks/me/health-specialisations ───────────────────────────────
router.patch('/me/health-specialisations', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });
    const cookId = cooks[0].id;

    const { specialisations } = req.body;
    if (!Array.isArray(specialisations)) {
      return res.status(400).json({ error: 'specialisations must be an array' });
    }

    const VALID = [
      'diabetes','weight_loss','heart_health','pregnancy','postpartum',
      'child_nutrition','keto','low_sodium','high_protein','gut_health',
      'anti_inflammatory','general_wellness','vegan','vegetarian',
      'gluten_free','dairy_free','halal','low_carb',
    ];
    const filtered = specialisations.filter(s => VALID.includes(s));

    await sql`DELETE FROM cook_health_specialisations WHERE cook_id = ${cookId}`;
    if (filtered.length > 0) {
      for (const s of filtered) {
        await sql`
          INSERT INTO cook_health_specialisations (cook_id, specialisation)
          VALUES (${cookId}, ${s})
          ON CONFLICT DO NOTHING
        `;
      }
    }

    const isHealth = filtered.length > 0;
    await sql`UPDATE cook_profiles SET is_health_kitchen = ${isHealth} WHERE id = ${cookId}`;

    res.json({ specialisations: filtered, is_health_kitchen: isHealth });
  } catch (err) {
    console.error('PATCH /cooks/me/health-specialisations:', err);
    res.status(500).json({ error: 'Failed to update health specialisations' });
  }
});

// ── PATCH /api/cooks/me/kitchen-photos ──────────────────────────────────────
router.patch('/me/kitchen-photos', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });

    const { kitchen_photos, profile_video_url, banner_image_url } = req.body;

    const updated = await sql`
      UPDATE cook_profiles SET
        kitchen_photos    = COALESCE(${kitchen_photos ?? null}::text[], kitchen_photos),
        profile_video_url = COALESCE(${profile_video_url ?? null},       profile_video_url),
        banner_image_url  = COALESCE(${banner_image_url ?? null},        banner_image_url)
      WHERE id = ${cooks[0].id}
      RETURNING kitchen_photos, profile_video_url, banner_image_url
    `;
    res.json(updated[0]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to update kitchen media' });
  }
});

// ── GET /api/cooks/me/delivery-stats — cook delivery fulfillment stats ────────
router.get('/me/delivery-stats', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(404).json({ error: 'Cook profile not found' });
    const cookId = cooks[0].id;

    const [delivery, sla, ratings, eta] = await Promise.all([
      sql`
        SELECT
          COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered,
          COUNT(*) FILTER (WHERE status IN ('cancelled','refunded'))::int AS cancelled,
          COUNT(*) FILTER (WHERE status NOT IN ('pending_payment','payment_confirmed','cancelled','refunded'))::int AS total_active,
          ROUND(
            100.0 * COUNT(*) FILTER (WHERE status = 'delivered') /
            NULLIF(COUNT(*) FILTER (WHERE status NOT IN ('pending_payment','payment_confirmed')), 0),
            1
          ) AS delivery_success_rate
        FROM orders WHERE cook_id = ${cookId}
          AND created_at >= NOW() - INTERVAL '30 days'
      `,
      sql`
        SELECT
          COUNT(*) FILTER (WHERE delivery_sla_breached = false AND delivered_at IS NOT NULL)::int AS on_time,
          COUNT(*) FILTER (WHERE delivery_sla_breached = true)::int AS late,
          ROUND(AVG(
            EXTRACT(EPOCH FROM (delivered_at - accepted_at)) / 60
          ), 0) AS avg_delivery_minutes
        FROM orders
        WHERE cook_id = ${cookId}
          AND delivered_at IS NOT NULL AND accepted_at IS NOT NULL
          AND created_at >= NOW() - INTERVAL '30 days'
      `,
      sql`
        SELECT ROUND(AVG(rating), 1) AS avg_rating, COUNT(*)::int AS review_count
        FROM reviews WHERE cook_id = ${cookId}
          AND created_at >= NOW() - INTERVAL '30 days'
      `,
      sql`
        SELECT
          COUNT(*) FILTER (WHERE delivered_at IS NOT NULL AND prep_time_minutes IS NOT NULL)::int AS total_with_eta,
          COUNT(*) FILTER (
            WHERE delivered_at IS NOT NULL
              AND prep_time_minutes IS NOT NULL
              AND accepted_at IS NOT NULL
              AND EXTRACT(EPOCH FROM (delivered_at - accepted_at)) / 60 <= prep_time_minutes * 1.2
          )::int AS delivered_on_eta,
          ROUND(AVG(
            CASE WHEN delivered_at IS NOT NULL AND accepted_at IS NOT NULL AND prep_time_minutes IS NOT NULL
              THEN EXTRACT(EPOCH FROM (delivered_at - accepted_at)) / 60 - prep_time_minutes
            END
          ), 1) AS avg_variance_minutes
        FROM orders
        WHERE cook_id = ${cookId}
          AND created_at >= NOW() - INTERVAL '30 days'
      `,
    ]);

    const etaRow = eta[0] ?? {};
    const etaPct = etaRow.total_with_eta > 0
      ? Math.round((etaRow.delivered_on_eta / etaRow.total_with_eta) * 100)
      : null;

    res.json({
      delivery: delivery[0],
      sla: sla[0],
      ratings: ratings[0],
      eta: {
        on_eta_pct: etaPct,
        avg_variance_minutes: etaRow.avg_variance_minutes ?? null,
        total_with_eta: etaRow.total_with_eta ?? 0,
      },
    });
  } catch (err) {
    console.error('GET /cooks/me/delivery-stats:', err);
    res.status(500).json({ error: 'Failed to fetch delivery stats' });
  }
});

module.exports = router;
