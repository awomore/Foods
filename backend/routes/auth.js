const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { sql } = require('../supabase/db');
const { phoneKey } = require('../utils/phone');
const { deletionBlockers, requestDeletion, PENDING_DELETION_MESSAGE } = require('../services/accountDeletion');
const { createRemoteJWKSet, jwtVerify } = require('jose');
const appleSignIn = require('../services/appleSignIn');

// Apple public keys — cached in-process; jose refreshes on key rotation
const APPLE_JWKS = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

async function termiiSend(apiKey, phone, otp, channel) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://v3.api.termii.com/api/sms/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        to: phone,
        from: 'N-Alert',
        sms: `Your FOODSbyme Verification Pin is ${otp}. It expires in 10 minutes.`,
        type: 'plain',
        channel,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const data = await res.json();
    console.log(`[OTP] Termii ${channel} response:`, JSON.stringify(data));
    return { ok: res.ok && data.message === 'Successfully Sent', data };
  } catch (err) {
    clearTimeout(timeout);
    throw err;
  }
}

// WhatsApp OTP template languages that have been APPROVED in Meta, as a
// comma-separated list of Meta language codes (e.g. "en,es,pt_BR,fr,ar").
// A user's locale is only sent in its own language if the template is approved
// in it; otherwise we fall back to the first listed (default 'en'). WhatsApp
// REJECTS a send whose language isn't an approved translation, so this must
// only contain languages you've actually had approved. Add a newly-approved
// language here (env) — no code change needed.
const WHATSAPP_TEMPLATE_LANGS = (process.env.WHATSAPP_TEMPLATE_LANGS ?? 'en')
  .split(',').map((s) => s.trim()).filter(Boolean);

// Modern authentication-category templates carry a copy-code / one-tap button,
// and the send payload must echo the code into that button too (Meta requires
// it). Set WHATSAPP_TEMPLATE_HAS_BUTTON=false only for a zero-tap, button-less
// template.
const WHATSAPP_TEMPLATE_HAS_BUTTON = (process.env.WHATSAPP_TEMPLATE_HAS_BUTTON ?? 'true') !== 'false';

/**
 * Resolve an app locale (e.g. 'pt-BR', 'fr', 'en-US') to an APPROVED Meta
 * template language code, falling back to the first approved language ('en' by
 * default). Tries the full code, then the base language, then any approved
 * regional variant of that base — so 'pt' finds an approved 'pt_BR'.
 */
function resolveTemplateLang(locale) {
  const allowed = WHATSAPP_TEMPLATE_LANGS;
  const fallback = allowed[0] ?? 'en';
  if (!locale) return fallback;
  const norm = String(locale).trim().replace('-', '_');   // 'pt-BR' -> 'pt_BR'
  if (allowed.includes(norm)) return norm;
  const base = norm.split('_')[0];                         // 'pt_BR' -> 'pt'
  if (allowed.includes(base)) return base;
  const variant = allowed.find((a) => a.split('_')[0] === base);
  return variant ?? fallback;                              // 'pt' -> approved 'pt_BR'
}

async function whatsappSend(phone, otp, lang) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const templateName = process.env.WHATSAPP_TEMPLATE_NAME ?? 'otp_verification';
  const languageCode = lang ?? resolveTemplateLang();

  // Authentication templates put the code in the body AND (unless zero-tap) echo
  // it into the copy-code / one-tap button; the button is sub_type 'url', index
  // '0' at send time. Ref: developers.facebook.com WhatsApp authentication templates.
  const components = [
    { type: 'body', parameters: [{ type: 'text', text: otp }] },
  ];
  if (WHATSAPP_TEMPLATE_HAS_BUTTON) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: otp }],
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://graph.facebook.com/v18.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phone,
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          components,
        },
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const data = await res.json();
    const ok = res.ok && Array.isArray(data.messages) && data.messages.length > 0;
    return { ok, data };
  } catch (err) {
    clearTimeout(timeout);
    return { ok: false, reason: err.message };
  }
}

// Master kill-switch for the WhatsApp OTP channel. Defaults OFF: the WhatsApp
// path below is fully preserved but will NOT fire — even if the WHATSAPP_TOKEN/
// PHONE_NUMBER_ID creds happen to be set — unless WHATSAPP_OTP_ENABLED=true is
// set on Railway. Intentionally disabled while under Meta app review; flip this
// env var to 'true' (plus the creds/template) to bring WhatsApp OTP back.
const WHATSAPP_OTP_ENABLED = process.env.WHATSAPP_OTP_ENABLED === 'true';

