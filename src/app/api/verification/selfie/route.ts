export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { handleApiError, AppError, ErrorCodes } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireCurrentUser } from '@/lib/auth/guard';
import { track } from '@/lib/analytics';
import { db } from '@/lib/db';
import { verifySelfie } from '@/lib/verification';
import { deleteObject } from '@/lib/storage';
import { captureException } from '@/lib/monitoring';
import { completeReferralForUser } from '@/lib/referral';
import { admitWaitlistedMenInUserCity } from '@/lib/admission';

const selfieSchema = z.object({
  imageKey: z
    .string()
    .regex(
      /^uploads\/[\w-]+\/selfies\/[\w-]+\.(?:jpe?g|png|webp|gif|heic|heif)$/i,
      'Invalid image key',
    ),
});

export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const body = parseBody(selfieSchema, await request.json());

    if (!body.imageKey.startsWith(`uploads/${user.id}/selfies/`)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'Invalid image key', 403);
    }

    // Only photos this person uploaded count as the face to match against.
    const profile = await db.profile.findUnique({
      where: { userId: user.id },
      select: { photos: true },
    });
    const ownPhotoKeys = (Array.isArray(profile?.photos) ? profile.photos : []).filter(
      (photo): photo is string =>
        typeof photo === 'string' && photo.startsWith(`uploads/${user.id}/`),
    );

    let result;
    try {
      result = await verifySelfie(body.imageKey, ownPhotoKeys);
    } finally {
      // The selfie exists only to be compared. Keep the outcome, not the face:
      // it is deleted as soon as the check has run, whatever the result. (A
      // bucket lifecycle rule on selfies/ is the backstop if this call fails.)
      await deleteObject(body.imageKey).catch((error) =>
        captureException(error, { where: 'selfie deletion', userId: user.id }),
      );
    }

    if (result.verified) {
      await db.user.update({
        where: { id: user.id },
        data: { verified: true },
      });

      track(user.id, 'verified', { mock: result.mock });

      // An invite only counts once the invited person is verified — not when they
      // finish typing their profile, which is free to fake.
      try {
        await completeReferralForUser(user.id);
      } catch {
        // Rewards are best-effort; a verification that already passed must stand.
      }

      // A newly verified woman can complete her city's balance, which lets the
      // men waiting there in without them resubmitting.
      await admitWaitlistedMenInUserCity(user.id);
    }

    return apiSuccess({ ...result });
  } catch (error) {
    return handleApiError(error);
  }
}
