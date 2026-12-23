import {
  CompareFacesCommand,
  type CompareFacesCommandOutput,
} from '@aws-sdk/client-rekognition';
import { AppError, ErrorCodes } from '@/lib/api/errors';
import { rekognitionClient } from '@/lib/s3';

const SIMILARITY_THRESHOLD = 90;

function isMockMode(): boolean {
  // Production never mock-verifies, even if a cwd `.env` is loaded after boot.
  if (process.env.NODE_ENV === 'production') return false;
  return process.env.MOCK_VERIFICATION !== 'false';
}

export type VerificationResult = {
  verified: boolean;
  confidence: number;
  mock: boolean;
};

/**
 * Compares a live selfie with the person's own profile photos; one clear match
 * is enough. The selfie is never compared with itself — that would pass for
 * anyone — so with no photo to compare against there is nothing to verify.
 *
 * This is a face match, not a liveness check: it shows the selfie and the
 * photos are the same face, not that a camera captured the selfie just now.
 */
export async function verifySelfie(
  selfieKey: string,
  profilePhotoKeys: string[],
): Promise<VerificationResult> {
  if (isMockMode()) {
    return { verified: true, confidence: 99.9, mock: true };
  }

  if (profilePhotoKeys.length === 0) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      'Add a profile photo first so we have something to match your selfie to',
      422,
    );
  }

  let best = 0;
  for (const photoKey of profilePhotoKeys.slice(0, 6)) {
    const command = new CompareFacesCommand({
      SourceImage: { S3Object: { Bucket: process.env.AWS_S3_BUCKET ?? '', Name: selfieKey } },
      TargetImage: { S3Object: { Bucket: process.env.AWS_S3_BUCKET ?? '', Name: photoKey } },
      SimilarityThreshold: SIMILARITY_THRESHOLD,
    });
    const result: CompareFacesCommandOutput = await rekognitionClient.send(command);
    best = Math.max(best, result.FaceMatches?.[0]?.Similarity ?? 0);
    if (best >= SIMILARITY_THRESHOLD) break;
  }

  return { verified: best >= SIMILARITY_THRESHOLD, confidence: best, mock: false };
}
