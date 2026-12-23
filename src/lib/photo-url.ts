/**
 * Where an image is fetched from, by size. Safe to import from the browser.
 *
 * Profile photos are stored as S3 keys (`uploads/<user>/photos/<id>.jpg`).
 * Anything that shows one asks for a *variant* — a few fixed sizes — through
 * `/img/<variant>/<key>`, instead of loading the multi-megabyte original.
 * Unlocked photos are cached by path alone. Locked gallery photos are served
 * blurred unless the viewer is the owner or a match, so those responses are
 * private; set NEXT_PUBLIC_IMAGE_BASE to a CDN origin for the unlocked ones.
 */
export type PhotoVariant = 'thumb' | 'card' | 'full';

/** Only these are ever produced; a width in the URL would let anyone ask for any size. */
export const PHOTO_VARIANTS: Record<PhotoVariant, { width: number; height?: number; fit: 'cover' | 'inside'; quality: number }> = {
  thumb: { width: 240, height: 240, fit: 'cover', quality: 72 },
  card: { width: 800, fit: 'inside', quality: 78 },
  full: { width: 1600, fit: 'inside', quality: 82 },
};

/** Keys the image route will serve: photos and avatars, never selfies. */
export const SERVABLE_KEY = /^uploads\/[\w-]+\/(?:photos|avatars)\/[\w-]+\.(?:jpe?g|png|webp|gif|heic|heif)$/i;

export function isStoredPhotoKey(value: string): boolean {
  return SERVABLE_KEY.test(value);
}

export function photoUrl(source: string, variant: PhotoVariant): string {
  // Already a URL (an external image, or a not-yet-uploaded local preview).
  if (!isStoredPhotoKey(source)) return source;
  const base = (process.env.NEXT_PUBLIC_IMAGE_BASE ?? '').replace(/\/$/, '');
  return `${base}/img/${variant}/${source}`;
}
