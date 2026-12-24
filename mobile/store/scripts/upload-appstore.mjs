// Fills the App Store Connect listing for version 1.0 from store/listings and
// the screenshot folders. Text and screenshots only: it never submits for review.
//
//   ASC_KEY_ID=... ASC_ISSUER=... ASC_KEY_PATH=.../AuthKey.p8 ASSETS=C:/Users/hp/Documents/FOODSbyme-store-assets \
//   node upload-appstore.mjs [--text-only] [--only=en,de]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ID = '6824733895';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LISTINGS = path.join(HERE, '..', 'listings');
const ASSETS = process.env.ASSETS;
const TEXT_ONLY = process.argv.includes('--text-only');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);

const b64u = (b) => Buffer.from(b).toString('base64url');
function token() {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u(JSON.stringify({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' }));
  const p = b64u(JSON.stringify({ iss: process.env.ASC_ISSUER, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' }));
  const sig = crypto.sign('sha256', Buffer.from(`${h}.${p}`), { key: fs.readFileSync(process.env.ASC_KEY_PATH), dsaEncoding: 'ieee-p1363' });
  return `${h}.${p}.${b64u(sig)}`;
}
let TOKEN = token(); let tokenAt = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(method, p, body) {
  if (Date.now() - tokenAt > 15 * 60e3) { TOKEN = token(); tokenAt = Date.now(); }
  for (let i = 0; i < 6; i++) {
    let r;
    try {
      r = await fetch(`https://api.appstoreconnect.apple.com${p}`, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    } catch (e) { if (i < 5) { await sleep(2000 * 2 ** i); continue; } throw e; }
    if ((r.status === 401 || r.status === 429 || r.status >= 500) && i < 5) { await sleep(1500 * 2 ** i); continue; }
    const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch { d = t; }
    if (r.status >= 400) throw new Error(`${method} ${p} → ${r.status} ${JSON.stringify(d?.errors?.[0] ?? d).slice(0, 400)}`);
    return d;
  }
}

const SETS = [['APP_IPHONE_67', 'ios-iphone-6.9'], ['APP_IPAD_PRO_3GEN_129', 'ios-ipad-13']];

async function uploadShot(setId, file) {
  const bytes = fs.readFileSync(file);
  const res = await api('POST', '/v1/appScreenshots', { data: { type: 'appScreenshots', attributes: { fileName: path.basename(file), fileSize: bytes.length }, relationships: { appScreenshotSet: { data: { type: 'appScreenshotSets', id: setId } } } } });
  const shot = res.data;
  for (const op of shot.attributes.uploadOperations) {
    const part = bytes.subarray(op.offset, op.offset + op.length);
    const headers = Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value]));
    const r = await fetch(op.url, { method: op.method, headers, body: part });
    if (!r.ok) throw new Error(`upload part ${r.status}`);
  }
  const md5 = crypto.createHash('md5').update(bytes).digest('hex');
  await api('PATCH', `/v1/appScreenshots/${shot.id}`, { data: { type: 'appScreenshots', id: shot.id, attributes: { uploaded: true, sourceFileChecksum: md5 } } });
}

const version = (await api('GET', `/v1/apps/${APP_ID}/appStoreVersions?filter[appStoreState]=PREPARE_FOR_SUBMISSION&limit=1`)).data[0];
const infos = (await api('GET', `/v1/apps/${APP_ID}/appInfos`)).data;
const live = (i) => [i.attributes.state, i.attributes.appStoreState].includes('READY_FOR_DISTRIBUTION');
const appInfo = infos.find((i) => !live(i)) ?? infos[0];
console.log('version', version.attributes.versionString, version.id, 'appInfo', appInfo.id);
const vLocs = (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`)).data;
const iLocs = (await api('GET', `/v1/appInfos/${appInfo.id}/appInfoLocalizations?limit=50`)).data;

for (const f of fs.readdirSync(LISTINGS).filter((x) => x.endsWith('.json'))) {
  const L = JSON.parse(fs.readFileSync(path.join(LISTINGS, f), 'utf8'));
  if (ONLY.length && !ONLY.includes(L.appLanguage)) continue;
  for (const locale of L.appStoreLocales) {
    const a = L.appStore;
    try {
      // Name, subtitle, privacy URL live on the app info.
      const ia = { name: a.name, subtitle: a.subtitle, privacyPolicyUrl: a.privacyPolicyUrl };
      const il = iLocs.find((x) => x.attributes.locale === locale);
      if (il) await api('PATCH', `/v1/appInfoLocalizations/${il.id}`, { data: { type: 'appInfoLocalizations', id: il.id, attributes: ia } });
      else await api('POST', '/v1/appInfoLocalizations', { data: { type: 'appInfoLocalizations', attributes: { locale, ...ia }, relationships: { appInfo: { data: { type: 'appInfos', id: appInfo.id } } } } });
      // Description, keywords, promo text, URLs live on the version.
      const va = { description: a.description, keywords: a.keywords, promotionalText: a.promotionalText, supportUrl: a.supportUrl, marketingUrl: a.marketingUrl };
      // Adding a locale to the app info makes Apple create it on the version too, so look again.
      let vl = vLocs.find((x) => x.attributes.locale === locale)
        ?? (await api('GET', `/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`)).data.find((x) => x.attributes.locale === locale);
      if (vl) await api('PATCH', `/v1/appStoreVersionLocalizations/${vl.id}`, { data: { type: 'appStoreVersionLocalizations', id: vl.id, attributes: va } });
      else vl = (await api('POST', '/v1/appStoreVersionLocalizations', { data: { type: 'appStoreVersionLocalizations', attributes: { locale, ...va }, relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: version.id } } } } })).data;
      console.log('text  ', locale);
      if (TEXT_ONLY) continue;
      const sets = (await api('GET', `/v1/appStoreVersionLocalizations/${vl.id}/appScreenshotSets`)).data;
      for (const [display, folder] of SETS) {
        const dir = path.join(ASSETS, folder, L.appLanguage);
        if (!fs.existsSync(dir)) continue;
        let set = sets.find((s) => s.attributes.screenshotDisplayType === display);
        if (set) { // replace whatever is there
          for (const s of (await api('GET', `/v1/appScreenshotSets/${set.id}/appScreenshots`)).data) await api('DELETE', `/v1/appScreenshots/${s.id}`);
        } else set = (await api('POST', '/v1/appScreenshotSets', { data: { type: 'appScreenshotSets', attributes: { screenshotDisplayType: display }, relationships: { appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: vl.id } } } } })).data;
        for (const file of fs.readdirSync(dir).filter((x) => x.endsWith('.png')).sort()) await uploadShot(set.id, path.join(dir, file));
        console.log('shots ', locale, folder);
      }
    } catch (e) { console.log('FAILED', locale, e.message); }
  }
}
console.log('done');
