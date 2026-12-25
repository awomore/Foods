require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const Sentry = require('@sentry/node');
const net = require('net');

const app = express();
const PORT = process.env.PORT || 3000;

// Sentry — init before any middleware so it can instrument all requests
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? 'production',
    beforeSend(event) {
      if (event.request?.data) {
        const scrubbed = { ...event.request.data };
        for (const key of ['phone', 'otp', 'bvn', 'nin', 'account_number', 'password', 'token', 'access_token']) {
          if (scrubbed[key]) scrubbed[key] = '[Filtered]';
        }
        event.request.data = scrubbed;
      }
      return event;
    },
  });
}

// ── Middleware ──────────────────────────────────────────────
// The caller's real address. Railway routes through more than one proxy hop,
// so `trust proxy` 1 resolved req.ip to a Railway address (152.233.29.x) and
// the whole fleet shared a few rate-limit buckets. `trust proxy` true fixed
// that but made req.ip the LEFTMOST X-Forwarded-For entry, which the caller
// writes: anyone could send a fresh fake address per request and never be
// rate-limited. Railway's edge sets X-Real-IP to the address it actually saw
// (docs.railway.com, Networking > Specs & Limits), so on Railway that is the
// only header trusted; anywhere else req.ip is the socket peer. X-Forwarded-For
// is never read.
const ON_RAILWAY = !!(process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID);
app.set('trust proxy', false);
app.use((req, _res, next) => {
  const realIp = String(req.headers['x-real-ip'] ?? '').trim();
  const ip = ON_RAILWAY && net.isIP(realIp) ? realIp : (req.socket?.remoteAddress ?? '');
  Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true });
  next();
});
app.use(helmet());
app.use(compression()); // gzip all responses — 60-80% smaller on 3G

// CORS: explicitly allowlisted origins only in production
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? 'foodsbyme.com')
  .split(',').map(s => s.trim()).filter(Boolean);
app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true); // mobile / curl
    if (ALLOWED_ORIGINS.some(o => origin === `https://${o}` || origin === `http://${o}`)) {
      return cb(null, true);
    }
    if (process.env.NODE_ENV !== 'production' && /localhost|127\.0\.0\.1/.test(origin)) {
      return cb(null, true);
    }
    cb(null, false);
  },
  credentials: true,
}));
// Upload route needs a higher JSON limit for base64 data URIs (up to ~20MB)
app.use('/api/upload', express.json({ limit: '25mb' }));
// Bachs signs its webhooks over the exact bytes sent, so keep them alongside
// the parsed body (re-serialising the JSON would break the signature).
app.use('/api/payments/webhook/bachs', express.json({ limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(express.json({ limit: '10mb' }));
app.use(morgan('combined'));

// Rate limiting
// Bucket authenticated traffic per user, not per IP. Nigerian mobile networks sit
// behind carrier-grade NAT, so per-IP limiting lumps unrelated creators together —
// the same failure as the proxy bug above, just one layer out. Anonymous callers
// still key on IP, with IPv6 collapsed to its /64 so an address cannot be rotated.
function rateLimitKey(req) {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    try {
      const { userId } = require('jsonwebtoken').verify(auth.slice(7), process.env.JWT_SECRET);
      if (userId) return `u:${userId}`;
    } catch { /* unverifiable token — fall through to the IP bucket */ }
  }
  const ip = req.ip ?? '';
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') + '::/64' : ip;
}

// 100 per 15 minutes was set when this served a handful of screens. One creator
// screen now fans out to six or more calls, so a couple of minutes of ordinary
// browsing exhausted the window and every feature began failing at once — with
// whatever misleading message the calling screen happened to show. Brute-forcing
// OTPs is not what this ceiling defends: auth.js caps that at 5 tries per code.
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  // req.ip is resolved above from X-Real-IP; an X-Forwarded-For header with
  // trust proxy off is expected here, not a misconfiguration.
  validate: { xForwardedForHeader: false },
  message: { error: 'Too many requests. Please try again shortly.' }
});
app.use('/api/', limiter);