async function sendOtp(phone, otp, locale) {
  // WhatsApp is gated behind WHATSAPP_OTP_ENABLED (off) AND the Meta creds
  // (WHATSAPP_TOKEN/WHATSAPP_PHONE_NUMBER_ID). Until both are in place, Termii
  // SMS below is the effective primary channel.
  if (WHATSAPP_OTP_ENABLED && process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) {
    try {
      const { ok } = await whatsappSend(phone, otp, resolveTemplateLang(locale));
      if (ok) return true;
      console.warn('[OTP] WhatsApp delivery failed — falling back to SMS');
    } catch (err) {
      console.warn('[OTP] WhatsApp error:', err.message, '— falling back to SMS');
    }
  }

  // Fallback: Termii SMS
  const apiKey = process.env.TERMII_API_KEY;
  if (!apiKey) {
    if (process.env.NODE_ENV !== 'production') {
      console.log(`[OTP-DEV] No channel configured — code for ${phone}: ${otp}`);
      return true;
    }
    console.warn('[OTP] No delivery channel configured (set WHATSAPP_TOKEN or TERMII_API_KEY)');
    return false;
  }

  try {
    const { ok: dndOk } = await termiiSend(apiKey, phone, otp, 'dnd');
    if (dndOk) { console.log('[OTP] SMS sent via dnd channel'); return true; }

    console.warn('[OTP] DND channel failed — retrying on generic channel');
    const { ok: genericOk } = await termiiSend(apiKey, phone, otp, 'generic');
    if (genericOk) { console.log('[OTP] SMS sent via generic channel'); return true; }

    console.warn('[OTP] All delivery channels failed');
    return false;
  } catch (err) {
    console.warn('[OTP] Termii network error:', err.message);
    return false;
  }
}


/**
 * POST /api/auth/send-otp
 * Body: { phone }  — E.164 without plus, e.g. "2348012345678"
 */
router.post('/send-otp', async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone is required' });

    // Preferred OTP language: explicit body.locale, else the client's
    // Accept-Language, else the default. Resolved against approved template
    // languages in whatsappSend (unknown locales fall back to 'en').
    const locale = req.body.locale ?? ((req.headers['accept-language'] ?? '').split(',')[0].trim() || null);

    // Accept E.164 with or without leading '+', 8–15 digits total
    if (!/^\+?[1-9]\d{7,14}$/.test(phone)) {
      return res.status(400).json({ error: 'Invalid phone number. Use international format, e.g. +2348012345678' });
    }

    // Rate limit: max 3 OTP sends per phone per rolling hour
    const rateRows = await sql`
      SELECT send_count, send_window_start FROM otp_codes WHERE phone = ${phone}
    `;
    if (rateRows.length) {
      const { send_count, send_window_start } = rateRows[0];
      if (send_window_start && send_count >= 3) {
        const windowStart = new Date(send_window_start);
        const resetAt = new Date(windowStart.getTime() + 60 * 60 * 1000);
        if (resetAt > new Date()) {
          const minutesLeft = Math.ceil((resetAt - Date.now()) / 60000);
          return res.status(429).json({
            error: `Too many OTP requests. Please wait ${minutesLeft} minute${minutesLeft !== 1 ? 's' : ''} before trying again.`,
          });
        }
      }
    }

    const otp = crypto.randomInt(100000, 999999).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await sql`
      INSERT INTO otp_codes (phone, code, expires_at, send_count, send_window_start)
      VALUES (${phone}, ${otp}, ${expiresAt.toISOString()}, 1, NOW())
      ON CONFLICT (phone) DO UPDATE SET
        code              = ${otp},
        expires_at        = ${expiresAt.toISOString()},
        attempts          = 0,
        send_count        = CASE
          WHEN otp_codes.send_window_start IS NOT NULL
            AND otp_codes.send_window_start > NOW() - INTERVAL '1 hour'
          THEN otp_codes.send_count + 1
          ELSE 1
        END,
        send_window_start = CASE
          WHEN otp_codes.send_window_start IS NOT NULL
            AND otp_codes.send_window_start > NOW() - INTERVAL '1 hour'
          THEN otp_codes.send_window_start
          ELSE NOW()
        END
    `;

    // The reviewer number signs in with a fixed code (see verify-otp), so it
    // never needs a text and must not fail when SMS is down.
    const isReviewPhone = Boolean(process.env.APP_REVIEW_PHONE) && Boolean(process.env.APP_REVIEW_OTP)
      && phone === process.env.APP_REVIEW_PHONE;
    if (isReviewPhone) return res.json({ message: 'OTP sent' });

    // Say so when no channel delivered it. Returning 200 regardless left users
    // waiting for a text that never came, and hid a Termii outage for weeks.
    const delivered = await sendOtp(phone, otp, locale);
    if (!delivered) {
      console.error(`[OTP] delivery failed for ${phone.slice(0, -4)}****`);
      return res.status(503).json({
        error: "We couldn't send your code right now. Please try again in a few minutes, or sign in with Google or Apple.",
        code: 'OTP_DELIVERY_FAILED',
      });
    }

    res.json({ message: 'OTP sent' });
  } catch (err) {
    console.error('Send OTP error:', err);
    res.status(500).json({ error: 'Failed to send OTP' });
  }
});

