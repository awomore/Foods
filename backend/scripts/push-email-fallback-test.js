// Push receipts and the email fallback, against the local stress database.
// Expo and Resend are stubbed; nothing leaves this machine:
//   node -r ./scripts/stress/preload.js scripts/push-email-fallback-test.js
// Needs migration 079 on the stress database.
'use strict';
if (!process.env.DATABASE_URL?.includes('localhost:5544')) throw new Error('run with -r ./scripts/stress/preload.js');
const { sql } = require('../supabase/db');
const email = require('../services/email');
const { msg } = require('../notifications/i18n');
const { notifyUsers, notifyAndPush } = require('../services/push');
const pd = require('../services/pushDelivery');

let checks = 0, fails = 0;
const check = (name, ok, d) => { checks++; if (!ok) fails++; console.log(ok ? 'PASS ' : 'FAIL ', name, ok ? '' : JSON.stringify(d ?? null)); };

// ── Stubs ───────────────────────────────────────────────────────────────────
const sent = [];                       // emails "sent"
email.sendUserEmail = async m => { sent.push(m); return { ok: true }; };
process.env.RESEND_API_KEY = 'test';   // userEmailEnabled() reads it live

const ticketFor = new Map();           // token -> ticket Expo answers with at send
const receiptFor = new Map();          // ticket id -> receipt (absent = not ready)
let expoDown = false;
let n = 0;
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init?.body ?? 'null');
  const json = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o) });
  if (String(url).endsWith('/push/send')) {
    if (expoDown) throw new Error('ECONNRESET');
    return json({ data: body.map(m => ticketFor.get(m.to) ?? { status: 'ok', id: `t-${++n}` }) });
  }
  if (String(url).endsWith('/push/getReceipts')) {
    const data = {};
    for (const id of body.ids) if (receiptFor.has(id)) data[id] = receiptFor.get(id);
    return json({ data });
  }
  throw new Error('unexpected fetch ' + url);
};

const stamp = () => String(Date.now()).slice(-7) + String(++n).padStart(3, '0');
async function user({ email: e = `pe${stamp()}@example.test`, lang = 'en', tokens = 0, deleting = false } = {}) {
  const [u] = await sql`
    INSERT INTO users (full_name, phone, email, role, is_active, language_preference, deletion_requested_at)
    VALUES ('Ada Test', ${'+234605' + stamp()}, ${e}, 'cook', true, ${lang}, ${deleting ? new Date() : null})
    RETURNING id`;
  const toks = [];
  for (let i = 0; i < tokens; i++) {
    const t = `ExponentPushToken[pe-${stamp()}]`;
    await sql`INSERT INTO push_tokens (user_id, token) VALUES (${u.id}, ${t})`;
    toks.push(t);
  }
  return { id: u.id, email: e, toks };
}
const rowsOf = id => sql`SELECT * FROM push_deliveries WHERE user_id = ${id} ORDER BY created_at`;
const emailsTo = addr => sent.filter(m => m.to === addr);
const later = () => new Date(Date.now() + 16 * 60 * 1000);
const newOrder = { title: msg('order.new.title'), body: msg('order.new.body', { count: 1 }), data: { type: 'new_order', order_id: null } };

