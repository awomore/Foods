'use strict';
const { sql } = require('../supabase/db');
const { render, langOf, langsOf, needsLang, normalizeLang } = require('../notifications/i18n');
const pushDelivery = require('./pushDelivery');

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_CHUNK_SIZE = 100;

/*
 * Titles and bodies may be plain strings or msg(key, params) from
 * notifications/i18n.js. A msg() is rendered in each recipient's language
 * (users.language_preference); plain strings — what people wrote themselves,
 * like a diary post or a broadcast — are sent as they are.
 */

/**
 * Send push notifications via Expo Push API.
 * tokens   — array of Expo push tokens
 * payload  — { title, body, data? } (already rendered: plain strings)
 * Returns counts, and tickets: Map token -> { status: 'ok'|'error', id?, reason? }
 * (a token missing from it was never answered: network or HTTP error).
 */
async function sendPush(tokens, payload) {
  tokens = (tokens ?? []).filter(Boolean);
  const result = { ok: 0, failed: 0, invalidTokens: [], tickets: new Map() };
  if (!tokens.length) return result;

  const messages = tokens.map(t => ({
    to: t,
    sound: 'default',
    title: payload.title,
    body: payload.body,
    data: payload.data ?? {},
    priority: 'high',
  }));

  // Expo requires batches of ≤100
  for (let i = 0; i < messages.length; i += EXPO_CHUNK_SIZE) {
    const chunk = messages.slice(i, i + EXPO_CHUNK_SIZE);
    try {
      const res = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(chunk),
      });
      if (!res.ok) {
        const text = await res.text();
        console.error('[push] Expo push error:', res.status, text);
        result.failed += chunk.length;
        continue;
      }
      // Expo answers 200 even when it refuses individual messages: the outcome
      // is per ticket in data[], in the order the messages were sent. Ignoring
      // it made every send look successful (Skodz found this 2026-09-05).
      const json = await res.json().catch(() => null);
      const tickets = Array.isArray(json?.data) ? json.data : [];
      chunk.forEach((m, j) => {
        const ticket = tickets[j];
        if (ticket?.status === 'ok') {
          result.ok += 1;
          result.tickets.set(m.to, { status: 'ok', id: ticket.id });
          return;
        }
        result.failed += 1;
        const reason = ticket?.details?.error ?? 'unknown';
        result.tickets.set(m.to, { status: 'error', reason });
        // The app was uninstalled or the token reissued: it will never deliver.
        if (reason === 'DeviceNotRegistered') result.invalidTokens.push(m.to);
        else console.warn('[push] Expo refused a message:', reason, ticket?.message ?? '');
      });
    } catch (e) {
      console.error('[push] Network error sending push:', e.message);
      result.failed += chunk.length;
    }
  }

  // Drop dead tokens so they stop being sent to and stop counting as reachable.
  if (result.invalidTokens.length) {
    await sql`DELETE FROM push_tokens WHERE token = ANY(${result.invalidTokens}::text[])`
      .then(r => console.log(`[push] removed ${r.count} dead push token(s)`))
      .catch(e => console.error('[push] could not remove dead tokens:', e.message));
  }
  return result;
}

/**
 * Push to tokens whose owners' languages are known: rows of { token, lang }.
 * Sends one batch per language. Returns every ticket: Map token -> ticket.
 */
async function sendPushByLang(rows, { title, body, data }) {
  const tickets = new Map();
  const byLang = new Map();
  for (const r of rows) {
    if (!r.token) continue;
    const lang = normalizeLang(r.lang) ?? 'en';
    if (!byLang.has(lang)) byLang.set(lang, []);
    byLang.get(lang).push(r.token);
  }
  for (const [lang, tokens] of byLang) {
    const r = await sendPush(tokens, { title: render(title, lang), body: render(body, lang), data });
    for (const [t, ticket] of r.tickets) tickets.set(t, ticket);
  }
  return tickets;
}

/**
 * Look up push tokens for one or more user IDs and send them a notification,
 * each in their own language.
 * type: the notification type, default payload.data.type. For the types in
 * pushDelivery.EMAIL_FALLBACK_TYPES the outcome is recorded per device, and a
 * person no phone reached (or who has none) gets the same message by email.
 * Everyone else with no push token is skipped, as before.
 */
async function notifyUsers(userIds, payload, { type = payload?.data?.type } = {}) {
  userIds = [...new Set((userIds ?? []).filter(Boolean))];
  if (!userIds.length) return;
  try {
    const rows = await sql`
      SELECT pt.token, pt.user_id, u.language_preference AS lang
      FROM push_tokens pt JOIN users u ON u.id = pt.user_id
      WHERE pt.user_id = ANY(${userIds}::uuid[]) AND pt.token != ''
    `;
    const tickets = rows.length ? await sendPushByLang(rows, payload) : new Map();
    if (!pushDelivery.wantsEmail(type)) return;

    const tokensByUser = new Map();
    for (const r of rows) {
      if (!tokensByUser.has(r.user_id)) tokensByUser.set(r.user_id, []);
      tokensByUser.get(r.user_id).push(r.token);
    }
    const langs = await langsOf(userIds);
    const recipients = userIds.map(id => {
      const lang = langs.get(id) ?? 'en';
      return { userId: id, lang, title: render(payload.title, lang), body: render(payload.body, lang) };
    });
    await pushDelivery.recordSends({ type, recipients, tokensByUser, tickets });
  } catch (e) {
    console.error('[push] notifyUsers error:', e.message);
  }
}

/**
 * Insert an in-app notification row (no push), in the user's language.
 * client: a sql client to write with (e.g. a transaction); defaults to the pool.
 */
async function insertNotification(userId, type, title, body, data = {}, client = sql) {
  const lang = needsLang(title, body) ? await langOf(userId) : 'en';
  await client`
    INSERT INTO notifications (user_id, type, title, body, data)
    VALUES (${userId}, ${type}, ${render(title, lang)}, ${render(body, lang)}, ${data}::jsonb)
  `;
}

/**
 * Insert an in-app notification row AND send a push notification in parallel.
 */
async function notifyAndPush(userId, type, title, body, data = {}) {
  const lang = needsLang(title, body) ? await langOf(userId) : 'en';
  const t = render(title, lang);
  const b = render(body, lang);

  const notifInsert = sql`
    INSERT INTO notifications (user_id, type, title, body, data)
    VALUES (${userId}, ${type}, ${t}, ${b}, ${data}::jsonb)
  `.catch(e => console.error('[push] notif insert error:', e.message));

  const pushSend = notifyUsers([userId], { title: t, body: b, data }, { type });

  await Promise.all([notifInsert, pushSend]);
}

/**
 * The same notification to many users (e.g. a cook's followers): one in-app
 * row each, in each user's language, and — unless push is false — a push to
 * every device they have registered.
 */
async function notifyMany(userIds, type, title, body, data = {}, { push = true } = {}) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return;
  const langs = needsLang(title, body) ? await langsOf(ids) : new Map();
  for (const id of ids) {
    const lang = langs.get(id) ?? 'en';
    await sql`
      INSERT INTO notifications (user_id, type, title, body, data)
      VALUES (${id}, ${type}, ${render(title, lang)}, ${render(body, lang)}, ${data}::jsonb)
    `.catch(e => console.error('[push] notif insert error:', e.message));
  }
  if (push) await notifyUsers(ids, { title, body, data });
}

module.exports = { sendPush, sendPushByLang, notifyUsers, notifyAndPush, insertNotification, notifyMany };
