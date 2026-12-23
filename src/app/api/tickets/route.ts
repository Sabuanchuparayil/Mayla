export const dynamic = 'force-dynamic';

import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireCurrentUser } from '@/lib/auth/guard';
import { listMyTickets } from '@/lib/tickets';

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    return apiSuccess({ tickets: await listMyTickets(user.id) });
  } catch (error) {
    return handleApiError(error);
  }
}
