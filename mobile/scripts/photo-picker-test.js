// Tests for src/utils/imageUpload.ts: permissions, picker failures and photo
// shrinking. Transpiles the TypeScript with the app's own compiler and stubs
// the native modules; no test runner or device needed.
//
// Usage: node scripts/photo-picker-test.js   (from mobile/)
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

// ── Stubs for the native modules, recording every call ──────────────────────
const calls = [];
const stub = {
  cameraGranted: true,
  libraryResult: null,
  libraryThrows: null,
  cameraResult: null,
  sizeOnRead: null, // what a no-resize manipulateAsync reports for an unknown size
};
const ImagePicker = {
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
  requestMediaLibraryPermissionsAsync: async () => { calls.push(['libraryPermission']); return { status: 'granted', granted: true }; },
  requestCameraPermissionsAsync: async () => { calls.push(['cameraPermission']); return { granted: stub.cameraGranted, status: stub.cameraGranted ? 'granted' : 'denied' }; },
  launchImageLibraryAsync: async (o) => { calls.push(['library', o]); if (stub.libraryThrows) throw stub.libraryThrows; return stub.libraryResult; },
  launchCameraAsync: async (o) => { calls.push(['camera', o]); return stub.cameraResult; },
};
const manipulator = {
  SaveFormat: { JPEG: 'jpeg' },
  manipulateAsync: async (uri, actions, opts) => {
    calls.push(['manipulate', actions, opts]);
    const size = stub.sizeOnRead ?? { width: 100, height: 100 };
    return { uri: `${uri}#out`, ...size, base64: opts.base64 ? 'QUJD' : undefined };
  },
};
const sentry = [];
const notified = [];
const modules = {
  'expo-image-picker': ImagePicker,
  'expo-image-manipulator': manipulator,
  '@sentry/react-native': { captureException: (e, ctx) => sentry.push(ctx) },
  i18next: { default: { t: (k) => k }, t: (k) => k },
  '../api/upload': { uploadApi: { upload: async (form) => { calls.push(['upload', form]); return { url: 'https://img/x.jpg' }; } } },
};
global.FormData = class { constructor() { this.parts = []; } append(k, v) { this.parts.push([k, v]); } };

const src = fs.readFileSync(path.join(__dirname, '../src/utils/imageUpload.ts'), 'utf8');
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } });
const m = { exports: {} };
new Function('module', 'exports', 'require', outputText)(m, m.exports, (name) => {
  if (!(name in modules)) throw new Error(`unstubbed import ${name}`);
  return modules[name];
});
const U = m.exports;
U.setPickerFailureNotifier((msg) => notified.push(msg));

let passed = 0;
const fails = [];
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) passed++; else fails.push(`${name}\n  got  ${g}\n  want ${w}`);
};
const reset = () => { calls.length = 0; sentry.length = 0; notified.length = 0; Object.assign(stub, { cameraGranted: true, libraryThrows: null, sizeOnRead: null }); };
const asset = (w, h) => ({ canceled: false, assets: [{ uri: 'file:///p.heic', mimeType: 'image/heic', width: w, height: h }] });
const resizeOf = () => calls.filter((c) => c[0] === 'manipulate').map((c) => c[1]);

