import { db } from '@/lib/db';
import { resolveBlurredPhotoIndices } from '@/lib/photo-privacy';

const PHOTO_OWNER = /^uploads\/([\w-]+)\/(photos|avatars)\//;

function parsePhotos(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((photo): photo is string => typeof photo === 'string');
}

/**
 * Whether `/img` must serve a blurred variant of this key to `viewerId`.
 * Main photos and avatars stay visible; locked gallery photos stay locked until
 * the viewer is the owner or an accepted match.
 */
export async function shouldBlurPhoto(key: string, viewerId: string | null): Promise<boolean> {
  const owner = PHOTO_OWNER.exec(key);
  if (!owner) return false;

  const ownerId = owner[1]!;
  if (owner[2] === 'avatars' || viewerId === ownerId) return false;

  const profile = await db.profile.findUnique({
    where: { userId: ownerId },
    select: { photos: true, blurredPhotoIndices: true, photoBlurUntilMatch: true },
  });
  if (!profile) return false;

  const photos = parsePhotos(profile.photos);
  const index = photos.indexOf(key);
  if (index < 0) return false;

  const blurred = resolveBlurredPhotoIndices(
    photos.length,
    profile.blurredPhotoIndices,
    profile.photoBlurUntilMatch,
  );
  if (!blurred.includes(index)) return false;

  if (!viewerId) return true;

  const [userAId, userBId] = viewerId < ownerId ? [viewerId, ownerId] : [ownerId, viewerId];
  const match = await db.match.findUnique({
    where: { userAId_userBId: { userAId, userBId } },
    select: { status: true },
  });
  return match?.status !== 'ACCEPTED';
}