(async () => {
  // Earlier runs' fallbacks count toward the 24-hour cap: start from a clean count.
  await sql`DELETE FROM push_email_fallbacks WHERE sent_at > NOW() - INTERVAL '24 hours'`;

  // ── Types that don't matter stay push-only ────────────────────────────────
  let u = await user();
  await notifyUsers([u.id], { title: 'x', body: 'y', data: { type: 'new_follower' } });
  check('social type: nothing recorded, no email', (await rowsOf(u.id)).length === 0 && emailsTo(u.email).length === 0);

  // ── No phone at all: the email goes at once ───────────────────────────────
  u = await user();
  await notifyUsers([u.id], newOrder);
  let rows = await rowsOf(u.id);
  check('no device: one no_device row', rows.length === 1 && rows[0].status === 'no_device', rows);
  check('no device: one email, at once', emailsTo(u.email).length === 1, emailsTo(u.email));
  check('email subject is the push title', emailsTo(u.email)[0]?.subject === 'New order received!', emailsTo(u.email)[0]?.subject);
  check('email text carries body and the why-line',
    /1 new order|new order/i.test(emailsTo(u.email)[0]?.text) && /couldn't reach your phone/.test(emailsTo(u.email)[0]?.text), emailsTo(u.email)[0]?.text);
  let [fb] = await sql`SELECT * FROM push_email_fallbacks WHERE user_id = ${u.id}`;
  check('fallback recorded as ok', fb?.ok === true && fb.type === 'new_order', fb);

  // ── In the reader's language ──────────────────────────────────────────────
  u = await user({ lang: 'de' });
  await notifyUsers([u.id], newOrder);
  let m = emailsTo(u.email)[0];
  check('German reader: German subject and why-line',
    m && m.subject !== 'New order received!' && /Benachrichtigung/.test(m.text) && /lang="de"/.test(m.html), m?.subject);
  u = await user({ lang: 'ar' });
  await notifyUsers([u.id], newOrder);
  check('Arabic email is right-to-left', /dir="rtl"/.test(emailsTo(u.email)[0]?.html ?? ''));

  // ── Accepted, then delivered: no email ────────────────────────────────────
  u = await user({ tokens: 1 });
  await notifyUsers([u.id], newOrder);
  rows = await rowsOf(u.id);
  check('accepted ticket recorded, no email yet', rows.length === 1 && rows[0].status === 'accepted' && rows[0].ticket_id && emailsTo(u.email).length === 0, rows);
  receiptFor.set(rows[0].ticket_id, { status: 'ok' });
  await pd.checkReceipts(later());
  rows = await rowsOf(u.id);
  check('ok receipt: delivered, no email', rows[0].status === 'delivered' && emailsTo(u.email).length === 0, rows[0].status);

  // ── Receipt not ready: stays waiting, looked at again later ───────────────
  u = await user({ tokens: 1 });
  await notifyUsers([u.id], newOrder);
  await pd.checkReceipts(later());
  rows = await rowsOf(u.id);
  check('no receipt yet: still accepted, checked_at set', rows[0].status === 'accepted' && rows[0].checked_at, rows[0]);
  await pd.checkReceipts(new Date());
  check('before 15 minutes: receipts not asked for', (await rowsOf(u.id))[0].status === 'accepted');

  // ── Receipt failure on the only phone: email once, dead token removed ─────
  u = await user({ tokens: 1 });
  await notifyUsers([u.id], newOrder);
  rows = await rowsOf(u.id);
  receiptFor.set(rows[0].ticket_id, { status: 'error', details: { error: 'DeviceNotRegistered' } });
  await pd.checkReceipts(later());
  rows = await rowsOf(u.id);
  check('failed receipt: row failed with the reason', rows[0].status === 'failed' && rows[0].reason === 'DeviceNotRegistered', rows[0]);
  check('failed receipt: one email', emailsTo(u.email).length === 1);
  const [tok] = await sql`SELECT 1 FROM push_tokens WHERE token = ${u.toks[0]}`;
  check('DeviceNotRegistered: token deleted', !tok);
  await pd.checkReceipts(later());
  await pd.emailFallback(rows[0].send_id);
  check('never a second email for the same send', emailsTo(u.email).length === 1);

  // ── Two phones, one fails, one delivers: no email ─────────────────────────
  u = await user({ tokens: 2 });
  await notifyUsers([u.id], newOrder);
  rows = await rowsOf(u.id);
  receiptFor.set(rows[0].ticket_id, { status: 'error', details: { error: 'MessageTooBig' } });
  receiptFor.set(rows[1].ticket_id, { status: 'ok' });
  await pd.checkReceipts(later());
  check('one phone delivered: no email', emailsTo(u.email).length === 0, (await rowsOf(u.id)).map(r => r.status));

  // ── Two phones, one fails, other still waiting: no email yet ──────────────
  u = await user({ tokens: 2 });
  await notifyUsers([u.id], newOrder);
  rows = await rowsOf(u.id);
  receiptFor.set(rows[0].ticket_id, { status: 'error', details: { error: 'InvalidCredentials' } });
  await pd.checkReceipts(later());
  check('other phone still waiting: no email', emailsTo(u.email).length === 0);
  receiptFor.set(rows[1].ticket_id, { status: 'error', details: { error: 'InvalidCredentials' } });
  await pd.checkReceipts(later());
  check('then both failed: one email', emailsTo(u.email).length === 1);

  // ── Expo refuses at send, or can't be reached: email at once ──────────────
  u = await user({ tokens: 1 });
  ticketFor.set(u.toks[0], { status: 'error', details: { error: 'InvalidCredentials' }, message: 'bad creds' });
  await notifyUsers([u.id], newOrder);
  rows = await rowsOf(u.id);
  check('refused ticket: failed row, email at once', rows[0]?.status === 'failed' && rows[0].reason === 'InvalidCredentials' && emailsTo(u.email).length === 1, rows);
  u = await user({ tokens: 1 });
  expoDown = true;
  await notifyUsers([u.id], newOrder);
  expoDown = false;
  rows = await rowsOf(u.id);
  check('Expo unreachable: send_error row, email at once', rows[0]?.reason === 'send_error' && emailsTo(u.email).length === 1, rows);

  // ── Who never gets one ────────────────────────────────────────────────────
  u = await user({ email: null });
  await notifyUsers([u.id], newOrder);
  check('no email address: recorded, nothing sent, nothing claimed',
    (await rowsOf(u.id)).length === 1 && !(await sql`SELECT 1 FROM push_email_fallbacks WHERE user_id = ${u.id}`).length);
  u = await user({ deleting: true });
  await notifyUsers([u.id], newOrder);
  check('account being deleted: no email', emailsTo(u.email).length === 0);

  // ── Resend not configured: rows recorded, nothing sent or claimed ─────────
  process.env.RESEND_API_KEY = '';
  u = await user();
  await notifyUsers([u.id], newOrder);
  check('no RESEND_API_KEY: no email, no claim',
    emailsTo(u.email).length === 0 && (await rowsOf(u.id)).length === 1
    && !(await sql`SELECT 1 FROM push_email_fallbacks WHERE user_id = ${u.id}`).length);
  process.env.RESEND_API_KEY = 'test';

  // ── Daily cap ─────────────────────────────────────────────────────────────
  const [{ c }] = await sql`SELECT COUNT(*)::int AS c FROM push_email_fallbacks WHERE sent_at > NOW() - INTERVAL '24 hours'`;
  process.env.EMAIL_FALLBACK_DAILY_CAP = String(c);
  u = await user();
  await notifyUsers([u.id], newOrder);
  check(`cap reached (${c}): no email`, emailsTo(u.email).length === 0);
  delete process.env.EMAIL_FALLBACK_DAILY_CAP;

  // ── Two runs racing for one send: one email ───────────────────────────────
  u = await user({ tokens: 1 });
  ticketFor.set(u.toks[0], { status: 'ok', id: `race-${stamp()}` });
  await notifyUsers([u.id], newOrder);
  rows = await rowsOf(u.id);
  await sql`UPDATE push_deliveries SET status = 'failed' WHERE id = ${rows[0].id}`;
  await Promise.all([pd.emailFallback(rows[0].send_id), pd.emailFallback(rows[0].send_id), pd.emailFallback(rows[0].send_id)]);
  check('three concurrent attempts: one email', emailsTo(u.email).length === 1, emailsTo(u.email).length);

  // ── Resend refuses: recorded as not ok ────────────────────────────────────
  email.sendUserEmail = async () => ({ ok: false, error: 'domain not verified' });
  u = await user();
  await notifyUsers([u.id], newOrder);
  [fb] = await sql`SELECT * FROM push_email_fallbacks WHERE user_id = ${u.id}`;
  check('Resend refusal recorded with its reason', fb?.ok === false && fb.error === 'domain not verified', fb);
  email.sendUserEmail = async mm => { sent.push(mm); return { ok: true }; };

  // ── Through notifyAndPush, as most routes call it ─────────────────────────
  u = await user();
  await notifyAndPush(u.id, 'order_refunded', msg('order.refunded.title'), msg('order.refunded.body'), { type: 'order_refunded' });
  check('notifyAndPush with a money type: emailed', emailsTo(u.email).length === 1);
  const refunded = u;
  u = await user();
  await notifyAndPush(u.id, 'order_preparing', msg('order.preparing.title'), msg('order.preparing.body'), { type: 'order_preparing' });
  check('notifyAndPush with order progress: not emailed', emailsTo(u.email).length === 0);

  // ── The email itself ──────────────────────────────────────────────────────
  const c1 = pd.composeEmail({ lang: 'en', title: '<b>Hi</b>', body: 'A & B "q"' });
  check('HTML is escaped', c1.html.includes('&lt;b&gt;Hi&lt;/b&gt;') && c1.html.includes('A &amp; B &quot;q&quot;') && !c1.html.includes('<b>Hi'));
  check('every catalog has both lines',
    Object.keys(require('../notifications/i18n').CATALOG).every(l => {
      const C = require('../notifications/i18n').CATALOG[l];
      return C['email.fallback.open'] && C['email.fallback.why'];
    }));

  // ── Purge ─────────────────────────────────────────────────────────────────
  await sql`UPDATE push_deliveries SET created_at = NOW() - INTERVAL '8 days' WHERE user_id = ${refunded.id}`;
  const p = await pd.purgeOld();
  check('rows older than 7 days are purged', p.deliveries >= 1 && !(await rowsOf(refunded.id)).length, p);

  console.log(`\n${checks - fails}/${checks} passed`);
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