// ── Routes ─────────────────────────────────────────────────
app.use('/api/auth', require('./routes/auth'));
app.use('/api/cooks', require('./routes/cooks'));
app.use('/api/menu', require('./routes/menu'));
app.use('/api/gallery', require('./routes/gallery'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/discover', require('./routes/discover'));
app.use('/api/reviews', require('./routes/reviews'));
app.use('/api/follows', require('./routes/follows'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/custom-requests', require('./routes/customRequests'));
app.use('/api/private-chef', require('./routes/privateChef'));
app.use('/api/bulk-requests', require('./routes/bulkRequests'));
app.use('/api/gifting', require('./routes/gifting'));
app.use('/api/meal-plans', require('./routes/mealPlans'));
app.use('/api/loyalty', require('./routes/loyalty'));
app.use('/api/earnings', require('./routes/earnings'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/diary', require('./routes/diary'));
app.use('/api/community', require('./routes/community'));
app.use('/api/health', require('./routes/health'));
app.use('/api/chop-talk', require('./routes/chopTalk'));
app.use('/api/tips', require('./routes/tips'));
app.use('/api/discounts', require('./routes/discounts'));
app.use('/api/cravings', require('./routes/cravings'));
app.use('/api/connections', require('./routes/connections'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/wallet', require('./routes/wallet'));
app.use('/api/notify-available', require('./routes/notifyAvailable'));
app.use('/api/referrals',       require('./routes/referrals'));
app.use('/api/social-verify', require('./routes/socialVerify'));
app.use('/api/stories',          require('./routes/stories').router);
app.use('/api/analytics',        require('./routes/analytics'));
app.use('/api/certifications',   require('./routes/certifications'));
app.use('/api/disputes',         require('./routes/disputes'));
app.use('/api/escrow',           require('./routes/escrow'));
app.use('/api/chef-availability',require('./routes/chefAvailability'));
app.use('/api/catering',         require('./routes/catering'));
app.use('/api/courses',          require('./routes/courses'));
app.use('/api/digital-products', require('./routes/digitalProducts'));
app.use('/api/invoices',         require('./routes/invoices'));
app.use('/api/quotations',       require('./routes/quotations'));
app.use('/api/weekly-menus',     require('./routes/weeklyMenus'));
app.use('/api/subscriptions',    require('./routes/subscriptions'));
app.use('/api/affiliate',        require('./routes/affiliate'));
app.use('/api/search',                require('./routes/search'));
app.use('/api/creator-branding',      require('./routes/creatorBranding'));
app.use('/api/customer-posts',        require('./routes/customerPosts'));
app.use('/api/chef-service-settings', require('./routes/chefServiceSettings'));
app.use('/api/video-views',           require('./routes/videoTracking'));
app.use('/api/reliability',           require('./routes/reliability'));
app.use('/api/bank-verify',           require('./routes/bankVerify'));
app.use('/api/sla',                   require('./routes/sla'));
app.use('/api/delivery',              require('./routes/delivery'));
app.use('/api/fleet',                 require('./routes/fleet'));
app.use('/api/feed',                  require('./routes/feed'));
app.use('/api/follow-suggestions',    require('./routes/followSuggestions'));
app.use('/api/signals',               require('./routes/signals'));
app.use('/api/users',                 require('./routes/users'));
app.use('/api/blocks',                require('./routes/blocks'));
app.use('/api/reports',               require('./routes/reports'));
app.use('/api/fx',                    require('./routes/fx'));

// ── Background workers ─────────────────────────────────────────────────────
require('./workers/delayNotifications')();

// ── POST /api/social/track — social conversion event (no auth required) ────
app.post('/api/social/track', async (req, res) => {
  const { sql } = require('./supabase/db');
  const { event_type, entity_type, entity_slug, source } = req.body;
  const VALID_EVENTS   = ['social_click','social_visit','social_follow','social_order','social_conversion'];
  const VALID_ENTITIES = ['creator','dish','course','service','menu'];
  const VALID_SOURCES  = ['whatsapp','x','instagram','facebook','other'];

  if (!VALID_EVENTS.includes(event_type)) {
    return res.status(400).json({ error: 'Invalid event_type' });
  }
  try {
    const ipRaw  = req.ip ?? req.socket?.remoteAddress ?? '';
    const crypto = require('crypto');
    const ipHash = crypto.createHash('sha256').update(ipRaw).digest('hex').slice(0, 16);
    const referrer = req.get('Referer') ?? null;

    await sql`
      INSERT INTO social_conversions (event_type, entity_type, entity_slug, source, ip_hash, referrer)
      VALUES (
        ${event_type},
        ${VALID_ENTITIES.includes(entity_type) ? entity_type : null},
        ${entity_slug ?? null},
        ${VALID_SOURCES.includes(source) ? source : 'other'},
        ${ipHash},
        ${referrer}
      )
    `;
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to track event' });
  }
});

// ── Deep link helpers ──────────────────────────────────────────────────────
const BASE_URL = () => process.env.APP_BASE_URL ?? 'https://foodsbyme-production.up.railway.app';
const APP_SCHEME = 'foodsbyme';

// Escape user-supplied strings before injecting into HTML to prevent XSS
function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A share card's price in the item's own currency, never an assumed ₦. */
function sharePrice(price, currency, isFree) {
  if (isFree || Number(price) === 0) return 'Free';
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency || 'NGN', maximumFractionDigits: 2 }).format(Number(price));
  } catch {
    return `${currency ?? ''} ${price}`.trim();
  }
}

function deepLinkPage({ title, description, imageUrl, appUrl, webUrl, badgeLabel, cta, secondaryCta, entityType, entitySlug }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escHtml(title)} — FOODSbyme</title>
  <meta property="og:title" content="${escHtml(title)}">
  <meta property="og:description" content="${escHtml(description)}">
  <meta property="og:image" content="${escHtml(imageUrl)}">
  <meta property="og:url" content="${escHtml(webUrl)}">
  <meta property="og:site_name" content="FOODSbyme">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escHtml(title)}">
  <meta name="twitter:description" content="${escHtml(description)}">
  <meta name="twitter:image" content="${escHtml(imageUrl)}">
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#FAF6F0;color:#1A1009;min-height:100vh;display:flex;flex-direction:column;align-items:center}
    .hero{width:100%;max-width:480px;aspect-ratio:4/3;overflow:hidden;background:#C97A35;display:flex;align-items:center;justify-content:center}
    .hero img{width:100%;height:100%;object-fit:cover}
    .hero-ph{font-size:4rem}
    .card{width:100%;max-width:480px;padding:24px 20px 40px;display:flex;flex-direction:column;gap:8px}
    .badge{display:inline-flex;align-items:center;gap:6px;background:#FDF2E8;border:1px solid #EDCFAA;color:#C97A35;font-size:12px;font-weight:600;padding:4px 12px;border-radius:40px;width:fit-content;margin-bottom:4px}
    h1{font-size:1.5rem;font-weight:700;line-height:1.3}
    .sub{font-size:.875rem;color:#7A6652;line-height:1.5;margin-top:8px}
    .btns{display:flex;flex-direction:column;gap:10px;margin-top:24px}
    .btn-primary{background:#1A1009;color:#FAF6F0;text-decoration:none;border-radius:14px;padding:16px 20px;text-align:center;font-weight:600;font-size:1rem;display:block}
    .btn-secondary{background:#FAF6F0;color:#1A1009;text-decoration:none;border-radius:14px;padding:16px 20px;text-align:center;font-weight:600;font-size:1rem;border:1.5px solid #EDCFAA;display:block}
    .footer{margin-top:32px;font-size:11px;color:#B09A86;text-align:center;padding-bottom:24px}
    .foods-badge{margin-top:16px;padding:10px 16px;background:#FDF2E8;border-radius:40px;font-size:11px;color:#7A6652;text-align:center}
  </style>
</head>
<body>
  <div class="hero">
    ${imageUrl && imageUrl !== BASE_URL() + '/og-default.png'
      ? `<img src="${escHtml(imageUrl)}" alt="${escHtml(title)}" loading="lazy">`
      : `<span class="hero-ph">${escHtml(badgeLabel)}</span>`}
  </div>
  <div class="card">
    <div class="badge">${escHtml(badgeLabel)}</div>
    <h1>${escHtml(title)}</h1>
    <p class="sub">${escHtml(description)}</p>
    <p class="sub foods-badge">Powered by <strong>FOODSbyme</strong> · Real food from real creators</p>
    <div class="btns">
      <a class="btn-primary" href="${escHtml(appUrl)}">${escHtml(cta)}</a>
      ${secondaryCta ? `<a class="btn-secondary" href="${escHtml(secondaryCta.url)}">${escHtml(secondaryCta.label)}</a>` : ''}
    </div>
  </div>
  <div class="footer">Shared via <strong>FOODSbyme</strong></div>
  <script>
    // Social conversion tracking
    (function() {
      const ref = document.referrer || '';
      const source = /whatsapp/.test(ref) ? 'whatsapp'
        : /t\.co|twitter|x\.com/.test(ref) ? 'x'
        : /instagram/.test(ref) ? 'instagram'
        : /facebook|fb\.com/.test(ref) ? 'facebook'
        : 'other';
      fetch('/api/social/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event_type: 'social_visit',
          entity_type: ${JSON.stringify(entityType ?? '')},
          entity_slug: ${JSON.stringify(entitySlug ?? '')},
          source,
        }),
      }).catch(() => {});

      // Track clicks on the primary CTA
      const primaryBtn = document.querySelector('.btn-primary');
      if (primaryBtn) {
        primaryBtn.addEventListener('click', () => {
          fetch('/api/social/track', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              event_type: 'social_click',
              entity_type: '${entityType ?? ''}',
              entity_slug: '${entitySlug ?? ''}',
              source,
            }),
          }).catch(() => {});
        });
      }
    })();

    const ua = navigator.userAgent.toLowerCase();
    if (/android|iphone|ipad/.test(ua)) {
      document.querySelectorAll('a[href^="${APP_SCHEME}://"]').forEach(a => {
        a.addEventListener('click', e => {
          e.preventDefault();
          window.location.href = a.href;
          setTimeout(() => {
            if (!document.hidden) {
              window.location.href = /iphone|ipad/.test(ua)
                ? 'https://apps.apple.com/app/foodsbyme'
                : 'https://play.google.com/store/apps/details?id=com.skodztest.foodsbyme';
            }
          }, 1500);
        });
      });
    }
  </script>
</body>
</html>`;
}

// ── GET /creator/:slug ─────────────────────────────────────────────────────
app.get('/creator/:slug', async (req, res) => {
  const { sql } = require('./supabase/db');
  const BASE = BASE_URL();
  try {
    const rows = await sql`
      SELECT cp.id, cp.display_name, cp.avatar_url, cp.bio,
             cp.cover_image, cp.average_rating, cp.platform_follower_count,
             cp.creator_types, cp.profile_slug
      FROM cook_profiles cp
      WHERE cp.profile_slug = ${req.params.slug} AND cp.is_active = true
    `;
    if (!rows.length) return res.status(404).send('<h2>Creator not found.</h2>');
    const c = rows[0];
    const typeLabel = (c.creator_types?.[0] ?? 'creator').replace(/_/g, ' ');
    res.send(deepLinkPage({
      title: c.display_name,
      description: c.bio ?? `${c.display_name} is a ${typeLabel} on FOODSbyme.`,
      imageUrl: c.cover_image ?? c.avatar_url ?? `${BASE}/og-default.png`,
      appUrl: `${APP_SCHEME}://cook/${c.id}`,
      webUrl: `${BASE}/creator/${c.profile_slug}`,
      badgeLabel: typeLabel.charAt(0).toUpperCase() + typeLabel.slice(1),
      cta: `View ${c.display_name} on FOODSbyme`,
      secondaryCta: null,
      entityType: 'creator',
      entitySlug: c.profile_slug,
    }));
  } catch (err) {
    res.status(500).send('<h2>Something went wrong.</h2>');
  }
});

