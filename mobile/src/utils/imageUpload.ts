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

export type PickerFailure = 'not_on_device' | 'failed';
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

/** The camera, with failures returned, never thrown. */
export async function launchCamera(options: ImagePicker.ImagePickerOptions = {}): Promise<LaunchResult> {
  try {
    return await ImagePicker.launchCameraAsync(options);
  } catch (err) {
    return failed(err, 'camera');
  }
}

/** Title and body to show for a picker failure. */
export function pickerFailureMessage(failure: PickerFailure): { title: string; body: string } {
  return failure === 'not_on_device'
    ? { title: i18n.t('picker.not_on_device_title'), body: i18n.t('picker.not_on_device_body') }
    : { title: i18n.t('picker.failed_title'), body: i18n.t('picker.failed_body') };
}

/** Open the device image library and return the picked asset's URI. */
export async function pickImage(): Promise<PickResult | null> {
  const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (status !== 'granted') return null;

  const result = await launchLibrary({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [4, 3],
    quality: 0.9,
  });

  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];

  return { uri: asset.uri, mimeType: asset.mimeType ?? 'image/jpeg' };
}

/**
 * Pick several photos from the library at once (no crop step: the system
 * picker cannot crop a multi-selection). Returns [] when cancelled or denied.
 */
export async function pickImages(limit = 30): Promise<PickResult[]> {
  const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (status !== 'granted') return [];

  const result = await launchLibrary({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: limit,
    orderedSelection: true,
    quality: 0.9,
  });

  if (result.canceled || !result.assets?.length) return [];
  return result.assets.slice(0, limit).map((a) => ({ uri: a.uri, mimeType: a.mimeType ?? 'image/jpeg' }));
}

/** Open the camera and return the captured photo's URI. */
export async function takePhoto(): Promise<PickResult | null> {
  const { status } = await ImagePicker.requestCameraPermissionsAsync();
  if (status !== 'granted') return null;

  const result = await launchCamera({
    allowsEditing: true,
    aspect: [4, 3],
    quality: 0.9,
  });

  if (result.canceled || !result.assets?.[0]) return null;
  const asset = result.assets[0];

  return { uri: asset.uri, mimeType: asset.mimeType ?? 'image/jpeg' };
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
 * Downscale a photo to at most MAX_EDGE wide and re-encode it as JPEG. Never
 * enlarges: a photo already narrower keeps its size. Falls back to the
 * original if the manipulator can't read it, rather than blocking the user.
 */
export async function shrinkImage(uri: string, width?: number): Promise<{ uri: string; mimeType: string }> {
  try {
    const resize = width && width <= MAX_EDGE ? [] : [{ resize: { width: MAX_EDGE } }];
    const out = await manipulateAsync(uri, resize, { compress: JPEG_QUALITY, format: SaveFormat.JPEG });
    return { uri: out.uri, mimeType: 'image/jpeg' };
  } catch {
    return { uri, mimeType: 'image/jpeg' };
  }
}

/**
 * The same, as a `data:image/jpeg;base64,...` URI, for the endpoints that
 * take one (the private ID-document upload). Null if the photo can't be read.
 */
export async function shrinkImageToDataUri(uri: string, width?: number): Promise<string | null> {
  try {
    const resize = width && width <= MAX_EDGE ? [] : [{ resize: { width: MAX_EDGE } }];
    const out = await manipulateAsync(uri, resize, { compress: JPEG_QUALITY, format: SaveFormat.JPEG, base64: true });
    return out.base64 ? `data:image/jpeg;base64,${out.base64}` : null;
  } catch {
    return null;
  }
}

/** Resize a picked/taken image and upload it. Returns the hosted URL + Cloudinary public_id. */
export async function uploadImage(picked: PickResult, folder = 'foodsbyme'): Promise<UploadResult> {
  const { uri } = await shrinkImage(picked.uri);
  const form = new FormData();
  form.append('file', { uri, name: 'upload.jpg', type: 'image/jpeg' } as any);
  form.append('folder', folder);
  return uploadApi.upload(form);
}
