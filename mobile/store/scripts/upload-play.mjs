// Fills the Google Play store listing from store/listings and the screenshot
// folders, in one edit. Listing and graphics only: it does not touch any track
// or release.
//
//   PLAY_KEY=.../google-play-service-account.json ASSETS=C:/Users/hp/Documents/FOODSbyme-store-assets \
//   node upload-play.mjs [--text-only] [--only=en,de] [--dry-run]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = 'com.foodsbyme.app';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LISTINGS = path.join(HERE, '..', 'listings');
const ASSETS = process.env.ASSETS;
const TEXT_ONLY = process.argv.includes('--text-only');
const DRY = process.argv.includes('--dry-run');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);

const k = JSON.parse(fs.readFileSync(process.env.PLAY_KEY, 'utf8'));
const b64u = (b) => Buffer.from(b).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const h = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
const p = b64u(JSON.stringify({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3500 }));
const jwt = `${h}.${p}.${b64u(crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), k.private_key))}`;
const tok = (await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}` })).json()).access_token;
const B = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PKG}`;
const U = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PKG}`;
async function call(method, url, body, type = 'application/json') {
  // Google answers 429/5xx now and then mid-run; retry those with backoff.
  for (let attempt = 0; ; attempt++) {
    let r;
    try {
      r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': type }, body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body });
    } catch (e) { if (attempt < 8) { await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt)); continue; } throw e; }
    const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
    if ((r.status === 429 || r.status >= 500) && attempt < 5) { await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt)); continue; }
    if (r.status >= 400) throw new Error(`${method} ${url.replace(B, '').replace(U, '')} → ${r.status} ${JSON.stringify(d?.error?.message ?? d).slice(0, 300)}`);
    return d;
  }
}

const edit = await call('POST', `${B}/edits`, {});
const E = edit.id;
console.log('edit', E);
try {
  await call('PATCH', `${B}/edits/${E}/details`, { defaultLanguage: 'en-US', contactEmail: 'support@foodsbyme.com', contactWebsite: 'https://foodsbyme.com' });
  for (const f of fs.readdirSync(LISTINGS).filter((x) => x.endsWith('.json'))) {
    const L = JSON.parse(fs.readFileSync(path.join(LISTINGS, f), 'utf8'));
    if (ONLY.length && !ONLY.includes(L.appLanguage)) continue;
    for (const lang of L.playLocales) {
      const g = L.googlePlay;
      await call('PUT', `${B}/edits/${E}/listings/${lang}`, { language: lang, title: g.title, shortDescription: g.shortDescription, fullDescription: g.fullDescription });
      console.log('text  ', lang);
      if (TEXT_ONLY) continue;
      const img = async (type, file) => {
        await call('POST', `${U}/edits/${E}/listings/${lang}/${type}?uploadType=media`, fs.readFileSync(file), 'image/png');
      };
      await call('DELETE', `${B}/edits/${E}/listings/${lang}/phoneScreenshots`);
      const dir = path.join(ASSETS, 'android-phone', L.appLanguage);
      for (const file of fs.readdirSync(dir).filter((x) => x.endsWith('.png')).sort()) await img('phoneScreenshots', path.join(dir, file));
      await call('DELETE', `${B}/edits/${E}/listings/${lang}/featureGraphic`);
      await img('featureGraphic', path.join(ASSETS, 'android-feature', L.appLanguage + '.png'));
      await call('DELETE', `${B}/edits/${E}/listings/${lang}/icon`);
      await img('icon', path.join(ASSETS, 'android', 'icon-512.png'));
      console.log('images', lang);
    }
  }
  if (DRY) { await call('POST', `${B}/edits/${E}:validate`); console.log('validated, not committed (dry run)'); await call('DELETE', `${B}/edits/${E}`); }
  else { await call('POST', `${B}/edits/${E}:commit`); console.log('committed'); }
} catch (e) {
  console.log('FAILED, discarding edit:', e.message);
  await call('DELETE', `${B}/edits/${E}`).catch(() => {});
  process.exitCode = 1;
}