// ── GET /dish/:slug ────────────────────────────────────────────────────────
app.get('/dish/:slug', async (req, res) => {
  const { sql } = require('./supabase/db');
  const BASE = BASE_URL();
  try {
    const rows = await sql`
      SELECT mi.id, mi.title, mi.description, mi.photos[1] AS image,
             mi.unit_price, mi.currency_code,
             cp.display_name AS cook_name, cp.id AS cook_id, cp.profile_slug AS cook_slug
      FROM menu_items mi
      JOIN cook_profiles cp ON cp.id = mi.cook_id
      WHERE mi.slug = ${req.params.slug} AND mi.is_active = true
    `;
    if (!rows.length) return res.status(404).send('<h2>Dish not found.</h2>');
    const d = rows[0];
    const price = d.unit_price
      ? `₦${new Intl.NumberFormat('en-NG',{maximumFractionDigits:0}).format(d.unit_price)}`
      : '';
    res.send(deepLinkPage({
      title: d.title,
      description: `${d.description ?? ''} ${price ? '· ' + price : ''} by ${d.cook_name}`.trim(),
      imageUrl: d.image ?? `${BASE}/og-default.png`,
      appUrl: `${APP_SCHEME}://item/${d.id}`,
      webUrl: `${BASE}/dish/${req.params.slug}`,
      badgeLabel: 'Dish',
      cta: 'Order on FOODSbyme',
      secondaryCta: d.cook_slug
        ? { url: `${APP_SCHEME}://cook/${d.cook_id}`, label: `View ${d.cook_name}'s kitchen` }
        : null,
      entityType: 'dish',
      entitySlug: req.params.slug,
    }));
  } catch (err) {
    res.status(500).send('<h2>Something went wrong.</h2>');
  }
});

// ── GET /course/:slug ──────────────────────────────────────────────────────
app.get('/course/:slug', async (req, res) => {
  const { sql } = require('./supabase/db');
  const BASE = BASE_URL();
  try {
    // The app shares the slug when a course has one and its id otherwise.
    const byId = UUID_RE.test(req.params.slug) ? req.params.slug : null;
    const rows = await sql`
      SELECT c.id, c.title, c.description, c.cover_image, c.price, c.is_free,
             c.lesson_count, c.currency_code,
             cp.display_name AS cook_name, cp.id AS cook_id
      FROM courses c
      JOIN cook_profiles cp ON cp.id = c.cook_id
      WHERE (c.slug = ${req.params.slug} OR c.id = ${byId}::uuid) AND c.is_published = true
    `;
    if (!rows.length) return res.status(404).send('<h2>Course not found.</h2>');
    const c = rows[0];
    res.send(deepLinkPage({
      title: c.title,
      description: [c.description, `${c.lesson_count ?? 0} lessons`, sharePrice(c.price, c.currency_code, c.is_free)].filter(Boolean).join(' · '),
      imageUrl: c.cover_image ?? `${BASE}/og-default.png`,
      appUrl: `${APP_SCHEME}://course/${c.id}`,
      webUrl: `${BASE}/course/${req.params.slug}`,
      badgeLabel: 'Course',
      cta: c.is_free ? 'Enrol for free' : 'Enrol on FOODSbyme',
      secondaryCta: null,
      entityType: 'course',
      entitySlug: req.params.slug,
    }));
  } catch (err) {
    res.status(500).send('<h2>Something went wrong.</h2>');
  }
});

// ── GET /product/:slug — a recipe book or other digital product ───────────
app.get('/product/:slug', async (req, res) => {
  const { sql } = require('./supabase/db');
  const BASE = BASE_URL();
  try {
    const byId = UUID_RE.test(req.params.slug) ? req.params.slug : null;
    const rows = await sql`
      SELECT dp.id, dp.title, dp.description, dp.cover_image, dp.price, dp.currency_code,
             cp.display_name AS cook_name
      FROM digital_products dp
      JOIN cook_profiles cp ON cp.id = dp.cook_id
      WHERE (dp.slug = ${req.params.slug} OR dp.id = ${byId}::uuid) AND dp.is_published = true
    `;
    if (!rows.length) return res.status(404).send('<h2>Product not found.</h2>');
    const p = rows[0];
    const free = Number(p.price) === 0;
    res.send(deepLinkPage({
      title: p.title,
      description: [p.description, `by ${p.cook_name}`, sharePrice(p.price, p.currency_code, free)].filter(Boolean).join(' · '),
      imageUrl: p.cover_image ?? `${BASE}/og-default.png`,
      appUrl: `${APP_SCHEME}://product/${p.id}`,
      webUrl: `${BASE}/product/${req.params.slug}`,
      badgeLabel: 'Recipe book',
      cta: free ? 'Get it free on FOODSbyme' : 'Get it on FOODSbyme',
      secondaryCta: null,
      entityType: 'product',
      entitySlug: req.params.slug,
    }));
  } catch (err) {
    res.status(500).send('<h2>Something went wrong.</h2>');
  }
});

// ── GET /service/:cookSlug ─────────────────────────────────────────────────
app.get('/service/:cookSlug', async (req, res) => {
  const { sql } = require('./supabase/db');
  const BASE = BASE_URL();
  try {
    const rows = await sql`
      SELECT cp.id, cp.display_name, cp.avatar_url, cp.bio,
             cp.accepts_private_chef, cp.accepts_catering,
             cp.max_guest_count, cp.service_regions, cp.profile_slug
      FROM cook_profiles cp
      WHERE cp.profile_slug = ${req.params.cookSlug} AND cp.is_active = true
    `;
    if (!rows.length) return res.status(404).send('<h2>Service not found.</h2>');
    const c = rows[0];
    const services = [
      c.accepts_private_chef && 'Private Chef',
      c.accepts_catering && 'Catering',
    ].filter(Boolean).join(' · ');
    res.send(deepLinkPage({
      title: `${c.display_name} — Services`,
      description: `Book ${c.display_name} for ${services}${c.service_regions?.length ? ' in ' + c.service_regions.slice(0,3).join(', ') : ''}`,
      imageUrl: c.avatar_url ?? `${BASE}/og-default.png`,
      appUrl: `${APP_SCHEME}://cook/${c.id}`,
      webUrl: `${BASE}/service/${req.params.cookSlug}`,
      badgeLabel: 'Service',
      cta: 'Book on FOODSbyme',
      secondaryCta: null,
    }));
  } catch (err) {
    res.status(500).send('<h2>Something went wrong.</h2>');
  }
});

