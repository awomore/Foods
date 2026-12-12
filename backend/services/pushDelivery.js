'use strict';
/**
 * Did the push arrive? If not, an email, for the messages that matter.
 *
 * Expo answers each push with a ticket, and "ok" there only means Expo took it.
 * Whether Apple or Google delivered it is in the receipt, readable about 15
 * minutes later and kept for 24 hours. Before this, nothing read receipts and
 * nobody without a working push token heard anything: a cook whose phone
 * dropped the "new order" push lost the order when it timed out unconfirmed.
 * (Ported from Skodz, jobs/notificationDeliveryWorker.js, cut to our size.)
 *
 * One push_deliveries row per device per push, kept only for EMAIL_FALLBACK_TYPES.
 * send_id groups one notification to one person. The send gets one email when:
 *   - the person has no device registered at all            (at once)
 *   - Expo refused the message for every device              (at once)
 *   - every receipt came back as a failure                   (checkReceipts, ~15 min)
 * Never more than one email per send (the primary key of push_email_fallbacks is
 * the claim), never more than EMAIL_FALLBACK_DAILY_CAP a day across everyone
 * (Resend's free plan allows 100), and nothing at all until RESEND_API_KEY is set.
 */
const crypto = require('crypto');
const { sql } = require('../supabase/db');
const email = require('./email'); // as a module, so a test can stub its senders
const { render, msg } = require('../notifications/i18n');

const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const RECEIPT_DELAY_MS = 15 * 60 * 1000;
const RECEIPT_WINDOW_MS = 23 * 60 * 60 * 1000;
const RECEIPT_BATCH = 1000; // Expo's limit per getReceipts call

/**
 * Orders, money, bookings, and decisions about someone's account. Not social
 * news (follows, diary posts, stories) or order progress the customer is
 * already watching ("preparing", "ready"): those stay push-only.
 */
const EMAIL_FALLBACK_TYPES = new Set([
  'new_order',                     // cook: a paid order waiting for confirmation
  'order_cancelled',
  'order_cancelled_by_customer',
  'order_refunded',
  'order_assigned',                // rider: a delivery given to them
  'dispute_resolved',
  'payout_completed',
  'payout_failed',
  'meal_plan_booked',
  'catering_bid',
  'catering_bid_accepted',
  'product_sale',
  'course_enrollment',
  'fleet_approved', 'fleet_rejected', 'fleet_suspended',
  'rider_approved', 'rider_rejected',
  'rider_kyc_verified', 'rider_kyc_rejected',
]);
const wantsEmail = type => EMAIL_FALLBACK_TYPES.has(type);

function dailyCap() {
  const n = Number(process.env.EMAIL_FALLBACK_DAILY_CAP);
  return Number.isInteger(n) && n >= 0 && process.env.EMAIL_FALLBACK_DAILY_CAP !== '' ? n : 80;
}

const escapeHtml = s => String(s ?? '').replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** The email: the push's own title and text, in the reader's language. */
function composeEmail({ lang, title, body }) {
  const open = render(msg('email.fallback.open'), lang);
  const why = render(msg('email.fallback.why'), lang);
  const subject = title || 'FOODS';
  const text = [title, body, open, '—', why].filter(Boolean).join('\n\n');
  const dir = lang === 'ar' ? 'rtl' : 'ltr';
  const html = `<!DOCTYPE html><html lang="${escapeHtml(lang)}" dir="${dir}"><body style="margin:0;background:#FFFFFF;">
<div style="max-width:520px;margin:0 auto;padding:32px 24px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#000000;">
<p style="margin:0 0 24px;font-size:14px;font-weight:700;letter-spacing:.08em;">FOODS</p>
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;">${escapeHtml(title)}</h1>
<p style="margin:0 0 24px;font-size:16px;line-height:1.5;">${escapeHtml(body)}</p>
<p style="margin:0 0 32px;font-size:16px;line-height:1.5;font-weight:600;">${escapeHtml(open)}</p>
<p style="margin:0;padding-top:16px;border-top:1px solid #E5E5E5;font-size:13px;line-height:1.5;color:#555555;">${escapeHtml(why)}</p>
</div></body></html>`;
  return { subject, text, html };
}

/**
 * Email one send, if every push of it failed. Returns true if an email went.
 * Safe to call more than once for the same send.
 */
async function emailFallback(sendId, client = sql) {
  if (!email.userEmailEnabled()) return false;
  const rows = await client`
    SELECT user_id, type, status, lang, title, body FROM push_deliveries WHERE send_id = ${sendId}
  `;
  if (!rows.length) return false;
  if (rows.some(r => r.status === 'accepted' || r.status === 'delivered')) return false;
  const first = rows[0];

  const [user] = await client`
    SELECT email, is_active, deletion_requested_at FROM users WHERE id = ${first.user_id}
  `;
  if (!user?.email || user.is_active === false || user.deletion_requested_at) return false;

  const [{ n }] = await client`
    SELECT COUNT(*)::int AS n FROM push_email_fallbacks WHERE sent_at > NOW() - INTERVAL '24 hours'
  `;
  if (n >= dailyCap()) {
    console.warn(`[push-email] daily cap ${dailyCap()} reached; not emailing a ${first.type}`);
    return false;
  }

  const claimed = await client`
    INSERT INTO push_email_fallbacks (send_id, user_id, type)
    VALUES (${sendId}, ${first.user_id}, ${first.type})
    ON CONFLICT (send_id) DO NOTHING
    RETURNING send_id
  `;
  if (!claimed.length) return false;

  const r = await email.sendUserEmail({ to: user.email, ...composeEmail(first) });
  await client`
    UPDATE push_email_fallbacks SET ok = ${r.ok}, error = ${r.error ?? null} WHERE send_id = ${sendId}
  `.catch(() => {});
  if (r.ok) console.log(`[push-email] emailed a ${first.type} that push could not deliver`);
  else console.error(`[push-email] could not email a ${first.type}:`, r.error);
  return r.ok;
}

