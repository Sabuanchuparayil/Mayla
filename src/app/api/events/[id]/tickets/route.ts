export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireCurrentUser } from '@/lib/auth/guard';
import { startTicketCheckout } from '@/lib/tickets';

const schema = z.object({ quantity: z.number().int().min(1).max(4).default(1) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser(request);
    const { id } = await params;
    const body = parseBody(schema, await request.json().catch(() => ({})));
    return apiSuccess(await startTicketCheckout(user.id, user.email, id, body.quantity));
  } catch (error) {
    return handleApiError(error);
  }
}
