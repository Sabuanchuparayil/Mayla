export const dynamic = 'force-dynamic';

import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { requireCurrentUser } from '@/lib/auth/guard';
import { claimGuestPass } from '@/lib/tickets';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser(request);
    const { id } = await params;
    const ticket = await claimGuestPass(user.id, id);
    return apiSuccess({ ticket: { id: ticket.id, code: ticket.code, kind: ticket.kind } });
  } catch (error) {
    return handleApiError(error);
  }
}
