export const dynamic = 'force-dynamic';

import { handleApiError, AppError, ErrorCodes } from '@/lib/api/errors';
import { apiSuccess, toSafeUser } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireCurrentUser } from '@/lib/auth/guard';
import { createAuditLog, AuditActions } from '@/lib/auth/audit';
import { getClientIp } from '@/lib/rate-limit';
import { updateProfileSchema, onboardingSchema } from '@/lib/validators/auth';
import { onboardingProfileSchema } from '@/lib/validators/profile';
import { clearAuthCookies, getRefreshTokenFromCookies } from '@/lib/auth/cookies';
import { revokeRefreshToken } from '@/lib/auth/session';
import { verifyRefreshToken } from '@/lib/auth/jwt';
import { applyReferralCode } from '@/lib/referral';
import {
  evaluateCityGate,
  isCityGatedGender,
  lockCityGate,
  minVerifiedWomenPerCity,
  type CityGateResult,
} from '@/lib/city-gate';
import { admitUsers, admitWaitlistedMenInUserCity, type AdmissionContext } from '@/lib/admission';
import { track } from '@/lib/analytics';
import { eraseUserData } from '@/lib/account-deletion';
import { db } from '@/lib/db';

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    return apiSuccess({ user });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const currentUser = await requireCurrentUser(request);
    const body = parseBody(updateProfileSchema, await request.json());

    const user = await db.user.update({
      where: { id: currentUser.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.avatarUrl !== undefined ? { avatarUrl: body.avatarUrl } : {}),
        ...(body.shareNameInInvites !== undefined
          ? { shareNameInInvites: body.shareNameInInvites }
          : {}),
      },
    });

    await createAuditLog({
      userId: user.id,
      action: AuditActions.PROFILE_UPDATE,
      resource: 'users/me',
      ip: getClientIp(request),
      userAgent: request.headers.get('user-agent') ?? undefined,
    });

    return apiSuccess({ user: toSafeUser(user) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const currentUser = await requireCurrentUser(request);
    const raw = await request.json();

    // One context for both onboarding payloads, so the audit row stays identical
    // whichever shape reaches admission.
    const admissionContext: AdmissionContext = {
      origin: 'onboarding',
      ip: getClientIp(request),
      userAgent: request.headers.get('user-agent') ?? undefined,
    };

    // Support legacy single-name onboarding
    const legacy = onboardingSchema.safeParse(raw);
    if (legacy.success && !raw.birthDate && !raw.relationshipGoal) {
      // This payload carries no gender or city, so the city gate cannot judge it
      // and would be a way around it. With the gate on, the full form is required.
      if (minVerifiedWomenPerCity() > 0) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          'Complete your profile, including your city, to continue',
          422,
        );
      }
      const body = legacy.data;
      const user = await db.user.update({
        where: { id: currentUser.id },
        data: {
          name: body.name,
          avatarUrl: body.avatarUrl ?? null,
          onboardingCompleted: true,
        },
      });

      await db.profile.upsert({
        where: { userId: user.id },
        create: { userId: user.id, displayName: body.name },
        update: { displayName: body.name },
      });

      // The same steps a full finish takes; this payload has no gender, so it
      // cannot say who this person should be shown.
      await admitUsers([{ userId: user.id }], admissionContext);

      return apiSuccess({ user: toSafeUser(user) });
    }

    const body = parseBody(onboardingProfileSchema, raw);

    // Anyone who is not a woman is only admitted to a city once it has enough
    // verified women. The gate is off unless CITY_GATE_MIN_WOMEN is set.
    if (minVerifiedWomenPerCity() > 0 && isCityGatedGender(body.gender) && !body.city?.trim()) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Choose your city so we can keep the local balance right',
        422,
        { field: 'city' },
      );
    }

    const user = await db.user.update({
      where: { id: currentUser.id },
      data: {
        name: body.name,
        avatarUrl: body.avatarUrl ?? null,
      },
    });

    await db.profile.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        displayName: body.name,
        birthDate: new Date(body.birthDate),
        gender: body.gender,
        nationality: body.nationality ?? null,
        languages: body.languages ?? [],
        education: body.education ?? null,
        jobTitle: body.jobTitle ?? null,
        industry: body.industry ?? null,
        relationshipGoal: body.relationshipGoal,
        lifestyle: body.lifestyle ?? [],
        interests: body.interests ?? [],
        personalityPrompts: body.personalityPrompts ?? [],
        photos: body.photos,
        smoking: body.smoking ?? null,
        drinking: body.drinking ?? null,
        exercise: body.exercise ?? null,
        height: body.height ?? null,
        city: body.city ?? null,
        country: body.country ?? 'AE',
      },
      // Only what was sent: the short signup form must not erase answers a
      // returning (e.g. waitlisted) person already gave through the long one.
      update: {
        displayName: body.name,
        birthDate: new Date(body.birthDate),
        gender: body.gender,
        relationshipGoal: body.relationshipGoal,
        photos: body.photos,
        ...(body.nationality !== undefined ? { nationality: body.nationality } : {}),
        ...(body.languages !== undefined ? { languages: body.languages } : {}),
        ...(body.education !== undefined ? { education: body.education } : {}),
        ...(body.jobTitle !== undefined ? { jobTitle: body.jobTitle } : {}),
        ...(body.industry !== undefined ? { industry: body.industry } : {}),
        ...(body.lifestyle !== undefined ? { lifestyle: body.lifestyle } : {}),
        ...(body.interests !== undefined ? { interests: body.interests } : {}),
        ...(body.personalityPrompts !== undefined ? { personalityPrompts: body.personalityPrompts } : {}),
        ...(body.smoking !== undefined ? { smoking: body.smoking } : {}),
        ...(body.drinking !== undefined ? { drinking: body.drinking } : {}),
        ...(body.exercise !== undefined ? { exercise: body.exercise } : {}),
        ...(body.height !== undefined ? { height: body.height } : {}),
        ...(body.city !== undefined ? { city: body.city } : {}),
        ...(body.country !== undefined ? { country: body.country } : {}),
      },
    });

    // Someone already in the app is never sent back to the queue — not by
    // re-submitting the form, not by the threshold being raised later.
    // Seat checks and admission share a city lock so two people cannot both
    // take the last place.
    const cityGate: CityGateResult = await db.$transaction(async (tx) => {
      const fresh = await tx.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { onboardingCompleted: true },
      });
      if (fresh.onboardingCompleted) return { allowed: true };

      const gated = minVerifiedWomenPerCity() > 0 && isCityGatedGender(body.gender);
      if (gated && body.city?.trim()) await lockCityGate(tx, body.city);

      const result = await evaluateCityGate(body.city, body.gender, user.id, tx);
      if (!result.allowed) {
        await tx.user.update({
          where: { id: user.id },
          data: { onboardingCompleted: false },
        });
        return result;
      }

      await tx.user.update({
        where: { id: user.id },
        data: { onboardingCompleted: true },
      });
      await tx.waitlistEntry.deleteMany({ where: { userId: user.id } });
      return result;
    });

    if (!cityGate.allowed) {
      // The profile is saved so nothing is lost; the user just stays out of
      // discovery until the city's ratio supports another man.
      await db.waitlistEntry.upsert({
        where: { userId: user.id },
        create: { userId: user.id, city: cityGate.city, gender: body.gender },
        update: { city: cityGate.city },
      });

      // The invite code is given once, with the form. Record it now so a man the
      // sweep lets in later still counts for whoever invited him.
      if (body.referralCode) {
        try {
          await applyReferralCode(user.id, body.referralCode);
        } catch {
          // An invalid or already-used code is ignored, as it is on admission.
        }
      }

      track(user.id, 'waitlisted', { city: cityGate.city, position: cityGate.position, referralCode: body.referralCode });
      const waitlisted = await db.user.findUniqueOrThrow({ where: { id: user.id } });
      return apiSuccess({ user: toSafeUser(waitlisted), waitlist: cityGate }, { status: 202 });
    }

    // The same steps a swept-in man gets, so finishing the form and being let
    // in by the queue cannot drift apart on what admission means.
    await admitUsers(
      [
        {
          userId: user.id,
          gender: body.gender,
          referralCode: body.referralCode,
          squadCode: body.squadCode,
        },
      ],
      admissionContext,
    );

    // A woman finishing onboarding can open her city for the men waiting there,
    // so admit them now instead of waiting for each to submit again.
    if (body.gender === 'FEMALE') {
      await admitWaitlistedMenInUserCity(user.id);
    }

    const admitted = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    return apiSuccess({ user: toSafeUser(admitted) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const user = await requireCurrentUser(request);

    const refreshToken = await getRefreshTokenFromCookies();
    if (refreshToken) {
      try {
        const payload = await verifyRefreshToken(refreshToken);
        if (payload.jti) await revokeRefreshToken(payload.jti);
      } catch {
        // continue
      }
    }

    await eraseUserData(user.id);
    await clearAuthCookies();

    return apiSuccess({ deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
