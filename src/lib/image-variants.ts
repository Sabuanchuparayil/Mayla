import sharp from 'sharp';
import { PHOTO_VARIANTS, type PhotoVariant } from '@/lib/photo-url';

// Decoding a photo is the expensive part; keep a few at a time rather than one
// per CPU per request.
sharp.concurrency(2);

/** Largest original we will decode. Phone photos are a few MB; this is a bomb guard. */
export const MAX_ORIGINAL_BYTES = 20 * 1024 * 1024;
const MAX_PIXELS = 60_000_000;

/**
 * Resizes an original to one of the fixed variants as WebP. Orientation is
 * applied and then all metadata dropped — GPS coordinates in a profile photo's
 * EXIF would otherwise reach every viewer — and nothing is enlarged.
 */
export async function renderVariant(
  original: Buffer,
  variant: PhotoVariant,
  options: { blur?: boolean } = {},
): Promise<Buffer> {
  const { width, height, fit, quality } = PHOTO_VARIANTS[variant];
  let image = sharp(original, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
    .rotate()
    .resize({ width, height, fit, withoutEnlargement: true, position: 'attention' });
  // Privacy blur is applied to the pixels, not left as a CSS filter the client
  // can skip by fetching the same URL.
  if (options.blur) image = image.blur(32);
  return image.webp({ quality }).toBuffer();
}

/** A small in-process cache of finished variants, oldest evicted first. */
export class VariantCache {
  private entries = new Map<string, Buffer>();
  private bytes = 0;

  constructor(private readonly maxBytes: number) {}

  get(key: string): Buffer | undefined {
    const hit = this.entries.get(key);
    if (hit) {
      // Re-insert to mark it recently used.
      this.entries.delete(key);
      this.entries.set(key, hit);
    }
    return hit;
  }

  set(key: string, value: Buffer): void {
    if (value.length > this.maxBytes) return;
    const previous = this.entries.get(key);
    if (previous) this.bytes -= previous.length;
    this.entries.delete(key);
    this.entries.set(key, value);
    this.bytes += value.length;

    for (const [oldest, buffer] of this.entries) {
      if (this.bytes <= this.maxBytes) break;
      this.entries.delete(oldest);
      this.bytes -= buffer.length;
    }
  }

  get size(): number {
    return this.bytes;
  }
}
