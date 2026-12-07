export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { handleApiError } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { parseBody } from '@/lib/api/validate';
import { requireAdmin } from '@/lib/auth/guard';
import { checkInTicket } from '@/lib/tickets';

const schema = z.object({ code: z.string().min(8).max(64) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin(request);
    const { id } = await params;
    const body = parseBody(schema, await request.json());
    return apiSuccess(await checkInTicket(id, body.code));
  } catch (error) {
    return handleApiError(error);
  }
}
