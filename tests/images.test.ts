import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/img/[variant]/[...key]/route';
import { db } from '@/lib/db';
import { VariantCache } from '@/lib/image-variants';
import { isStoredPhotoKey, photoUrl } from '@/lib/photo-url';
import { cleanup, makeUser, tokenFor } from './helpers';

const store = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), reads: 0, tooLarge: new Set<string>() }));

vi.mock('@/lib/storage', () => {
  class ObjectTooLargeError extends Error {}
  return {
    ObjectTooLargeError,
    getObjectBuffer: async (key: string) => {
      store.reads += 1;
      if (store.tooLarge.has(key)) throw new ObjectTooLargeError(key);
      return store.objects.get(key) ?? null;
    },
  };
});

// Every test gets its own photo: the route keeps finished variants in memory
// (by design), so a shared key would let one test's image answer for another.
let sequence = 0;
let KEY = '';
beforeEach(() => {
  sequence += 1;
  KEY = `uploads/user123/photos/3f9a1c2e-0b1d-4c8e-9a77-${String(sequence).padStart(12, '0')}.jpg`;
});

async function jpeg(width: number, height: number, options: { exif?: boolean } = {}) {
  let image = sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 120 } } }).jpeg();
  if (options.exif) image = image.withExif({ IFD0: { Copyright: 'someone', ImageDescription: 'GPS-ish metadata' } });
  return image.toBuffer();
}

const get = (variant: string, key: string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://localhost/img/${variant}/${key}`, { headers }), {
    params: Promise.resolve({ variant, key: key.split('/') }),
  });

beforeEach(() => {
  store.objects.clear();
  store.tooLarge.clear();
  store.reads = 0;
});

describe('photo URLs', () => {
  it('turns a stored key into a path a CDN can cache as it stands', () => {
    expect(photoUrl(KEY, 'card')).toBe(`/img/card/${KEY}`);
    expect(photoUrl(KEY, 'thumb')).not.toContain('?');
  });

  it('builds against the CDN origin when one is configured', () => {
    process.env.NEXT_PUBLIC_IMAGE_BASE = 'https://cdn.example.com/';
    try {
      expect(photoUrl(KEY, 'full')).toBe(`https://cdn.example.com/img/full/${KEY}`);
    } finally {
      delete process.env.NEXT_PUBLIC_IMAGE_BASE;
    }
  });

  it('leaves external and local-preview images alone', () => {
    for (const url of ['https://images.example.com/a.jpg', 'blob:http://localhost/abc', 'data:image/png;base64,AAAA']) {
      expect(photoUrl(url, 'card')).toBe(url);
    }
  });

  it('never treats a selfie or a path trick as a servable photo', () => {
    expect(isStoredPhotoKey('uploads/user123/selfies/abc.jpg')).toBe(false);
    expect(isStoredPhotoKey('uploads/user123/photos/../selfies/abc.jpg')).toBe(false);
    expect(isStoredPhotoKey('uploads/user123/photos/abc.exe')).toBe(false);
    expect(isStoredPhotoKey(KEY)).toBe(true);
  });
});

