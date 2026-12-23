export const dynamic = 'force-dynamic';

import { createHash } from 'node:crypto';
import { getSessionFromRequest } from '@/lib/auth/guard';
import { MAX_ORIGINAL_BYTES, renderVariant, VariantCache } from '@/lib/image-variants';
import { captureException } from '@/lib/monitoring';
import { shouldBlurPhoto } from '@/lib/photo-access';
import { PHOTO_VARIANTS, SERVABLE_KEY, type PhotoVariant } from '@/lib/photo-url';
import { getObjectBuffer, ObjectTooLargeError } from '@/lib/storage';

// A key is a random UUID and a stored object is never overwritten, so one URL
// is one image forever. That is what lets a CDN cache it for a year.
const IMMUTABLE = 'public, max-age=31536000, immutable';
const PRIVATE = 'private, no-store';

// Finished variants stay in memory for repeat views when no CDN is in front yet.
const cache = new VariantCache(48 * 1024 * 1024);

function plain(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': status === 404 ? 'public, max-age=60' : 'no-store' } });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ variant: string; key: string[] }> },
) {
  const { variant, key: segments } = await params;

  if (!Object.hasOwn(PHOTO_VARIANTS, variant)) return plain(404);
  const key = segments.join('/');
  // Photos and avatars only (never selfies), and no way to name a path outside them.
  if (!SERVABLE_KEY.test(key)) return plain(404);

  let viewerId: string | null = null;
  try {
    viewerId = (await getSessionFromRequest(request))?.sub ?? null;
  } catch {
    viewerId = null;
  }

  let blur = false;
  try {
    blur = await shouldBlurPhoto(key, viewerId);
  } catch (error) {
    captureException(error, { where: 'image privacy', key, variant });
    return plain(502);
  }

  const cacheKey = `${variant}:${blur ? 'blur:' : ''}${key}`;
  const cacheControl = blur ? PRIVATE : IMMUTABLE;
  let body = cache.get(cacheKey);

  if (!body) {
    try {
      const original = await getObjectBuffer(key, MAX_ORIGINAL_BYTES);
      if (!original) return plain(404);
      body = await renderVariant(original, variant as PhotoVariant, { blur });
      cache.set(cacheKey, body);
    } catch (error) {
      if (error instanceof ObjectTooLargeError) return plain(413);
      captureException(error, { where: 'image variant', key, variant });
      // An original sharp cannot decode (corrupt, or a format it lacks) is the
      // uploader's problem, not a server fault worth retrying.
      return plain(error instanceof Error && /Input (buffer|file)|unsupported image format|VipsJpeg|heif/i.test(error.message) ? 415 : 502);
    }
  }

  const etag = `"${createHash('sha1').update(body).digest('base64url')}"`;
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': cacheControl } });
  }

  return new Response(new Uint8Array(body), {
    headers: {
      'Content-Type': 'image/webp',
      'Content-Length': String(body.length),
      'Cache-Control': cacheControl,
      ETag: etag,
    },
  });
}