// ── GET /menu/:slug ────────────────────────────────────────────────────────
app.get('/menu/:slug', async (req, res) => {
  const { sql } = require('./supabase/db');
  const BASE = BASE_URL();
  try {
    const rows = await sql`
      SELECT wm.id, wm.title, wm.description, wm.week_start, wm.items,
             cp.display_name AS cook_name, cp.id AS cook_id, cp.avatar_url
      FROM weekly_menus wm
      JOIN cook_profiles cp ON cp.id = wm.cook_id
      WHERE wm.slug = ${req.params.slug} AND wm.is_published = true
    `;
    if (!rows.length) return res.status(404).send('<h2>Menu not found.</h2>');
    const m = rows[0];
    const items = (m.items ?? []).slice(0, 3).map(i => i.name).join(', ');
    res.send(deepLinkPage({
      title: m.title ?? `Weekly Menu by ${m.cook_name}`,
      description: `${m.description ?? ''} This week: ${items}`.trim(),
      imageUrl: m.avatar_url ?? `${BASE}/og-default.png`,
      appUrl: `${APP_SCHEME}://cook/${m.cook_id}`,
      webUrl: `${BASE}/menu/${req.params.slug}`,
      badgeLabel: 'Weekly Menu',
      cta: 'View Menu on FOODSbyme',
      secondaryCta: null,
    }));
  } catch (err) {
    res.status(500).send('<h2>Something went wrong.</h2>');
  }
});

// ── Craving share card  GET /c/:id ────────────────────────────────────────
// Serves a web page with OG tags so WhatsApp/social previews look great.
// Two CTAs deep-link back into the app.
app.get('/c/:id', async (req, res) => {
  const { sql } = require('./supabase/db');
  const BASE = process.env.APP_BASE_URL ?? 'https://foodsbyme-production.up.railway.app';
  const APP_SCHEME = 'foodsbyme';

  try {
    const rows = await sql`
      SELECT c.id, c.dish_title, c.dish_price, c.dish_photo, c.currency_code,
             c.is_fulfilled, c.cook_id, c.user_id,
             u.full_name AS user_name,
             cp.display_name AS cook_name
      FROM cravings c
      JOIN users u ON u.id = c.user_id
      LEFT JOIN cook_profiles cp ON cp.id = c.cook_id
      WHERE c.id = ${req.params.id} AND c.is_public = true
    `;

    if (!rows.length) {
      return res.status(404).send('<h2>Craving not found or no longer active.</h2>');
    }

    const c = rows[0];
    const firstName = (c.user_name ?? 'Someone').split(' ')[0];
    const price = c.dish_price
      ? new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 }).format(c.dish_price)
      : null;
    const priceStr = price ? ` · ${c.currency_code === 'NGN' ? '₦' : c.currency_code + ' '}${price}` : '';

    const title = `${firstName} is craving ${c.dish_title}!`;
    const description = `Gift ${firstName} this dish${priceStr}, or order it for yourself on FOODSbyme.`;
    const imageUrl = c.dish_photo ?? `${BASE}/og-default.png`;

    // Deep links
    const giftLink  = `${APP_SCHEME}://profile/${c.user_id}`;
    const orderLink = c.cook_id ? `${APP_SCHEME}://cook/${c.cook_id}` : `${APP_SCHEME}://`;

    // Fulfilled state
    if (c.is_fulfilled) {
      return res.send(`<!DOCTYPE html><html><head><meta charset="utf-8">
        <title>${firstName}'s craving has been fulfilled!</title>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <style>body{font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#FAF6F0;color:#1A1009;padding:24px;text-align:center}
        h1{font-size:1.5rem;margin-bottom:.5rem}p{color:#7A6652}a{display:inline-block;margin-top:24px;background:#C97A35;color:#fff;padding:14px 28px;border-radius:40px;text-decoration:none;font-weight:600}
        </style></head><body>
        <h1>${firstName}'s craving has already been fulfilled!</h1>
        <p>${c.dish_title} was gifted to them.</p>
        <a href="${orderLink}">Order it for yourself on FOODSbyme</a>
        </body></html>`);
    }

    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escHtml(title)}</title>

  <!-- Open Graph / WhatsApp / iMessage -->
  <meta property="og:type"        content="website">
  <meta property="og:title"       content="${escHtml(title)}">
  <meta property="og:description" content="${escHtml(description)}">
  <meta property="og:image"       content="${escHtml(imageUrl)}">
  <meta property="og:url"         content="${escHtml(`${BASE}/c/${c.id}`)}">
  <meta property="og:site_name"   content="FOODSbyme">

  <!-- Twitter card -->
  <meta name="twitter:card"        content="summary_large_image">
  <meta name="twitter:title"       content="${escHtml(title)}">
  <meta name="twitter:description" content="${escHtml(description)}">
  <meta name="twitter:image"       content="${escHtml(imageUrl)}">

  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      background: #FAF6F0;
      color: #1A1009;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    .hero {
      width: 100%;
      max-width: 480px;
      aspect-ratio: 4/3;
      object-fit: cover;
      background: #C97A35;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .hero img { width: 100%; height: 100%; object-fit: cover; }
    .hero-placeholder { font-size: 4rem; }
    .card {
      width: 100%;
      max-width: 480px;
      padding: 24px 20px 40px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: #FDF2E8;
      border: 1px solid #EDCFAA;
      color: #C97A35;
      font-size: 12px;
      font-weight: 600;
      padding: 4px 12px;
      border-radius: 40px;
      width: fit-content;
      margin-bottom: 4px;
    }
    h1 { font-size: 1.5rem; font-weight: 700; line-height: 1.3; }
    .price { font-size: 1.3rem; color: #C97A35; font-weight: 700; margin-top: 4px; }
    .sub { font-size: 0.875rem; color: #7A6652; line-height: 1.5; margin-top: 8px; }
    .btns { display: flex; flex-direction: column; gap: 10px; margin-top: 24px; }
    .btn-gift {
      background: #1A1009;
      color: #FAF6F0;
      text-decoration: none;
      border-radius: 14px;
      padding: 16px 20px;
      text-align: center;
      font-weight: 600;
      font-size: 1rem;
    }
    .btn-self {
      background: #FAF6F0;
      color: #1A1009;
      text-decoration: none;
      border-radius: 14px;
      padding: 16px 20px;
      text-align: center;
      font-weight: 600;
      font-size: 1rem;
      border: 1.5px solid #EDCFAA;
    }
    .footer {
      margin-top: 32px;
      font-size: 11px;
      color: #B09A86;
      text-align: center;
      padding-bottom: 24px;
    }
  </style>
</head>
<body>
  <div class="hero">
    ${c.dish_photo
      ? `<img src="${escHtml(c.dish_photo)}" alt="${escHtml(c.dish_title)}" loading="lazy">`
      : `<span class="hero-placeholder">${escHtml(c.dish_title)}</span>`}
  </div>

  <div class="card">
    <div class="badge">Craving</div>
    <h1>${escHtml(c.dish_title)}</h1>
    ${price ? `<div class="price">${c.currency_code === 'NGN' ? '₦' : escHtml(c.currency_code) + ' '}${escHtml(price)}</div>` : ''}
    <p class="sub">${escHtml(firstName)} wants this${c.cook_name ? ' from ' + escHtml(c.cook_name) : ''}. You can gift it to them, or order it for yourself — both on FOODSbyme.</p>

    <div class="btns">
      <a class="btn-gift" href="${escHtml(giftLink)}">Gift this to ${escHtml(firstName)}</a>
      <a class="btn-self" href="${escHtml(orderLink)}">Order it for myself</a>
    </div>
  </div>

  <div class="footer">
    Shared via <strong>FOODSbyme</strong> · Home-cooked meals from real cooks near you
  </div>

  <script>
    // Try to open the app immediately if on mobile
    // Falls back gracefully if app not installed
    const ua = navigator.userAgent.toLowerCase();
    const isMobile = /android|iphone|ipad/.test(ua);
    if (isMobile) {
      document.querySelectorAll('a[href^="${APP_SCHEME}://"]').forEach(a => {
        a.addEventListener('click', e => {
          e.preventDefault();
          window.location.href = a.href;
          // Fallback: if still here after 1.5s, show app store prompt
          setTimeout(() => {
            const dl = /iphone|ipad/.test(ua)
              ? 'https://apps.apple.com/app/foodsbyme'
              : 'https://play.google.com/store/apps/details?id=com.skodztest.foodsbyme';
            if (!document.hidden) window.location.href = dl;
          }, 1500);
        });
      });
    }
  </script>
</body>
</html>`);

  } catch (err) {
    console.error('Share card error:', err);
    res.status(500).send('<h2>Something went wrong.</h2>');
  }
});

// ── Health check ───────────────────────────────────────────
app.get('/health', async (_req, res) => {
  let dbOk = false;
  try {
    const { sql } = require('./supabase/db');
    await sql`SELECT 1`;
    dbOk = true;
  } catch { /* db unreachable */ }

  const cloudinaryOk = !!(
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  );

  const ok = dbOk && cloudinaryOk;
  res.status(ok ? 200 : 503).json({
    status: ok ? 'ok' : 'degraded',
    platform: 'FOODSbyme',
    timestamp: new Date().toISOString(),
    checks: {
      db: dbOk ? 'ok' : 'error',
      cloudinary: cloudinaryOk ? 'ok' : 'missing_env',
    },
  });
});

// ── TikTok domain verification ─────────────────────────────
app.get('/tiktoknkkwTkU1Lw00TRb81cFtjn0oTbLJHTmS.txt', (_req, res) => {
  res.type('text/plain').send('tiktok-developers-site-verification=nkkwTkU1Lw00TRb81cFtjn0oTbLJHTmS');
});

// ── Legal pages (required for TikTok / social platform app review) ─────────
app.get('/terms', (req, res) => {
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Terms of Service – FOODSbyme</title><style>body{font-family:system-ui,sans-serif;max-width:800px;margin:40px auto;padding:0 20px;line-height:1.7;color:#222}h1{color:#e85d04}h2{margin-top:2em}</style></head><body>
<h1>FOODSbyme Terms of Service</h1>
<p><strong>Effective date:</strong> June 1, 2026</p>
<p>Welcome to FOODSbyme. By creating an account or using our platform you agree to these terms.</p>
<h2>1. The Platform</h2>
<p>FOODSbyme is a marketplace connecting home cooks and food creators with customers. Creators can list meals, offer catering, run cooking courses, and sell digital products. Customers can discover, order, and review food from local creators.</p>
<h2>2. Accounts</h2>
<p>You must be 18 or older to create an account. You are responsible for keeping your login credentials secure. One person, one account — shared or bot accounts are prohibited.</p>
<h2>3. Creator Obligations</h2>
<p>Creators are responsible for accurate menu descriptions, allergen information, food safety, and timely fulfilment of orders. FOODSbyme reserves the right to suspend accounts that receive repeated complaints or violate food-safety regulations.</p>
<h2>4. Payments & Fees</h2>
<p>FOODSbyme charges a platform commission on each completed transaction. Commission rates are displayed in your earnings dashboard. Payouts are processed weekly to verified creator accounts.</p>
<h2>5. Social Verification</h2>
<p>Creators may optionally connect social accounts (TikTok, YouTube, Instagram) to display verified follower counts on their profile. This connection uses official OAuth flows; FOODSbyme does not store your social media passwords.</p>
<h2>6. Prohibited Conduct</h2>
<p>You may not use FOODSbyme to distribute illegal content, engage in fraud, harass other users, or violate any applicable law. Violations result in immediate account suspension.</p>
<h2>7. Intellectual Property</h2>
<p>Content you upload (photos, videos, recipes) remains yours. By uploading, you grant FOODSbyme a licence to display that content on the platform and in marketing materials.</p>
<h2>8. Limitation of Liability</h2>
<p>FOODSbyme is a marketplace and is not liable for the quality or safety of food prepared by independent creators. Disputes between creators and customers are handled through our in-app dispute resolution process.</p>
<h2>9. Changes to These Terms</h2>
<p>We may update these terms. Continued use of the platform after changes constitutes acceptance.</p>
<h2>10. Contact</h2>
<p>Questions? Email us at <a href="mailto:support@foodsbyme.com">support@foodsbyme.com</a>.</p>
</body></html>`);
});