/**
 * POST /api/auth/verify-otp
 * Body: { phone, otp }
 * Returns: { token, user, is_new_user }
 */
router.post('/verify-otp', async (req, res) => {
  try {
    const { phone, otp, tos_accepted } = req.body;
    if (!phone || !otp) return res.status(400).json({ error: 'Phone and OTP are required' });
    if (!/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'OTP must be exactly 6 digits' });

    // Two numbers that skip the SMS round trip with a fixed code. This is an
    // authentication bypass, so it is dev-only — 2348000000001 exists in the
    // production users table, and ungated this let anyone who knew the number log
    // in as it. Same NODE_ENV guard the dev-OTP log above already uses. Read per
    // request rather than at module load so it is testable.
    const TEST_PHONES = ['2348000000001', '2348000000002'];
    const isTestBypass = process.env.NODE_ENV !== 'production'
      && TEST_PHONES.includes(phone) && otp === '000000';

    // App-store / Meta reviewers need a login that works without a real SIM, even
    // against production. Gated behind two env vars that are UNSET in normal
    // operation, so this is inert unless both APP_REVIEW_PHONE and APP_REVIEW_OTP
    // are configured (set on Railway only while a review is in flight, removed once
    // it clears). Scoped to that one number + code; everything else still goes
    // through the otp_codes table. Read per request so it is testable.
    const isReviewBypass = Boolean(process.env.APP_REVIEW_PHONE)
      && Boolean(process.env.APP_REVIEW_OTP)
      && phone === process.env.APP_REVIEW_PHONE
      && otp === process.env.APP_REVIEW_OTP;

    if (!isTestBypass && !isReviewBypass) {
      const records = await sql`
        SELECT * FROM otp_codes
        WHERE phone = ${phone} AND code = ${otp} AND expires_at > NOW() AND attempts < 5
      `;

      if (records.length === 0) {
        await sql`UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = ${phone}`;
        return res.status(400).json({ error: 'Invalid or expired code' });
      }

      await sql`DELETE FROM otp_codes WHERE phone = ${phone}`;
    }

    // Match on the national number, not the exact string: the same person may be
    // stored as "08020745675" and arrive as "2348020745675". An exact hit still
    // wins, so every login that works today resolves to the same row as before;
    // only without one do we fall back to the national key, and then to the
    // oldest match — the original account rather than a duplicate of it.
    // The 10 below is PHONE_KEY_LENGTH inlined: it has to match the expression in
    // idx_users_phone_national (066) literally, or the planner cannot use it.
    const key = phoneKey(phone);
    let users = await sql`
      SELECT * FROM users
      WHERE phone = ${phone}
         OR (${key} <> '' AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10) = ${key})
      ORDER BY (phone = ${phone}) DESC, created_at ASC
      LIMIT 1
    `;
    let user = users[0];
    let is_new_user = false;

    // A token for an account being deleted would be refused by every request
    // after this one; say why instead.
    if (user?.deletion_requested_at && !user.is_active) {
      return res.status(403).json({ error: PENDING_DELETION_MESSAGE, code: 'ACCOUNT_PENDING_DELETION' });
    }

    if (!user) {
      // Require T&C acceptance for new registrations
      if (!tos_accepted) {
        return res.status(400).json({
          error: 'You must accept the Terms of Service and Privacy Policy to create an account.',
          code: 'TOS_REQUIRED',
        });
      }
      const now = new Date().toISOString();
      const newUsers = await sql`
        INSERT INTO users (phone, tos_accepted_at, tos_version, privacy_accepted_at)
        VALUES (${phone}, ${now}, '1.0', ${now})
        RETURNING *
      `;
      user = newUsers[0];
      is_new_user = true;
    }

    const token = jwt.sign(
      { userId: user.id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '30d' }
    );

    let cook_id = null;
    let cook_currency = null; // what the cook's own prices and earnings are in
    if (user.role === 'cook') {
      const cooks = await sql`SELECT id, currency_code FROM cook_profiles WHERE user_id = ${user.id} LIMIT 1`;
      if (cooks.length) ({ id: cook_id, currency_code: cook_currency } = cooks[0]);
    }

    res.json({
      token,
      is_new_user,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar_url: user.avatar_url,
        cook_id,
        cook_currency,
      },
    });
  } catch (err) {
    console.error('Verify OTP error:', err);
    res.status(500).json({ error: 'Verification failed' });
  }
});