describe('the image route', () => {
  it.each([
    ['thumb', 240, 240],
    ['card', 800, 533],
    ['full', 1600, 1067],
  ])('serves the %s variant as WebP at %ix%i, cacheable for good', async (variant, width, height) => {
    store.objects.set(KEY, await jpeg(3000, 2000));
    const res = await get(variant, KEY);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([width, height]);
  });

  it('is far smaller than the original', async () => {
    // Random pixels do not compress, so the original is large the way a real photo is.
    const original = await sharp(randomBytes(3000 * 2000 * 3), { raw: { width: 3000, height: 2000, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
    store.objects.set(KEY, original);
    const card = Buffer.from(await (await get('card', KEY)).arrayBuffer());
    expect(card.length).toBeLessThan(original.length / 4);
  });

  it('never enlarges a small image', async () => {
    store.objects.set(KEY, await jpeg(300, 200));
    const meta = await sharp(Buffer.from(await (await get('full', KEY)).arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([300, 200]);
  });

  it('strips metadata such as GPS from what it serves', async () => {
    const original = await jpeg(1000, 800, { exif: true });
    expect((await sharp(original).metadata()).exif).toBeDefined();
    store.objects.set(KEY, original);

    const meta = await sharp(Buffer.from(await (await get('card', KEY)).arrayBuffer())).metadata();
    expect(meta.exif).toBeUndefined();
  });

  it('applies the camera orientation before dropping it', async () => {
    // Stored sideways with an EXIF "rotate 90" flag: 400 wide, 200 tall on disk.
    const sideways = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#888' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    store.objects.set(KEY, sideways);
    const meta = await sharp(Buffer.from(await (await get('full', KEY)).arrayBuffer())).metadata();
    expect([meta.width, meta.height]).toEqual([200, 400]);
  });

  it('answers a repeat request with 304 when the browser already has it', async () => {
    store.objects.set(KEY, await jpeg(1200, 900));
    const first = await get('thumb', KEY);
    const again = await get('thumb', KEY, { 'if-none-match': first.headers.get('etag')! });
    expect(again.status).toBe(304);
  });

  it('reads the original once for repeated views', async () => {
    store.objects.set(KEY, await jpeg(1200, 900));
    await get('card', KEY);
    await get('card', KEY);
    expect(store.reads).toBe(1);
  });

  it.each([
    ['an unknown variant', 'huge', KEY],
    ['a selfie', 'card', 'uploads/user123/selfies/3f9a1c2e-0b1d.jpg'],
    ['a path outside photos', 'card', 'uploads/user123/photos/../../etc/passwd.jpg'],
    ['something that is not an image key', 'card', 'config/secrets.json'],
  ])('refuses %s', async (_label, variant, key) => {
    store.objects.set(key, await jpeg(500, 500));
    expect((await get(variant, key)).status).toBe(404);
    expect(store.reads).toBe(0);
  });

  it('says 404 for a photo that is not there', async () => {
    expect((await get('card', 'uploads/user123/photos/00000000-0000-0000-0000-000000000000.jpg')).status).toBe(404);
  });

  it('refuses an original over the size limit, and one that is not an image', async () => {
    const huge = KEY.replace('3f9a1c2e', 'aaaaaaaa');
    store.tooLarge.add(huge);
    expect((await get('card', huge)).status).toBe(413);

    const junk = KEY.replace('3f9a1c2e', 'bbbbbbbb');
    store.objects.set(junk, Buffer.from('definitely not a jpeg'));
    expect((await get('card', junk)).status).toBe(415);
  });
});

describe('the in-memory variant cache', () => {
  it('evicts the least recently used entries once over its budget', () => {
    const cache = new VariantCache(100);
    cache.set('a', Buffer.alloc(40));
    cache.set('b', Buffer.alloc(40));
    cache.get('a'); // a is now more recent than b
    cache.set('c', Buffer.alloc(40));

    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
    expect(cache.size).toBeLessThanOrEqual(100);
  });

  it('does not keep a single entry bigger than its budget', () => {
    const cache = new VariantCache(10);
    cache.set('big', Buffer.alloc(50));
    expect(cache.get('big')).toBeUndefined();
  });
});

describe('photo privacy on /img', () => {
  afterAll(cleanup);

  it('serves a blurred locked photo unless the viewer is the owner or a match', async () => {
    const owner = await makeUser({ gender: 'FEMALE' });
    const stranger = await makeUser({ gender: 'MALE' });
    const main = `uploads/${owner.id}/photos/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg`;
    const locked = `uploads/${owner.id}/photos/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.jpg`;
    await db.profile.update({
      where: { userId: owner.id },
      data: { photos: [main, locked], photoBlurUntilMatch: true },
    });
    const patterned = await sharp(randomBytes(640 * 480 * 3), {
      raw: { width: 640, height: 480, channels: 3 },
    })
      .jpeg()
      .toBuffer();
    store.objects.set(main, patterned);
    store.objects.set(locked, patterned);

    const ownerRes = await get('card', locked, { authorization: `Bearer ${await tokenFor(owner)}` });
    const hiddenRes = await get('card', locked);
    const strangerRes = await get('card', locked, { authorization: `Bearer ${await tokenFor(stranger)}` });
    expect(ownerRes.status).toBe(200);
    expect(hiddenRes.status).toBe(200);
    expect(strangerRes.status).toBe(200);
    expect(hiddenRes.headers.get('cache-control')).toBe('private, no-store');
    const clear = Buffer.from(await ownerRes.arrayBuffer());
    const hidden = Buffer.from(await hiddenRes.arrayBuffer());
    const strangerView = Buffer.from(await strangerRes.arrayBuffer());
    expect(hidden.equals(clear)).toBe(false);
    expect(strangerView.equals(hidden)).toBe(true);

    const [userAId, userBId] = [owner.id, stranger.id].sort();
    await db.match.create({ data: { userAId: userAId!, userBId: userBId!, status: 'ACCEPTED' } });
    const matched = Buffer.from(
      await (await get('card', locked, { authorization: `Bearer ${await tokenFor(stranger)}` })).arrayBuffer(),
    );
    expect(matched.equals(clear)).toBe(true);
  });
});