app.get('/privacy', (req, res) => {
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy Policy – FOODSbyme</title><style>body{font-family:system-ui,sans-serif;max-width:800px;margin:40px auto;padding:0 20px;line-height:1.7;color:#222}h1{color:#e85d04}h2{margin-top:2em}</style></head><body>
<h1>FOODSbyme Privacy Policy</h1>
<p><strong>Effective date:</strong> June 1, 2026</p>
<p>Your privacy matters to us. This policy explains what data we collect, why we collect it, and how you can control it.</p>
<h2>1. Data We Collect</h2>
<ul>
  <li><strong>Account data:</strong> name, email address, profile photo.</li>
  <li><strong>Creator data:</strong> menu items, pricing, location (general area), bank/payout details.</li>
  <li><strong>Order data:</strong> items ordered, delivery address, payment confirmation.</li>
  <li><strong>Social data:</strong> if you connect a social account, we store your public username and follower count only — no passwords, private messages, or post content.</li>
  <li><strong>Usage data:</strong> screen views, feature interactions, crash logs — used only to improve the app.</li>
</ul>
<h2>2. How We Use Your Data</h2>
<p>We use your data to operate the platform, process payments, display your creator profile, send order notifications, and improve our service. We do not sell your personal data to third parties.</p>
<h2>3. Social Account Connections</h2>
<p>When you connect TikTok, YouTube, or Instagram, we use each platform's official OAuth flow. We request only the minimum scopes needed to display your public creator stats. You can disconnect any social account at any time from your profile settings.</p>
<h2>4. Data Sharing</h2>
<p>We share data only with: payment processors (to complete transactions), cloud infrastructure providers (to host the app), and regulators (when legally required).</p>
<h2>5. Data Retention</h2>
<p>We retain your data for as long as your account is active. After account deletion, data is removed within 30 days except where retention is required by law.</p>
<h2>6. Your Rights</h2>
<p>You may request a copy of your data, correction of inaccurate data, or deletion of your account at any time by emailing <a href="mailto:privacy@foodsbyme.com">privacy@foodsbyme.com</a>.</p>
<h2>7. Cookies</h2>
<p>The FOODSbyme mobile app does not use browser cookies. Our web-facing pages use only essential session cookies.</p>
<h2>8. Children</h2>
<p>FOODSbyme is not intended for users under 18. We do not knowingly collect data from minors.</p>
<h2>9. Changes</h2>
<p>We may update this policy. We will notify you via the app if changes are material.</p>
<h2>10. Contact</h2>
<p>Privacy questions: <a href="mailto:privacy@foodsbyme.com">privacy@foodsbyme.com</a>.</p>
</body></html>`);
});

// ── Facebook data deletion callback ────────────────────────────────────────
// Facebook POSTs here when a user removes the app from their Facebook settings.
// Must verify the signed_request with HMAC-SHA256 then return a status URL + confirmation code.
app.get('/data-deletion', (_req, res) => {
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Data Deletion – FOODSbyme</title><style>body{font-family:system-ui,sans-serif;max-width:600px;margin:60px auto;padding:0 20px;line-height:1.7;color:#222}h1{color:#e85d04}</style></head><body>
<h1>Request Data Deletion</h1>
<p>To delete all personal data FOODSbyme holds about you, email <a href="mailto:privacy@foodsbyme.com">privacy@foodsbyme.com</a> with the subject line <strong>"Data Deletion Request"</strong>. Include the email address linked to your account. We will permanently delete your data within 30 days and send you a confirmation.</p>
<p>If you connected a Facebook account, you can also trigger deletion directly from <a href="https://www.facebook.com/settings?tab=applications">Facebook Settings → Apps and Websites</a> — remove FOODSbyme and we will automatically receive and process the deletion request.</p>
</body></html>`);
});