(async () => {
  // ── The library asks for no permission ────────────────────────────────────
  reset(); stub.libraryResult = asset(4032, 3024);
  let r = await U.pickImage();
  eq('pickImage: no photo-access request', calls.some((c) => c[0] === 'libraryPermission'), false);
  eq('pickImage: asks iOS for the Compatible (JPEG) form', calls.find((c) => c[0] === 'library')[1].preferredAssetRepresentationMode, 'compatible');
  eq('pickImage: returns the photo with its size', r, { uri: 'file:///p.heic', mimeType: 'image/heic', width: 4032, height: 3024 });

  reset(); stub.libraryResult = { canceled: false, assets: [asset(10, 20).assets[0], asset(30, 40).assets[0]] };
  const many = await U.pickImages(5);
  eq('pickImages: no photo-access request', calls.some((c) => c[0] === 'libraryPermission'), false);
  eq('pickImages: every photo keeps its size', many.map((p) => [p.width, p.height]), [[10, 20], [30, 40]]);

  // ── A picker failure is returned and explained, never thrown ─────────────
  reset(); stub.libraryThrows = new Error('Cannot load representation of type public.heic');
  r = await U.launchLibrary({});
  eq('library failure: comes back cancelled', [r.canceled, r.failure], [true, 'not_on_device']);
  eq('library failure: the person is told', notified.map((n) => n.title), ['picker.not_on_device_title']);
  eq('library failure: reported to Sentry as a warning', sentry.map((s) => s.level), ['warning']);

  // ── The camera asks for permission and explains a refusal ────────────────
  reset(); stub.cameraGranted = false;
  r = await U.launchCamera({});
  eq('camera refused: camera never opens', calls.some((c) => c[0] === 'camera'), false);
  eq('camera refused: comes back cancelled', [r.canceled, r.failure], [true, 'camera_denied']);
  eq('camera refused: the person is told how to turn it on', notified, [{ title: 'picker.camera_denied_title', body: 'picker.camera_denied_body' }]);
  eq('camera refused: not reported to Sentry', sentry.length, 0);

  reset(); stub.cameraGranted = false;
  eq('takePhoto refused: returns nothing', await U.takePhoto(), null);
  eq('takePhoto refused: still explained', notified.length, 1);

  reset(); stub.cameraResult = asset(3024, 4032);
  r = await U.takePhoto();
  eq('camera allowed: asks, then opens', calls.map((c) => c[0]), ['cameraPermission', 'camera']);
  eq('camera allowed: returns the photo with its size', [r.width, r.height], [3024, 4032]);

  // ── Shrinking bounds the longer edge and never enlarges ──────────────────
  reset(); await U.shrinkImage('a', 4032, 3024);
  eq('landscape 4032x3024: width to 1600', resizeOf(), [[{ resize: { width: 1600 } }]]);
  reset(); await U.shrinkImage('a', 3024, 4032);
  eq('portrait 3024x4032: height to 1600 (was 1600x2133)', resizeOf(), [[{ resize: { height: 1600 } }]]);
  reset(); await U.shrinkImage('a', 1080, 20000);
  eq('tall screenshot: height to 1600', resizeOf(), [[{ resize: { height: 1600 } }]]);
  reset(); await U.shrinkImage('a', 800, 600);
  eq('small photo: re-encoded, not enlarged', resizeOf(), [[]]);
  reset(); stub.sizeOnRead = { width: 640, height: 480 }; await U.shrinkImage('a');
  eq('unknown size, small: read first, not enlarged (was resized to 1600 wide)', resizeOf(), [[], []]);
  reset(); stub.sizeOnRead = { width: 3000, height: 4000 }; await U.shrinkImage('a');
  eq('unknown size, large portrait: read first, then height to 1600', resizeOf(), [[], [{ resize: { height: 1600 } }]]);
  reset(); const d = await U.shrinkImageToDataUri('a', 3024, 4032);
  eq('ID photo data URI: same bound', [resizeOf(), d], [[[{ resize: { height: 1600 } }]], 'data:image/jpeg;base64,QUJD']);

  reset(); await U.uploadImage({ uri: 'b', mimeType: 'image/heic', width: 3024, height: 4032 }, 'diary');
  const up = calls.find((c) => c[0] === 'upload')[1].parts;
  eq('uploadImage: shrinks by the pick size', resizeOf(), [[{ resize: { height: 1600 } }]]);
  eq('uploadImage: sends a JPEG file to the folder', [up[0][1].type, up[1]], ['image/jpeg', ['folder', 'diary']]);

  // ── Every locale has the new message ─────────────────────────────────────
  const dir = path.join(__dirname, '../src/i18n/locales');
  const missing = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).filter((f) => {
    const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).picker ?? {};
    return !p.camera_denied_title || !p.camera_denied_body;
  });
  eq('every locale has picker.camera_denied_*', missing, []);

  // ── No screen asks for photo access or opens the picker directly ─────────
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !p.endsWith(path.join('utils', 'imageUpload.ts'))) {
        const t = fs.readFileSync(p, 'utf8');
        if (/requestMediaLibraryPermissionsAsync|launchImageLibraryAsync|launchCameraAsync|requestCameraPermissionsAsync/.test(t)) offenders.push(path.relative(path.join(__dirname, '..'), p));
      }
    }
  };
  walk(path.join(__dirname, '../app'));
  walk(path.join(__dirname, '../src'));
  eq('no screen calls ImagePicker permissions or launch directly', offenders, []);

  console.log(fails.length ? `\n${fails.join('\n\n')}\n` : '');
  console.log(`${passed}/${passed + fails.length} passed`);
  process.exitCode = fails.length ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