/**
 * GET /api/auth/me
 */
router.get('/me', require('../middleware/auth').authenticate, async (req, res) => {
  try {
    const users = await sql`SELECT * FROM users WHERE id = ${req.user.id}`;
    const user = users[0];
    if (!user) return res.status(404).json({ error: 'User not found' });

    let cook_id = null;
    let cook_currency = null; // what the cook's own prices and earnings are in
    if (user.role === 'cook') {
      const cooks = await sql`SELECT id, currency_code FROM cook_profiles WHERE user_id = ${user.id} LIMIT 1`;
      if (cooks.length) ({ id: cook_id, currency_code: cook_currency } = cooks[0]);
    }

    res.json({
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar_url: user.avatar_url,
        username: user.username ?? null,
        following_count: user.following_count ?? 0,
        follower_count: user.follower_count ?? 0,
        cook_id,
        cook_currency,
      },
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

/**
 * GET /api/auth/profile/:userId
 * Public profile — name, username, avatar, follower/following counts
 */
router.get('/profile/:userId', async (req, res) => {
  try {
    const users = await sql`
      SELECT id, full_name, username, avatar_url, following_count, follower_count
      FROM users WHERE id = ${req.params.userId}
    `;
    const user = users[0];
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

/**
 * PATCH /api/auth/me
 * Body: { full_name?, email?, username? }
 * NOTE: role is not user-settable; it is set by the cook onboarding flow.
 */
router.patch('/me', require('../middleware/auth').authenticate, async (req, res) => {
  try {
    const { full_name, email, avatar_url, username } = req.body;

    // Validate username format if provided
    if (username !== undefined && username !== null) {
      if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        return res.status(400).json({ error: 'Username must be 3–20 lowercase letters, numbers or underscores' });
      }
      // Check uniqueness
      const existing = await sql`SELECT id FROM users WHERE username = ${username} AND id != ${req.user.id}`;
      if (existing.length) return res.status(409).json({ error: 'That username is already taken' });
    }

    const users = await sql`
      UPDATE users
      SET
        full_name  = COALESCE(${full_name   ?? null}, full_name),
        email      = COALESCE(${email       ?? null}, email),
        avatar_url = COALESCE(${avatar_url  ?? null}, avatar_url),
        username   = COALESCE(${username    ?? null}, username)
      WHERE id = ${req.user.id}
      RETURNING *
    `;
    const user = users[0];

    res.json({
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar_url: user.avatar_url,
        username: user.username ?? null,
        following_count: user.following_count ?? 0,
        follower_count: user.follower_count ?? 0,
      },
    });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

/**
 * POST /api/auth/refresh
 */
router.post('/refresh', async (req, res) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'No token' });
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { ignoreExpiration: true });
    const maxAgeSeconds = 14 * 24 * 3600;
    if (decoded.iat && Math.floor(Date.now() / 1000) - decoded.iat > maxAgeSeconds) {
      return res.status(401).json({ error: 'Session expired. Please log in again.' });
    }
    const users = await sql`SELECT id, role, is_active FROM users WHERE id = ${decoded.userId}`;
    const user = users[0];
    if (!user || !user.is_active) return res.status(401).json({ error: 'Account inactive' });
    const newToken = jwt.sign({ userId: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '30d' });
    res.json({ token: newToken });
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
});

/**
 * POST /api/auth/push-token
 * Register or update a device's Expo push token.
 */
const { authenticate } = require('../middleware/auth');
router.post('/push-token', authenticate, async (req, res) => {
  try {
    const { token, platform } = req.body;
    if (!token) return res.status(400).json({ error: 'token required' });

    await sql`
      INSERT INTO push_tokens (user_id, token, platform, updated_at)
      VALUES (${req.user.id}, ${token}, ${platform ?? 'unknown'}, NOW())
      ON CONFLICT (user_id, token) DO UPDATE SET updated_at = NOW(), platform = EXCLUDED.platform
    `;
    res.json({ registered: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to register push token' });
  }
});

/**
 * POST /api/auth/delete-account
 * Body: { reason? }
 * Marks the user inactive and schedules deletion. Irreversible via app.
 */
router.post('/delete-account', require('../middleware/auth').authenticate, async (req, res) => {
  try {
    const { reason } = req.body;
    // Refuse while money is still moving for this person (open orders, a payout
    // being sent, unpaid earnings): deleting would strand it. Then lock the
    // account and hide a creator's storefront now; services/accountDeletion.js
    // removes the personal data 30 days later.
    const blockers = await deletionBlockers(sql, req.user.id);
    if (blockers.length) {
      return res.status(409).json({ error: blockers.join('\n\n'), code: 'DELETION_BLOCKED', blockers });
    }
    await requestDeletion(sql, req.user.id, reason);
    // Sign in with Apple: revoke the person's Apple tokens now (guideline 5.1.1(v)).
    await appleSignIn.revokeForUser(sql, req.user.id);
    res.json({ message: 'Account deletion scheduled. Your account will be permanently removed within 30 days.' });
  } catch (err) {
    console.error('Delete account error:', err);
    res.status(500).json({ error: 'Could not process account deletion. Please contact support.' });
  }
});


/**
 * POST /api/auth/social
 * Body: { provider: 'google'|'apple', access_token, email?, full_name? }
 * Verifies the token against the provider, then finds-or-creates a user.
 * Returns: { token, user }
 */
router.post('/social', async (req, res) => {
  try {
    const { provider, access_token, full_name, authorization_code } = req.body;

    if (!provider || !access_token) {
      return res.status(400).json({ error: 'provider and access_token are required' });
    }

    // The email only ever comes from the provider's verified answer. The body's
    // `email` used to fill in when the provider gave none, and an account found
    // by email gets this social identity linked to it: anyone could send someone
    // else's address with their own Apple or Google token and take the account.
    let verified_email = null;
    let verified_name  = full_name ?? null;
    let provider_id    = null;

    if (provider === 'google') {
      // Verify Google access token via tokeninfo endpoint
      const resp = await fetch(`https://www.googleapis.com/oauth2/v1/userinfo?access_token=${access_token}`);
      if (!resp.ok) return res.status(401).json({ error: 'Invalid Google token' });
      const data = await resp.json();
      if (!data.id) return res.status(401).json({ error: 'Could not verify Google identity' });
      provider_id    = data.id;
      verified_email = data.email && data.verified_email !== false ? data.email : null;
      verified_name  = data.name  ?? full_name ?? null;

    } else if (provider === 'apple') {
      // Verify the signed identity JWT with Apple's public JWKS
      try {
        const { payload } = await jwtVerify(access_token, APPLE_JWKS, {
          issuer: 'https://appleid.apple.com',
          audience: process.env.APPLE_BUNDLE_ID ?? 'com.foodsbyme.app',
        });
        provider_id    = payload.sub;             // stable Apple user ID
        const appleVerified = payload.email_verified === true || payload.email_verified === 'true';
        verified_email = payload.email && appleVerified ? payload.email : null;
      } catch (appleErr) {
        console.error('[Apple Auth] Identity token verification failed:', appleErr.message);
        return res.status(401).json({ error: 'Apple identity verification failed. Please try again.' });
      }
      verified_name = full_name ?? null;
      // Only block if it's a brand-new user AND Apple gave no email
      // (checked after the identity/email lookups below)

    } else {
      return res.status(400).json({ error: `Unsupported provider: ${provider}` });
    }

    // Find existing user by social identity or email
    let user = null;
    const byIdentity = await sql`
      SELECT u.* FROM users u
      JOIN social_identities si ON si.user_id = u.id
      WHERE si.provider = ${provider} AND si.provider_id = ${provider_id}
      LIMIT 1
    `.catch(err => { console.error('[Social Auth] Identity lookup error:', err); return []; });

    if (byIdentity.length) {
      user = byIdentity[0];
    } else if (verified_email) {
      // Not filtered on is_active: a suspended account or one being deleted must
      // be found here and refused below. Filtering it out made the INSERT
      // further down collide with its email (unique) and answer a 500.
      const byEmail = await sql`SELECT * FROM users WHERE email = ${verified_email} LIMIT 1`;
      if (byEmail.length) {
        user = byEmail[0];
        // Link this social identity to the existing account
        await sql`
          INSERT INTO social_identities (user_id, provider, provider_id)
          VALUES (${user.id}, ${provider}, ${provider_id})
          ON CONFLICT DO NOTHING
        `.catch(err => console.error('[Social Auth] Failed to link identity:', err));
      }
    }

    // Create new user if not found
    let is_new_user = false;
    if (!user) {
      if (provider === 'apple' && !verified_email) {
        return res.status(400).json({ error: 'Apple did not share your email. Please sign in with your phone number instead.' });
      }
      // Do NOT pre-assign role — mobile will route new users to role selection screen
      const now = new Date().toISOString();
      const newUser = await sql`
        INSERT INTO users (full_name, email, is_active, tos_accepted_at, tos_version, privacy_accepted_at)
        VALUES (${verified_name ?? 'FOODS User'}, ${verified_email}, true, ${now}, '1.0', ${now})
        RETURNING *
      `;
      user = newUser[0];
      is_new_user = true;
      await sql`
        INSERT INTO social_identities (user_id, provider, provider_id)
        VALUES (${user.id}, ${provider}, ${provider_id})
        ON CONFLICT DO NOTHING
      `.catch(err => console.error('[Social Auth] Failed to insert new identity:', err));
    }

    if (!user.is_active) {
      if (user.deletion_requested_at) {
        return res.status(403).json({ error: PENDING_DELETION_MESSAGE, code: 'ACCOUNT_PENDING_DELETION' });
      }
      return res.status(403).json({ error: 'Account is inactive. Contact support.' });
    }

    // Keep Apple's refresh token so deleting the account can revoke it.
    if (provider === 'apple') await appleSignIn.storeRefreshToken(sql, provider_id, authorization_code);

    const token = jwt.sign({ userId: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '30d' });

    // Return profile shape matching phone auth
    const profile = await sql`
      SELECT u.*,
        cp.id AS cook_id,
        cp.display_name, cp.bio, cp.avatar_url, cp.location, cp.average_rating,
        cp.total_orders, cp.currency_code, cp.creator_types
      FROM users u
      LEFT JOIN cook_profiles cp ON cp.user_id = u.id
      WHERE u.id = ${user.id}
    `;

    res.json({ token, is_new_user, user: profile[0] ?? user });
  } catch (err) {
    console.error('POST /auth/social error:', err);
    res.status(500).json({ error: 'Social sign-in failed. Try again.' });
  }
});

/**
 * POST /api/auth/set-role
 * Body: { role: 'customer' | 'cook' }
 * One-time initial role assignment — only works when the user has no role yet.
 */
router.post('/set-role', require('../middleware/auth').authenticate, async (req, res) => {
  try {
    const { role } = req.body;
    if (!role || !['customer', 'cook'].includes(role)) {
      return res.status(400).json({ error: 'role must be "customer" or "cook"' });
    }
    // Use WHERE role IS NULL so concurrent requests are safe at DB level
    const users = await sql`
      UPDATE users SET role = ${role} WHERE id = ${req.user.id} AND role IS NULL RETURNING *
    `;
    let user = users[0];

    // No row updated means the role was already set. That is NOT necessarily a
    // conflict: the mobile client replays a POST when the connection drops, so
    // the first call can set the role and its replay land here. Failing that
    // replay strands the user on the role screen with their role already
    // correctly saved, and every subsequent tap repeats the failure.
    //
    // Asking for the role the user already has is a satisfied intent, so treat
    // it as success. Only a genuine *change* is a conflict.
    if (!user) {
      const [existing] = await sql`SELECT * FROM users WHERE id = ${req.user.id}`;
      if (!existing) return res.status(404).json({ error: 'User not found' });
      if (existing.role !== role) {
        return res.status(409).json({ error: 'Role already set. Use profile settings to change it.' });
      }
      user = existing;
    }
    res.json({
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        avatar_url: user.avatar_url,
        username: user.username ?? null,
        following_count: user.following_count ?? 0,
        follower_count: user.follower_count ?? 0,
      },
    });
  } catch (err) {
    console.error('POST /auth/set-role error:', err);
    res.status(500).json({ error: 'Could not set role. Try again.' });
  }
});

module.exports = router;