app.post('/data-deletion', express.urlencoded({ extended: true }), async (req, res) => {
  const crypto = require('crypto');
  const { deleteInstagramConnection } = require('./routes/socialVerify');
  const appSecret = process.env.FACEBOOK_APP_SECRET;
  const signedRequest = req.body?.signed_request;

  if (!appSecret || !signedRequest) {
    return res.status(400).json({ error: 'Invalid request' });
  }

  const [encodedSig, payload] = signedRequest.split('.');
  try {
    const expectedSig = crypto
      .createHmac('sha256', appSecret)
      .update(payload)
      .digest('base64url');

    if (encodedSig !== expectedSig) {
      return res.status(400).json({ error: 'Bad signature' });
    }

    const data = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    const confirmationCode = `del_${data.user_id ?? 'unknown'}_${Date.now()}`;

    // Actually delete. A signature-verified request that only logged and returned
    // a code made this endpoint a false attestation: it told Meta the request was
    // honoured while the data stayed put.
    let outcome;
    try {
      outcome = await deleteInstagramConnection(data.user_id);
    } catch (err) {
      // Still return the documented response shape — Meta retries on a non-200,
      // and a failure to locate the row is not a protocol error.
      console.error('[Facebook] data deletion DB failure:', err);
      outcome = { deleted: false, reason: 'error' };
    }
    console.log(
      `[Facebook] data deletion request — user: ${data.user_id}, ` +
      `code: ${confirmationCode}, outcome: ${JSON.stringify(outcome)}`
    );

    const BASE = process.env.APP_BASE_URL ?? 'https://foodsbyme-api-production.up.railway.app';
    return res.json({
      url: `${BASE}/data-deletion/status?code=${confirmationCode}`,
      confirmation_code: confirmationCode,
    });
  } catch (err) {
    console.error('Facebook data deletion parse error:', err);
    return res.status(400).json({ error: 'Invalid signed_request' });
  }
});

