import { DeleteObjectCommand, DeleteObjectsCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { logger } from '@/lib/logger';
import { getS3Client, S3_BUCKET } from '@/lib/s3';

/** Without a bucket and credentials (local development, mock uploads) nothing was ever stored. */
function storageConfigured(): boolean {
  return Boolean(S3_BUCKET && process.env.AWS_ACCESS_KEY_ID);
}

export async function deleteObject(key: string): Promise<void> {
  if (!storageConfigured()) return;
  await getS3Client().send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: key }));
}

/**
 * Removes everything a person uploaded: profile photos, avatars and any selfie
 * that is still there. Throws if anything cannot be deleted, so an erasure never
 * reports success while their photos remain in the bucket.
 */
export async function deleteAllUserObjects(userId: string): Promise<number> {
  if (!storageConfigured()) return 0;

  const client = getS3Client();
  const prefix = `uploads/${userId}/`;
  let deleted = 0;
  let token: string | undefined;

  do {
    const page = await client.send(
      new ListObjectsV2Command({ Bucket: S3_BUCKET, Prefix: prefix, ContinuationToken: token }),
    );
    const keys = (page.Contents ?? []).flatMap((object) => (object.Key ? [{ Key: object.Key }] : []));
    if (keys.length > 0) {
      const result = await client.send(
        new DeleteObjectsCommand({ Bucket: S3_BUCKET, Delete: { Objects: keys, Quiet: true } }),
      );
      if (result.Errors?.length) {
        throw new Error(`Could not delete ${result.Errors.length} object(s) under ${prefix}`);
      }
      deleted += keys.length;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);

  logger.info({ userId, deleted }, 'user uploads deleted');
  return deleted;
}
