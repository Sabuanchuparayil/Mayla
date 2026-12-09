export const dynamic = 'force-dynamic';

import { handleApiError, AppError, ErrorCodes } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireCurrentUser } from '@/lib/auth/guard';
import { track } from '@/lib/analytics';
import { db } from '@/lib/db';
import { verifySelfie } from '@/lib/verification';
import { completeReferralForUser } from '@/lib/referral';
import { admitWaitlistedMenInUserCity } from '@/lib/admission';

export async function POST(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const body = (await request.json()) as { imageKey?: string };

    if (!body.imageKey) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'imageKey is required', 400);
    }

    if (!body.imageKey.startsWith(`uploads/${user.id}/`)) {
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

    const result = await verifySelfie(body.imageKey, ownPhotoKeys);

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
