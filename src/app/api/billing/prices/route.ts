export const dynamic = 'force-dynamic';

import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireCurrentUser } from '@/lib/auth/guard';
import { marketForUser } from '@/lib/payments';
import { priceBook } from '@/lib/pricing';

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    return apiSuccess(await priceBook(await marketForUser(user.id)));
  } catch (error) {
    return handleApiError(error);
  }
}
