import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as Sentry from '@sentry/react-native';
import i18n from 'i18next';
import { uploadApi } from '../api/upload';

export interface PickResult {
  uri: string;
  /** Kept for callers that still read it; no longer requested from the picker. */
  base64?: string;
  mimeType: string;
  /** Pixel size as the picker reports it, so shrinking can bound the longer edge. */
  width?: number;
  height?: number;
}

// ── Opening the picker ───────────────────────────────────────────────────────
//
// Every screen opens the library and the camera through launchLibrary /
// launchCamera, never ImagePicker directly. Two lessons from Skodz, where real
// users hit both:
//
// 1. On iOS the picker hands back a photo's current form, which on a modern
//    iPhone is HEIC. When the full-size copy is still in iCloud, loading it
//    fails ("Cannot load representation of type public.heic"). Asking for the
//    Compatible form makes iOS download and convert it to JPEG instead.
// 2. When it still fails, the picker REJECTS rather than cancelling. Awaited
//    bare, that rejection escaped and the button looked dead: no photo, no
//    message. These wrappers never throw: a failure comes back as a cancelled
//    result (with `failure` set), and the person is told what happened through
//    the notifier FeedbackProvider registers, so no screen has to remember to.
//
// Permissions follow the same rule. The library needs none: iOS 14+ opens the
// system picker out of process and Android uses the system photo picker, so
// asking for photo access first only added a way to fail. A person who had
// tapped "Don't Allow" got a button that did nothing, though the picker would
// have worked. So launchLibrary asks for nothing. The camera does need
// permission; launchCamera asks for it and, when refused, says so.

export type PickerFailure = 'not_on_device' | 'failed' | 'camera_denied';
export type LaunchResult = ImagePicker.ImagePickerResult & { failure?: PickerFailure };

// What iOS says when the photo exists only in iCloud and could not be fetched.
const NOT_ON_DEVICE = /representation|icloud|PHPhotos|not.*(download|available)|3164/i;

let notifyFailure: ((m: { title: string; body: string }) => void) | null = null;
/** FeedbackProvider registers its error toast here; returns the unregister function. */
export function setPickerFailureNotifier(fn: (m: { title: string; body: string }) => void): () => void {
  notifyFailure = fn;
  return () => { if (notifyFailure === fn) notifyFailure = null; };
}

const COMPATIBLE = { preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible };

function failed(err: unknown, feature: string): LaunchResult {
  const detail = `${(err as any)?.message ?? ''} ${(err as any)?.cause?.message ?? ''}`;
  const failure: PickerFailure = NOT_ON_DEVICE.test(detail) ? 'not_on_device' : 'failed';
  // A photo left in iCloud is the phone's state, not our bug: reported at
  // warning level under one fingerprint so the rate stays visible without
  // reading as a new error each time.
  Sentry.captureException(err, {
    tags: { feature, picker_failure: failure },
    level: failure === 'not_on_device' ? 'warning' : 'error',
    ...(failure === 'not_on_device' && { fingerprint: ['picker-photo-not-on-device'] }),
  });
  notifyFailure?.(pickerFailureMessage(failure));
  return { canceled: true, assets: null, failure };
}

/** The photo library, with iCloud photos converted and failures returned, never thrown. */
export async function launchLibrary(options: ImagePicker.ImagePickerOptions = {}): Promise<LaunchResult> {
  try {
    return await ImagePicker.launchImageLibraryAsync({ ...COMPATIBLE, ...options });
  } catch (err) {
    return failed(err, 'media_library');
  }
}

/**
 * The camera, after asking for camera permission. Failures are returned, never
 * thrown; a refusal tells the person how to turn the camera on.
 */
export async function launchCamera(options: ImagePicker.ImagePickerOptions = {}): Promise<LaunchResult> {
  try {
    const { granted } = await ImagePicker.requestCameraPermissionsAsync();
    if (!granted) {
      // The person's choice, not a fault: told, not reported to Sentry.
      notifyFailure?.(pickerFailureMessage('camera_denied'));
      return { canceled: true, assets: null, failure: 'camera_denied' };
    }
    return await ImagePicker.launchCameraAsync(options);
  } catch (err) {
    return failed(err, 'camera');
  }
}