app.get('/data-deletion/status', (req, res) => {
  const { code } = req.query;
  res.send(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Data Deletion Status – FOODSbyme</title><style>body{font-family:system-ui,sans-serif;max-width:600px;margin:60px auto;padding:0 20px;line-height:1.7;color:#222}h1{color:#e85d04}</style></head><body>
<h1>Data Deletion Request</h1>
${code ? `<p>Your deletion request has been received and is being processed.</p><p><strong>Confirmation code:</strong> ${escHtml(String(code))}</p>` : '<p>No confirmation code provided.</p>'}
<p>All personal data associated with your FOODSbyme account will be permanently removed within 30 days. If you have questions, email <a href="mailto:privacy@foodsbyme.com">privacy@foodsbyme.com</a>.</p>
</body></html>`);
});

// ── Error handler ──────────────────────────────────────────
if (process.env.SENTRY_DSN) {
  app.use(Sentry.expressErrorHandler());
}
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// ── GET /invoice/:id?token=JWT — branded invoice HTML page ───────────────────
// Token is the caller's standard JWT. No browser-side auth headers needed so
// expo-web-browser (and any mobile/desktop browser) can render it directly.
app.get('/invoice/:id', async (req, res) => {
  const { sql }   = require('./supabase/db');
  const jwt       = require('jsonwebtoken');
  const { token } = req.query;

  // Validate JWT
  let caller;
  try {
    caller = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).send('<h2>Session expired — please open this invoice from the FOODSbyme app.</h2>');
  }

  try {
    const rows = await sql`
      SELECT
        i.*,
        u.full_name  AS customer_name,
        u.phone      AS customer_phone,
        u.email      AS customer_email,
        cp.display_name  AS cook_name,
        cp.avatar_url    AS cook_avatar,
        cp.brand_logo    AS cook_logo,
        cp.brand_colors  AS cook_colors,
        cp.phone         AS cook_phone,
        cp.website_url   AS cook_website
      FROM invoices i
      JOIN users u         ON u.id  = i.customer_id
      JOIN cook_profiles cp ON cp.id = i.cook_id
      WHERE i.id = ${req.params.id}
    `;
    if (!rows.length) return res.status(404).send('<h2>Invoice not found.</h2>');
    const inv = rows[0];

    // Auth: only parties may view
    const cookRow = caller.role === 'cook'
      ? await sql`SELECT id FROM cook_profiles WHERE user_id = ${caller.id} LIMIT 1`
      : [];
    const isParty = inv.customer_id === caller.id || inv.cook_id === cookRow[0]?.id;
    if (!isParty && caller.role !== 'admin') {
      return res.status(403).send('<h2>Access denied.</h2>');
    }

    const colors    = inv.cook_colors ?? { primary: '#B36A2E', secondary: '#1A1208', accent: '#FAF6F0' };
    const primary   = colors.primary   ?? '#B36A2E';
    const secondary = colors.secondary ?? '#1A1208';
    const accent    = colors.accent    ?? '#FAF6F0';
    const naira     = v => v != null ? `₦${new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 }).format(v)}` : '—';
    const lineItems = Array.isArray(inv.line_items) ? inv.line_items : [];
    const statusColor = { draft: '#9B8B7A', sent: '#2A5FBF', paid: '#2E8B3F', partial: '#B36A2E', overdue: '#C0392B' }[inv.status] ?? '#9B8B7A';
    const fmtDate   = d => d ? new Date(d).toLocaleDateString('en-NG', { year: 'numeric', month: 'long', day: 'numeric' }) : '—';

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Invoice ${inv.invoice_number} — ${inv.cook_name}</title>
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#F8F5F0;color:#1A1208;min-height:100vh}
    .page{max-width:680px;margin:0 auto;background:#fff;box-shadow:0 2px 24px rgba(0,0,0,.08)}
    .header{background:${secondary};color:#fff;padding:32px 40px 28px;display:flex;justify-content:space-between;align-items:flex-start;gap:16px}
    .brand{display:flex;align-items:center;gap:14px}
    .brand img{width:52px;height:52px;border-radius:12px;object-fit:cover;border:2px solid rgba(255,255,255,.2)}
    .brand-ph{width:52px;height:52px;border-radius:12px;background:${primary};display:flex;align-items:center;justify-content:center;font-weight:700;font-size:1.25rem;color:#fff;flex-shrink:0}
    .brand-name{font-size:1.1rem;font-weight:700;line-height:1.3}
    .brand-sub{font-size:.8rem;opacity:.7;margin-top:2px}
    .invoice-ref{text-align:right}
    .invoice-label{font-size:.75rem;text-transform:uppercase;letter-spacing:.08em;opacity:.6;margin-bottom:4px}
    .invoice-number{font-size:1.4rem;font-weight:700;letter-spacing:-.01em}
    .status-badge{display:inline-block;margin-top:8px;padding:4px 12px;border-radius:40px;font-size:.75rem;font-weight:700;background:${statusColor};color:#fff;text-transform:uppercase;letter-spacing:.06em}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:0;border-bottom:1px solid #F0EBE4}
    .meta-block{padding:24px 40px}
    .meta-block+.meta-block{border-left:1px solid #F0EBE4}
    .meta-title{font-size:.7rem;text-transform:uppercase;letter-spacing:.1em;color:#9B8B7A;margin-bottom:8px;font-weight:600}
    .meta-value{font-size:.9rem;color:#1A1208;line-height:1.5}
    .meta-value strong{display:block;font-size:.95rem}
    .dates{display:flex;gap:32px;padding:16px 40px;background:${accent};border-bottom:1px solid #F0EBE4}
    .date-item{display:flex;flex-direction:column;gap:2px}
    .date-label{font-size:.7rem;text-transform:uppercase;letter-spacing:.08em;color:#9B8B7A;font-weight:600}
    .date-value{font-size:.85rem;color:#1A1208;font-weight:500}
    .items{padding:0 40px 24px}
    .items-header{display:grid;grid-template-columns:1fr 80px 100px 100px;gap:8px;padding:14px 0;border-bottom:2px solid #F0EBE4;margin-top:24px}
    .items-header span{font-size:.7rem;text-transform:uppercase;letter-spacing:.08em;color:#9B8B7A;font-weight:600}
    .items-header span:not(:first-child){text-align:right}
    .item-row{display:grid;grid-template-columns:1fr 80px 100px 100px;gap:8px;padding:12px 0;border-bottom:1px solid #F8F5F0;align-items:start}
    .item-name{font-size:.9rem;color:#1A1208;font-weight:500}
    .item-desc{font-size:.8rem;color:#9B8B7A;margin-top:2px}
    .item-num{font-size:.9rem;color:#4A3F30;text-align:right}
    .totals{margin:0 40px 32px;border-top:2px solid ${primary};padding-top:16px}
    .total-row{display:flex;justify-content:space-between;padding:6px 0;font-size:.9rem;color:#4A3F30}
    .total-row.grand{font-size:1.1rem;font-weight:700;color:${secondary};border-top:1px solid #F0EBE4;margin-top:8px;padding-top:12px}
    .notes{margin:0 40px 32px;padding:16px;background:${accent};border-radius:10px;border-left:3px solid ${primary}}
    .notes-title{font-size:.75rem;text-transform:uppercase;letter-spacing:.08em;color:#9B8B7A;font-weight:600;margin-bottom:6px}
    .notes-body{font-size:.85rem;color:#4A3F30;line-height:1.6}
    .footer{background:${secondary};color:rgba(255,255,255,.7);text-align:center;padding:18px 40px;font-size:.75rem;line-height:1.6}
    .footer strong{color:#fff}
    .print-btn{position:fixed;bottom:24px;right:24px;background:${primary};color:#fff;border:none;border-radius:12px;padding:12px 20px;font-size:.9rem;font-weight:600;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.2);display:flex;align-items:center;gap:8px}
    @media print{.print-btn{display:none}body{background:#fff}.page{box-shadow:none}}
    @media(max-width:520px){
      .header,.meta-block,.items,.totals,.notes,.dates{padding-left:20px;padding-right:20px}
      .meta{grid-template-columns:1fr}.meta-block+.meta-block{border-left:none;border-top:1px solid #F0EBE4}
      .items-header,.item-row{grid-template-columns:1fr 60px 80px 80px}
    }
  </style>
</head>
<body>
<div class="page">
  <!-- Header -->
  <div class="header">
    <div class="brand">
      ${inv.cook_logo
        ? `<img src="${escHtml(inv.cook_logo)}" alt="${escHtml(inv.cook_name)}">`
        : `<div class="brand-ph">${escHtml((inv.cook_name ?? 'C')[0].toUpperCase())}</div>`}
      <div>
        <div class="brand-name">${escHtml(inv.cook_name)}</div>
        ${inv.cook_phone ? `<div class="brand-sub">${escHtml(inv.cook_phone)}</div>` : ''}
        ${inv.cook_website ? `<div class="brand-sub">${escHtml(inv.cook_website)}</div>` : ''}
      </div>
    </div>
    <div class="invoice-ref">
      <div class="invoice-label">Invoice</div>
      <div class="invoice-number">${escHtml(inv.invoice_number)}</div>
      <div class="status-badge">${escHtml(inv.status ?? 'draft')}</div>
    </div>
  </div>

  <!-- Parties -->
  <div class="meta">
    <div class="meta-block">
      <div class="meta-title">Billed to</div>
      <div class="meta-value">
        <strong>${escHtml(inv.customer_name ?? '—')}</strong>
        ${inv.customer_phone ? escHtml(inv.customer_phone) + '<br>' : ''}
        ${inv.customer_email ? escHtml(inv.customer_email) : ''}
      </div>
    </div>
    <div class="meta-block">
      <div class="meta-title">From</div>
      <div class="meta-value">
        <strong>${escHtml(inv.cook_name)}</strong>
        ${inv.cook_phone ? escHtml(inv.cook_phone) : ''}
      </div>
    </div>
  </div>

  <!-- Dates -->
  <div class="dates">
    <div class="date-item">
      <span class="date-label">Issue date</span>
      <span class="date-value">${fmtDate(inv.created_at)}</span>
    </div>
    ${inv.due_date ? `
    <div class="date-item">
      <span class="date-label">Due date</span>
      <span class="date-value">${fmtDate(inv.due_date)}</span>
    </div>` : ''}
    ${inv.paid_at ? `
    <div class="date-item">
      <span class="date-label">Paid on</span>
      <span class="date-value">${fmtDate(inv.paid_at)}</span>
    </div>` : ''}
  </div>

  <!-- Line items -->
  <div class="items">
    <div class="items-header">
      <span>Description</span><span>Qty</span><span>Unit Price</span><span>Amount</span>
    </div>
    ${lineItems.map(item => `
    <div class="item-row">
      <div>
        <div class="item-name">${escHtml(item.name ?? item.description ?? '—')}</div>
        ${item.note ? `<div class="item-desc">${escHtml(item.note)}</div>` : ''}
      </div>
      <div class="item-num">${escHtml(String(item.quantity ?? 1))}</div>
      <div class="item-num">${naira(item.unit_price ?? item.price)}</div>
      <div class="item-num">${naira((item.unit_price ?? item.price ?? 0) * (item.quantity ?? 1))}</div>
    </div>`).join('')}
  </div>

  <!-- Totals -->
  <div class="totals">
    <div class="total-row"><span>Subtotal</span><span>${naira(inv.subtotal)}</span></div>
    ${inv.discount_amount > 0 ? `<div class="total-row"><span>Discount</span><span>−${naira(inv.discount_amount)}</span></div>` : ''}
    ${inv.tax_amount > 0 ? `<div class="total-row"><span>Tax</span><span>${naira(inv.tax_amount)}</span></div>` : ''}
    <div class="total-row grand"><span>Total</span><span>${naira(inv.total)}</span></div>
    ${inv.paid_amount > 0 ? `<div class="total-row" style="color:#2E8B3F"><span>Paid</span><span>${naira(inv.paid_amount)}</span></div>` : ''}
    ${inv.total - (inv.paid_amount ?? 0) > 0 ? `<div class="total-row" style="font-weight:600"><span>Balance due</span><span>${naira(inv.total - (inv.paid_amount ?? 0))}</span></div>` : ''}
  </div>

  ${inv.notes ? `
  <div class="notes">
    <div class="notes-title">Notes</div>
    <div class="notes-body">${escHtml(inv.notes)}</div>
  </div>` : ''}

  <div class="footer">
    Invoice generated by <strong>FOODSbyme</strong> · Real food from real creators<br>
    ${inv.cook_website ? `<strong>${escHtml(inv.cook_website)}</strong>` : ''}
  </div>
</div>
<button class="print-btn" onclick="window.print()">
  <svg width="16" height="16" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6z"/></svg>
  Print / Save PDF
</button>
</body>
</html>`);
  } catch (err) {
    console.error('invoice html:', err);
    res.status(500).send('<h2>Failed to generate invoice.</h2>');
  }
});

