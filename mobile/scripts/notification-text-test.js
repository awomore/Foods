// Tests for src/utils/notificationText.ts (translating the server's English
// order-status notifications in the app).
// Transpiles the TypeScript with the app's own compiler; no test runner needed.
//
// Usage: node scripts/notification-text-test.js   (from mobile/)
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const src = fs.readFileSync(path.join(__dirname, '../src/utils/notificationText.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } });
const m = { exports: {} };
new Function('module', 'exports', 'require', outputText)(m, m.exports, require);
const { localizeNotification, KNOWN_SERVER_COPY } = m.exports;

let passed = 0;
const fails = [];
const ok = (name, cond, detail = '') => { if (cond) passed++; else fails.push(`${name}${detail ? '\n  ' + detail : ''}`); };

// 1. Every message the app matches is one the server writes in English
//    (backend/notifications/locales/en.json) — rows stored before the server
//    knew the reader's language carry exactly this text.
const serverEn = Object.values(JSON.parse(fs.readFileSync(path.join(__dirname, '../../backend/notifications/locales/en.json'), 'utf8')));
for (const key of Object.keys(KNOWN_SERVER_COPY)) {
  const [title, body] = key.split('\n');
  ok(`server English has title "${title}"`, serverEn.includes(title));
  ok(`server English has body "${body}"`, serverEn.includes(body));
}

// 2. Every locale has every key, non-empty.
const dir = path.join(__dirname, '../src/i18n/locales');
const locales = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
const needed = new Set(Object.values(KNOWN_SERVER_COPY).flatMap(v => [v.title, v.body]));
const tables = {};
for (const f of locales) {
  const json = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, ''));
  tables[f] = json.notifications?.server ?? {};
  for (const k of needed) ok(`${f} has notifications.server.${k}`, typeof tables[f][k] === 'string' && tables[f][k].trim() !== '');
}

// 3. In English the app shows exactly what the server wrote.
const tFor = table => k => table[k.replace('notifications.server.', '')] ?? k;
for (const key of Object.keys(KNOWN_SERVER_COPY)) {
  const [title, body] = key.split('\n');
  const got = localizeNotification({ title, body }, tFor(tables['en.json']));
  ok(`en round-trips "${title}"`, got.title === title && got.body === body, JSON.stringify(got));
}

// 4. Translated in another language; unknown text passes through untouched.
const de = localizeNotification({ title: 'Order accepted!', body: 'Your cook has accepted your order.' }, tFor(tables['de.json']));
ok('de translates accepted', de.title === 'Bestellung angenommen!', JSON.stringify(de));
const cook = localizeNotification({ title: 'Order cancelled', body: 'The cook has cancelled your order.' }, tFor(tables['fr.json']));
ok('fr picks the cook-cancelled body', cook.body === 'La cuisine a annulé votre commande.', JSON.stringify(cook));
const other = { title: 'Receipt confirmed!', body: 'Thanks for confirming. Enjoy your meal!' };
const same = localizeNotification(other, tFor(tables['de.json']));
ok('unknown notification passes through', same.title === other.title && same.body === other.body, JSON.stringify(same));
const reworded = localizeNotification({ title: 'Order accepted!', body: 'Different wording.' }, tFor(tables['de.json']));
ok('reworded body is not half-translated', reworded.title === 'Order accepted!', JSON.stringify(reworded));

console.log(`${locales.length} locales, ${passed} passed, ${fails.length} failed`);
if (fails.length) { console.log(fails.join('\n')); process.exit(1); }
