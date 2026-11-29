// Tests for notifications/i18n.js: every message the server sends exists in
// every language, and renders as expected. No database needed.
//
// Usage: node scripts/notification-i18n-test.js   (from backend/)
const fs = require('fs');
const path = require('path');
const { msg, render, normalizeLang, diaryTitle, CATALOG } = require('../notifications/i18n');

let passed = 0;
const fails = [];
const ok = (name, cond, detail = '') => { if (cond) passed++; else fails.push(`${name}${detail ? '\n  ' + detail : ''}`); };
const eq = (name, got, want) => ok(name, got === want, `got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);

// 1. Every key the code names exists in English. Literal msg('…') keys are
//    found by scanning the source; keys built from a value are listed here.
const BUILT = [
  ...['dish_reveal', 'kitchen_story', 'behind_the_scenes', 'flash_sale', 'weekly_menu', 'other'].map(t => `diary.${t}`),
  ...['flash_sale', 'cooking_now'].flatMap(t => [`story.${t}.title`, `story.${t}.body`]),
  ...['breakfast', 'lunch', 'dinner', 'meal'].map(s => `meal_plan.delivered.${s}`),
  ...['line_cook', 'head_chef', 'master_chef', 'legend'].map(l => `milestone.level.${l}`),
  ...['fleet.approved.title', 'fleet.rejected.title', 'fleet.suspended.title', 'rider.approved.title', 'rider.rejected.title',
      'rider.kyc_verified.title', 'rider.kyc_rejected.title', 'order.cancelled.body', 'order.cancelled.by_cook'],
];
const root = path.join(__dirname, '..');
const used = new Set(BUILT);
const walk = dir => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'scripts', 'migrations'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.js')) {
      for (const m of fs.readFileSync(p, 'utf8').matchAll(/\bmsg\(\s*'([a-z_.]+)'/g)) used.add(m[1]);
    }
  }
};
walk(root);
const en = CATALOG.en;
const has = k => en[k] != null || en[`${k}_other`] != null;
for (const k of used) ok(`en has ${k}`, has(k));
ok('found the call sites', used.size > 100, `only ${used.size} keys found`);

// 2. Every language has every English key (plurals: at least _other).
for (const [lang, table] of Object.entries(CATALOG)) {
  for (const k of Object.keys(en)) {
    if (k === 'story.reaction.title') continue;        // the same in every language
    if (/_(one|few|many|two|zero)$/.test(k)) continue;  // only _other is required
    ok(`${lang} has ${k}`, typeof table[k] === 'string' && table[k].trim() !== '');
  }
}

// 3. Rendering.
eq('en plain', render(msg('order.accepted.title'), 'en'), 'Order accepted!');
eq('de plain', render(msg('order.accepted.title'), 'de'), 'Bestellung angenommen!');
eq('app and server agree (es)', render(msg('order.cancelled.by_cook'), 'es'), 'La cocina ha cancelado tu pedido.');
eq('params', render(msg('follower.new.body', { name: 'Ada' }), 'fr'), 'Ada suit maintenant votre cuisine');
eq('nested msg param', render(msg('follower.new.body', { name: msg('common.someone') }), 'de'), 'Jemand folgt jetzt deiner Küche');
eq('en plural one', render(msg('order.new.body', { count: 1 }), 'en'), 'You have 1 new item to prepare.');
eq('en plural other', render(msg('order.new.body', { count: 3 }), 'en'), 'You have 3 new items to prepare.');
eq('ru plural falls back to _other', render(msg('order.new.body', { count: 2 }), 'ru'), 'Новых позиций к приготовлению: 2.');
eq('unknown language is English', render(msg('payment.failed.title'), 'xx'), 'Payment failed');
eq('plain strings pass through', render('Written by a cook', 'de'), 'Written by a cook');
eq('level name from the app', render(msg('milestone.level.head_chef'), 'de'), 'Küchenchef');
eq('diary title', render(diaryTitle('weekly_menu', 'Mama Put'), 'en'), "Mama Put shared this week's menu");
eq('diary title, unknown type', render(diaryTitle('new_thing', null), 'en'), 'Your cook shared a new post');
eq('English copy the app matches is unchanged', `${en['order.accepted.title']}|${en['order.accepted.body']}`,
  'Order accepted!|Your cook has accepted your order.');

// 4. Language tags.
eq('tag de', normalizeLang('de'), 'de');
eq('tag pt-BR', normalizeLang('pt-BR'), 'pt');
eq('tag zh-Hant', normalizeLang('zh-Hant'), 'zh-Hant');
eq('tag zh-TW', normalizeLang('zh-TW'), 'zh-Hant');
eq('tag zh_Hant_HK', normalizeLang('zh_Hant_HK'), 'zh-Hant');
eq('tag zh-CN', normalizeLang('zh-CN'), 'zh');
eq('tag accept-language list', normalizeLang('fr-CA,fr;q=0.9,en;q=0.8'), 'fr');
eq('tag unsupported', normalizeLang('xx-YY'), null);
eq('tag empty', normalizeLang(''), null);

console.log(`${Object.keys(CATALOG).length} languages, ${used.size} keys used, ${passed} passed, ${fails.length} failed`);
if (fails.length) { console.log(fails.slice(0, 40).join('\n')); process.exit(1); }
process.exit(0);
