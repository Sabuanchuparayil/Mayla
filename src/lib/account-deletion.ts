import { db } from '@/lib/db';
import { connectMongoDB } from '@/lib/mongodb';
import { Message } from '@/models/message.model';
import { deleteAllUserObjects } from '@/lib/storage';

/**
 * Erases a person from every store that holds them, not just the database row.
 * The cascade on `users` removes their profile, swipes, matches, payments' links
 * and so on; the bucket (photos, selfies) and MongoDB (messages they sent) are
 * outside it, so they are cleared first. If either fails this throws and the
 * account is left intact, so the request can simply be retried.
 */
export async function eraseUserData(userId: string): Promise<{ objects: number; messages: number }> {
  const objects = await deleteAllUserObjects(userId);

  await connectMongoDB();
  const { deletedCount } = await Message.deleteMany({ senderId: userId });

  await db.user.delete({ where: { id: userId } });
  return { objects, messages: deletedCount ?? 0 };
}
