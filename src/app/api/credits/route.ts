export const dynamic = 'force-dynamic';

import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireCurrentUser } from '@/lib/auth/guard';
import { getBalances } from '@/lib/credits';
import { getUserTier } from '@/lib/subscription';
import { freeNotesPerDay } from '@/lib/notes';

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const [balances, tier] = await Promise.all([getBalances(user.id), getUserTier(user.id)]);
    return apiSuccess({ balances, freeNotesPerDay: freeNotesPerDay(tier) });
  } catch (error) {
    return handleApiError(error);
  }
}
