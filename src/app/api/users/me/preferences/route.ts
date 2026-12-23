export const dynamic = 'force-dynamic';

import { handleApiError, AppError, ErrorCodes } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireCurrentUser } from '@/lib/auth/guard';
import { preferencesUpdateSchema } from '@/lib/validators/profile';
import {
  countLanguageMatches,
  getUserPreferences,
  LANGUAGE_FILTER_MIN_PROFILES,
  parsePreferences,
  upsertUserPreferences,
  canFilterByGoals,
  maxGoalFiltersForTier,
} from '@/lib/preferences';
import { getUserTier } from '@/lib/subscription';

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const prefs = await getUserPreferences(user.id);
    const tier = await getUserTier(user.id);
    return apiSuccess({
      preferences: prefs,
      tier,
      canFilterGoals: canFilterByGoals(tier),
      maxGoalFilters: maxGoalFiltersForTier(tier),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const tier = await getUserTier(user.id);
    const body = parseBody(preferencesUpdateSchema, await request.json());

    if (body.relationshipGoals && body.relationshipGoals.length > 0) {
      if (!canFilterByGoals(tier)) {
        throw new AppError(
          ErrorCodes.FORBIDDEN,
          'Upgrade to Gold to filter by relationship goal',
          403,
        );
      }
      const max = maxGoalFiltersForTier(tier);
      if (body.relationshipGoals.length > max) {
        throw new AppError(
          ErrorCodes.VALIDATION_ERROR,
          `Your plan allows filtering by up to ${max} goal(s)`,
          422,
        );
      }
    }

    const prefs = await upsertUserPreferences(user.id, body);

    // A language dealbreaker can quietly empty the feed in a small city; say so
    // at the moment it is switched on rather than leave the deck looking dead.
    const saved = parsePreferences(prefs);
    let languageWarning: { matching: number } | null = null;
    if (saved.dealbreakers.language === '1' && saved.languages.length > 0) {
      const matching = await countLanguageMatches(user.id, saved.languages, saved.genderPref);
      if (matching < LANGUAGE_FILTER_MIN_PROFILES) languageWarning = { matching };
    }

    return apiSuccess({ preferences: prefs, languageWarning });
  } catch (error) {
    return handleApiError(error);
  }
}