/** Title and body to show for a picker failure. */
export function pickerFailureMessage(failure: PickerFailure): { title: string; body: string } {
  if (failure === 'not_on_device') return { title: i18n.t('picker.not_on_device_title'), body: i18n.t('picker.not_on_device_body') };
  if (failure === 'camera_denied') return { title: i18n.t('picker.camera_denied_title'), body: i18n.t('picker.camera_denied_body') };
  return { title: i18n.t('picker.failed_title'), body: i18n.t('picker.failed_body') };
}

const toPick = (a: ImagePicker.ImagePickerAsset): PickResult =>
  ({ uri: a.uri, mimeType: a.mimeType ?? 'image/jpeg', width: a.width, height: a.height });

/** Open the device image library and return the picked asset's URI. */
export async function pickImage(): Promise<PickResult | null> {
  const result = await launchLibrary({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [4, 3],
    quality: 0.9,
  });

  if (result.canceled || !result.assets?.[0]) return null;
  return toPick(result.assets[0]);
}

/**
 * Pick several photos from the library at once (no crop step: the system
 * picker cannot crop a multi-selection). Returns [] when cancelled.
 */
export async function pickImages(limit = 30): Promise<PickResult[]> {
  const result = await launchLibrary({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    orderedSelection: true,
    quality: 0.9,
  });

  if (result.canceled || !result.assets?.length) return [];
  return result.assets.slice(0, limit).map(toPick);
}

/** Open the camera and return the captured photo's URI. */
export async function takePhoto(): Promise<PickResult | null> {
  const result = await launchCamera({
    allowsEditing: true,
    aspect: [4, 3],
    quality: 0.9,
  });

  if (result.canceled || !result.assets?.[0]) return null;
  return toPick(result.assets[0]);
}

// ── Uploading ────────────────────────────────────────────────────────────────

export interface UploadResult {
  url: string;
  public_id?: string;
}

// A phone photo is 2–5 MB; sending it as base64 in a JSON body (the old path)
// inflated it ~33 % and routinely blew the request timeout on a mobile uplink.
// Downscale to a sane bound and re-encode before upload — an avatar or post
// image does not need more — then send it as a streamed multipart file.
const MAX_EDGE = 1600;
const JPEG_QUALITY = 0.72;

/**
 * The resize that brings the LONGER edge down to MAX_EDGE, or none when the
 * photo already fits. Bounding only the width let a portrait photo through at
 * 1600 x 2133 and a tall screenshot at any height, and a photo of unknown size
 * was always resized to 1600 wide, which enlarged small ones.
 */
async function fitResize(uri: string, width?: number, height?: number) {
  if (!width || !height) {
    // Size unknown: read it from a re-encode without resizing. Rare: every
    // picker result carries its size.
    ({ width, height } = await manipulateAsync(uri, [], { compress: 1, format: SaveFormat.JPEG }));
  }
  if (Math.max(width, height) <= MAX_EDGE) return [];
  return [{ resize: width >= height ? { width: MAX_EDGE } : { height: MAX_EDGE } }];
}

/**
 * Downscale a photo so its longer edge is at most MAX_EDGE and re-encode it as
 * JPEG. Never enlarges. Falls back to the original if the manipulator can't
 * read it, rather than blocking the user.
 */
export async function shrinkImage(uri: string, width?: number, height?: number): Promise<{ uri: string; mimeType: string }> {
  try {
    const out = await manipulateAsync(uri, await fitResize(uri, width, height), { compress: JPEG_QUALITY, format: SaveFormat.JPEG });
    return { uri: out.uri, mimeType: 'image/jpeg' };
  } catch {
    return { uri, mimeType: 'image/jpeg' };
  }
}

/**
 * The same, as a `data:image/jpeg;base64,...` URI, for the endpoints that
 * take one (the private ID-document upload). Null if the photo can't be read.
 */
export async function shrinkImageToDataUri(uri: string, width?: number, height?: number): Promise<string | null> {
  try {
    const out = await manipulateAsync(uri, await fitResize(uri, width, height), { compress: JPEG_QUALITY, format: SaveFormat.JPEG, base64: true });
    return out.base64 ? `data:image/jpeg;base64,${out.base64}` : null;
  } catch {
    return null;
  }
}

/** Resize a picked/taken image and upload it. Returns the hosted URL + Cloudinary public_id. */
export async function uploadImage(picked: PickResult, folder = 'foodsbyme'): Promise<UploadResult> {
  const { uri } = await shrinkImage(picked.uri, picked.width, picked.height);
  const form = new FormData();
  form.append('file', { uri, name: 'upload.jpg', type: 'image/jpeg' } as any);
  form.append('folder', folder);
  return uploadApi.upload(form);
}