/**
 * After a push of an email-worthy type: one row per device, and the email at
 * once when nothing was accepted.
 *   recipients: [{ userId, lang, title, body }]   title/body already rendered
 *   tokensByUser: Map userId -> [token]
 *   tickets: Map token -> { status: 'ok'|'error', id?, reason? }  (from sendPush)
 */
async function recordSends({ type, recipients, tokensByUser, tickets }) {
  for (const p of recipients) {
    try {
      const sendId = crypto.randomUUID();
      const tokens = tokensByUser.get(p.userId) ?? [];
      const rows = tokens.length
        ? tokens.map(token => {
          const t = tickets.get(token);
          const ok = t?.status === 'ok' && t.id;
          return {
            send_id: sendId, user_id: p.userId, type, token,
            ticket_id: ok ? t.id : null,
            status: ok ? 'accepted' : 'failed',
            reason: ok ? null : (t?.reason ?? 'send_error'),
            lang: p.lang, title: p.title, body: p.body,
          };
        })
        : [{
          send_id: sendId, user_id: p.userId, type, token: null, ticket_id: null,
          status: 'no_device', reason: null, lang: p.lang, title: p.title, body: p.body,
        }];
      await sql`INSERT INTO push_deliveries ${sql(rows)}`;
      if (!rows.some(r => r.status === 'accepted')) await emailFallback(sendId);
    } catch (e) {
      console.error('[push-email] could not record a send:', e.message);
    }
  }
}

/** Expo receipts for ticket ids: Map id -> { status, reason? }. */
async function fetchReceipts(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += RECEIPT_BATCH) {
    const res = await fetch(EXPO_RECEIPTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ids: ids.slice(i, i + RECEIPT_BATCH) }),
    });
    if (!res.ok) throw new Error(`getReceipts ${res.status}`);
    const json = await res.json();
    for (const [id, r] of Object.entries(json?.data ?? {})) {
      out.set(id, { status: r?.status, reason: r?.details?.error ?? r?.message ?? null });
    }
  }
  return out;
}

let running = false;

/** Every 5 minutes: read receipts that are due, and email sends that failed everywhere. */
async function checkReceipts(now = new Date()) {
  if (running) return { skipped: true };
  running = true;
  try {
    const rows = await sql`
      SELECT id, send_id, token, ticket_id FROM push_deliveries
      WHERE status = 'accepted' AND ticket_id IS NOT NULL
        AND created_at <= ${new Date(now.getTime() - RECEIPT_DELAY_MS)}
        AND created_at >= ${new Date(now.getTime() - RECEIPT_WINDOW_MS)}
      ORDER BY checked_at NULLS FIRST, created_at
      LIMIT ${RECEIPT_BATCH}
    `;
    if (!rows.length) return { delivered: 0, failed: 0, emailed: 0 };
    const receipts = await fetchReceipts(rows.map(r => r.ticket_id));

    let delivered = 0, failed = 0, emailed = 0;
    const failedSends = new Set();
    const deadTokens = [];
    for (const row of rows) {
      const r = receipts.get(row.ticket_id);
      if (!r) {
        // Not ready yet: looked at again next run, after the others.
        await sql`UPDATE push_deliveries SET checked_at = ${now} WHERE id = ${row.id}`;
        continue;
      }
      if (r.status === 'ok') {
        delivered++;
        await sql`UPDATE push_deliveries SET status = 'delivered', checked_at = ${now} WHERE id = ${row.id}`;
        continue;
      }
      failed++;
      await sql`
        UPDATE push_deliveries SET status = 'failed', reason = ${r.reason ?? 'unknown'}, checked_at = ${now}
        WHERE id = ${row.id}
      `;
      if (r.reason === 'DeviceNotRegistered' && row.token) deadTokens.push(row.token);
      failedSends.add(row.send_id);
    }
    if (deadTokens.length) {
      await sql`DELETE FROM push_tokens WHERE token = ANY(${deadTokens}::text[])`
        .catch(e => console.error('[push-email] could not remove dead tokens:', e.message));
    }
    for (const sendId of failedSends) {
      if (await emailFallback(sendId).catch(e => { console.error('[push-email]', e.message); return false; })) emailed++;
    }
    if (delivered || failed) console.log(`[push-receipts] delivered ${delivered}, failed ${failed}, emailed ${emailed}`);
    return { delivered, failed, emailed };
  } finally {
    running = false;
  }
}

/** Daily: the rows hold message text, so they go after 7 days. */
async function purgeOld() {
  const a = await sql`DELETE FROM push_deliveries WHERE created_at < NOW() - INTERVAL '7 days'`;
  const b = await sql`DELETE FROM push_email_fallbacks WHERE sent_at < NOW() - INTERVAL '30 days'`;
  return { deliveries: a.count, emails: b.count };
}

module.exports = {
  EMAIL_FALLBACK_TYPES, wantsEmail, composeEmail, recordSends, emailFallback,
  fetchReceipts, checkReceipts, purgeOld, dailyCap,
};
