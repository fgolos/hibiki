import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// Keep object keys (not temporary URLs) in the database. Never return credentials.
export function audioStorage(env = process.env) {
  const { AWS_ENDPOINT_URL_S3: endpoint, AWS_REGION: region,
    AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey,
    HIBIKI_AUDIO_BUCKET: Bucket } = env;
  if (![endpoint, region, accessKeyId, secretAccessKey, Bucket].every(Boolean))
    throw new Error('Storage configuration missing');
  const client = new S3Client({
    endpoint, region, credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true, requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED'
  });
  return {
    async put(Key, Body, ContentType = 'audio/mpeg') {
      const url = await getSignedUrl(client, new PutObjectCommand({ Bucket, Key, ContentType }), { expiresIn: 300 });
      const response = await fetch(url, { method: 'PUT', body: Body, headers: { 'Content-Type': ContentType } });
      if (!response.ok) throw new Error('Audio upload failed: ' + response.status);
    },
    async url(Key, expiresIn = 3600) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn });
    }
  };
}