// ── GET /certificate/:token — course completion certificate page ───────────────
app.get('/certificate/:token', async (req, res) => {
  const { sql } = require('./supabase/db');
  const jwt = require('jsonwebtoken');
  try {
    let courseId, userId;
    try {
      const payload = jwt.verify(req.params.token, process.env.JWT_SECRET);
      courseId = payload.course_id;
      userId   = payload.user_id;
    } catch {
      return res.status(400).send('<h2>Invalid or expired certificate link.</h2>');
    }

    const rows = await sql`
      SELECT
        ce.certificate_issued_at,
        c.title AS course_title,
        c.cover_image,
        u.full_name,
        cp.display_name AS cook_name,
        cp.brand_logo,
        cp.brand_colors
      FROM course_enrollments ce
      JOIN courses c ON c.id = ce.course_id
      JOIN users u ON u.id = ce.user_id
      JOIN cook_profiles cp ON cp.id = c.cook_id
      WHERE ce.course_id = ${courseId}
        AND ce.user_id = ${userId}
        AND ce.certificate_issued = true
    `;
    if (!rows.length) return res.status(404).send('<h2>Certificate not found.</h2>');
    const r = rows[0];
    const colors  = r.brand_colors ?? {};
    const primary = colors.primary ?? '#B36A2E';
    const secondary = colors.secondary ?? '#1A1208';
    const fmtDate = d => d ? new Date(d).toLocaleDateString('en-NG', { year: 'numeric', month: 'long', day: 'numeric' }) : '';

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Certificate — ${escHtml(r.course_title)}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:Georgia,serif;background:#F8F5F0;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px}
    .cert{background:#fff;max-width:720px;width:100%;border:6px double ${primary};padding:48px 56px;text-align:center;box-shadow:0 8px 40px rgba(0,0,0,.1)}
    .logo{width:64px;height:64px;border-radius:14px;object-fit:cover;margin:0 auto 16px}
    .logo-ph{width:64px;height:64px;border-radius:14px;background:${primary};color:#fff;font-size:1.5rem;font-weight:700;display:flex;align-items:center;justify-content:center;margin:0 auto 16px}
    .by{font-size:.8rem;text-transform:uppercase;letter-spacing:.12em;color:#9B8B7A;margin-bottom:4px}
    .issuer{font-size:1.1rem;font-weight:700;color:${secondary};margin-bottom:32px}
    .title{font-size:.75rem;text-transform:uppercase;letter-spacing:.14em;color:#9B8B7A;margin-bottom:8px}
    .certifies{font-size:1rem;color:#4A3F30;margin-bottom:4px}
    .recipient{font-size:2rem;font-weight:700;color:${secondary};margin-bottom:8px;font-style:italic}
    .completed{font-size:.9rem;color:#4A3F30;margin-bottom:4px}
    .course{font-size:1.3rem;font-weight:700;color:${primary};margin-bottom:32px}
    .divider{height:2px;background:linear-gradient(90deg,transparent,${primary},transparent);margin:24px 0}
    .date{font-size:.85rem;color:#9B8B7A;margin-top:24px}
    .badge{display:inline-block;margin-top:24px;padding:8px 20px;border:2px solid ${primary};border-radius:40px;font-size:.75rem;color:${primary};font-weight:700;letter-spacing:.06em;text-transform:uppercase}
    .print-btn{display:block;margin:24px auto 0;padding:10px 24px;background:${primary};color:#fff;border:none;border-radius:8px;font-size:.9rem;font-weight:600;cursor:pointer}
    @media print{.print-btn{display:none}body{background:#fff}}
  </style>
</head>
<body>
<div class="cert">
  ${r.brand_logo ? `<img class="logo" src="${escHtml(r.brand_logo)}" alt="${escHtml(r.cook_name)}">` : `<div class="logo-ph">${escHtml((r.cook_name ?? 'F')[0])}</div>`}
  <div class="by">Presented by</div>
  <div class="issuer">${escHtml(r.cook_name)} · FOODSbyme</div>
  <div class="title">Certificate of Completion</div>
  <div class="certifies">This certifies that</div>
  <div class="recipient">${escHtml(r.full_name)}</div>
  <div class="completed">has successfully completed</div>
  <div class="course">${escHtml(r.course_title)}</div>
  <div class="divider"></div>
  <div class="date">Issued ${fmtDate(r.certificate_issued_at)}</div>
  <div class="badge">Verified by FOODSbyme</div>
</div>
<button class="print-btn" onclick="window.print()">Print / Save PDF</button>
</body>
</html>`);
  } catch (err) {
    res.status(500).send('<h2>Failed to load certificate.</h2>');
  }
});

// ── Startup validation — fail loudly on missing critical config ───────────────
const REQUIRED_ENV = [
  'JWT_SECRET',
  'DATABASE_URL',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
  'WORKER_SECRET',
  'FLUTTERWAVE_SECRET_KEY',
  'FLUTTERWAVE_WEBHOOK_HASH',
];
const missingEnv = REQUIRED_ENV.filter(k => !process.env[k]);
if (missingEnv.length) {
  console.error(`FATAL: Missing required environment variables: ${missingEnv.join(', ')}`);
  process.exit(1);
}

// JWT_SECRET must be at least 32 bytes (256 bits) to resist brute-force
if (Buffer.byteLength(process.env.JWT_SECRET, 'utf8') < 32) {
  console.error('FATAL: JWT_SECRET is too short — minimum 32 bytes required. Generate one with: openssl rand -hex 32');
  process.exit(1);
}

// WORKER_SECRET must be at least 16 bytes
if (Buffer.byteLength(process.env.WORKER_SECRET, 'utf8') < 16) {
  console.error('FATAL: WORKER_SECRET is too short — minimum 16 bytes required. Generate one with: openssl rand -hex 16');
  process.exit(1);
}

// ── Start server + scheduler ───────────────────────────────
const scheduler = require('./services/scheduler');

const server = app.listen(PORT, () => {
  console.log(`FOODSbyme API running on port ${PORT}`);
  scheduler.start();
});

// Graceful shutdown — Railway sends SIGTERM before replacing the process
process.on('SIGTERM', () => {
  console.log('[SIGTERM] Shutting down gracefully...');
  server.close(() => process.exit(0));
});

module.exports = app;
