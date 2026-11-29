'use strict';
/**
 * Notifications in the reader's language.
 *
 * Callers describe a message with msg(key, params) instead of writing English.
 * services/push.js renders it per recipient, in users.language_preference
 * (which the app keeps current: see middleware/auth.js, X-App-Language).
 * Unknown languages and missing keys fall back to English.
 *
 * Catalog: notifications/locales/<lang>.json, flat keys, {{param}} placeholders.
 * A key that takes {{count}} has plural forms: key_one, key_few, key_many,
 * key_other (CLDR categories); a missing form falls back to key_other.
 * A param may itself be a msg(), e.g. a translated fallback name.
 */
const fs = require('fs');
const path = require('path');
const { sql } = require('../supabase/db');

const DIR = path.join(__dirname, 'locales');
const CATALOG = {};
for (const f of fs.readdirSync(DIR)) {
  if (f.endsWith('.json')) CATALOG[f.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
}
const SUPPORTED = new Set(Object.keys(CATALOG));

/** An app or Accept-Language tag ('de', 'pt-BR', 'zh-Hant-TW', 'zh_TW') to a catalog language, or null. */
function normalizeLang(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const tag = raw.split(',')[0].split(';')[0].trim();
  if (!tag) return null;
  if (SUPPORTED.has(tag)) return tag;
  const [base, ...rest] = tag.split(/[-_]/);
  const b = base.toLowerCase();
  if (b === 'zh') return rest.some(r => /^(hant|tw|hk|mo)$/i.test(r)) ? 'zh-Hant' : 'zh';
  return SUPPORTED.has(b) ? b : null;
}

/** A message to be rendered later, in the recipient's language. */
function msg(key, params = {}) {
  return { __msg: key, params };
}

const isMsg = v => v != null && typeof v === 'object' && typeof v.__msg === 'string';

function pluralKey(lang, key, count) {
  let cat = 'other';
  try { cat = new Intl.PluralRules(lang).select(count); } catch { /* keep 'other' */ }
  if (CATALOG[lang]?.[`${key}_${cat}`] != null) return CATALOG[lang][`${key}_${cat}`];
  if (CATALOG[lang]?.[`${key}_other`] != null) return CATALOG[lang][`${key}_other`];
  const enCat = new Intl.PluralRules('en').select(count);
  return CATALOG.en[`${key}_${enCat}`] ?? CATALOG.en[`${key}_other`];
}

/** Render a msg() (or pass a plain string through) in one language. */
function render(value, lang = 'en') {
  if (value == null) return value;
  if (!isMsg(value)) return String(value);
  const L = SUPPORTED.has(lang) ? lang : 'en';
  const params = {};
  for (const [k, v] of Object.entries(value.params ?? {})) params[k] = isMsg(v) ? render(v, L) : v;

  const tpl = typeof params.count === 'number' && CATALOG.en[value.__msg] == null
    ? pluralKey(L, value.__msg, params.count)
    : CATALOG[L]?.[value.__msg] ?? CATALOG.en[value.__msg];
  if (tpl == null) {
    console.error('[notifications] no message for key', value.__msg);
    return value.__msg;
  }
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, name) => (params[name] == null ? '' : String(params[name])));
}

const needsLang = (...values) => values.some(isMsg);

/** "<cook> shared a kitchen story" etc., per diary post type. */
const DIARY_TYPES = new Set(['dish_reveal', 'kitchen_story', 'behind_the_scenes', 'flash_sale', 'weekly_menu']);
const diaryTitle = (postType, cookName) =>
  msg(`diary.${DIARY_TYPES.has(postType) ? postType : 'other'}`, { cook: cookName ?? msg('common.your_cook') });

/** A stored value such as 'birthday_party' as words, for inside a sentence. */
const humanize = s => String(s ?? '').replace(/_/g, ' ').trim();

/** One user's language ('en' when unknown). */
async function langOf(userId) {
  const [row] = await sql`SELECT language_preference FROM users WHERE id = ${userId}`.catch(() => []);
  return normalizeLang(row?.language_preference) ?? 'en';
}

/** Map of userId -> language for many users. */
async function langsOf(userIds) {
  const out = new Map();
  if (!userIds.length) return out;
  const rows = await sql`
    SELECT id, language_preference FROM users WHERE id = ANY(${userIds}::uuid[])
  `.catch(() => []);
  for (const r of rows) out.set(r.id, normalizeLang(r.language_preference) ?? 'en');
  for (const id of userIds) if (!out.has(id)) out.set(id, 'en');
  return out;
}

module.exports = { msg, render, humanize, diaryTitle,normalizeLang, langOf, langsOf, needsLang, SUPPORTED, CATALOG };
