import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const STORAGE_LIMITS=Object.freeze({requestTimeoutMs:15000});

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
    async put(Key, Body, ContentType = 'audio/mpeg',{timeoutMs=STORAGE_LIMITS.requestTimeoutMs,signal}={}) {
      const url = await getSignedUrl(client, new PutObjectCommand({ Bucket, Key, ContentType }), { expiresIn: 300 });
      const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs);
      const response = await fetch(url, { method: 'PUT', body: Body, headers: { 'Content-Type': ContentType },signal:requestSignal });
      if (!response.ok) throw new Error('Audio upload failed: ' + response.status);
    },
    async url(Key, expiresIn = 3600) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn });
    },
    async get(Key,{timeoutMs=STORAGE_LIMITS.requestTimeoutMs,signal}={}) {
      const url = await getSignedUrl(client, new GetObjectCommand({ Bucket, Key }), { expiresIn: 300 });
      const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs);
      const response = await fetch(url,{signal:requestSignal});
      if (!response.ok) throw new Error('Audio download failed: ' + response.status);
      return new Uint8Array(await response.arrayBuffer());
    },
    async delete(Key,{timeoutMs=STORAGE_LIMITS.requestTimeoutMs,signal}={}) {
      const url = await getSignedUrl(client, new DeleteObjectCommand({ Bucket, Key }), { expiresIn: 300 });
      const requestSignal=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs);
      const response = await fetch(url, { method: 'DELETE',signal:requestSignal });
      if (!response.ok) throw new Error('Temporary audio cleanup failed: ' + response.status);
    }
  };
}
