import 'server-only';
import { createHash } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { cloudflyVideoClient, cloudflyVideoSettings, type ObjectVideoRef } from './cloudfly-videos';

// Private, reproducible derivatives only. Neither the record nor its Telegram
// file_id points at this temporary key. Never accept a key supplied by a client.
const prefix = 'himoto/telegram-video/480-v1/';
const ttl = 24 * 60 * 60_000;
const cacheKey = (ref: ObjectVideoRef) => prefix + createHash('sha256')
  .update(JSON.stringify([ref.object_bucket, ref.object_key, ref.object_etag])).digest('hex') + '.mp4';
export const compactVideoEnabled = () => process.env.HIMOTO_TELEGRAM_VIDEO_COPY !== '0';
export const worthwhileVideo = (bytes: number) => bytes > 1024 * 1024;
export const smallerVideo = (bytes: number, sourceBytes: number) =>
  bytes > 0 && bytes <= 12 * 1024 * 1024 && bytes <= sourceBytes * 0.85;

export async function preparedVideoUrl(ref: ObjectVideoRef, sourceBytes: number) {
  if (!compactVideoEnabled() || !worthwhileVideo(sourceBytes) || ref.object_bucket !== cloudflyVideoSettings().bucket) return null;
  const client = cloudflyVideoClient(), Bucket = ref.object_bucket, Key = cacheKey(ref);
  const result = await client.send(new HeadObjectCommand({ Bucket, Key }), { abortSignal: AbortSignal.timeout(1500) });
  const size = result.ContentLength;
  if (!size || !smallerVideo(size, sourceBytes) || result.ContentType !== 'video/mp4' ||
      result.Metadata?.sourcebytes !== String(sourceBytes) || !result.LastModified ||
      Date.now() - result.LastModified.getTime() >= ttl - 300_000) return null;
  const url = await getSignedUrl(client, new GetObjectCommand({
    Bucket, Key, ResponseContentType: 'video/mp4', ResponseCacheControl: 'private, no-store',
    ResponseContentDisposition: 'inline; filename="video-himoto.mp4"',
  }), { expiresIn: 300 });
  return { url, size };
}

export async function storeTelegramVideo(ref: ObjectVideoRef, sourceBytes: number, data: Buffer) {
  if (!smallerVideo(data.length, sourceBytes) || ref.object_bucket !== cloudflyVideoSettings().bucket) return false;
  await cloudflyVideoClient().send(new PutObjectCommand({
    Bucket: ref.object_bucket, Key: cacheKey(ref), Body: data, ACL: 'private',
    ContentType: 'video/mp4', CacheControl: 'private, no-store', ContentLength: data.length,
    ContentMD5: createHash('md5').update(data).digest('base64'),
    Metadata: { sourcebytes: String(sourceBytes) },
  }), { abortSignal: AbortSignal.timeout(25_000) });
  return true;
}

// Sweep on subsequent background preparations, outside the delivery path.
// Only objects in this dedicated namespace can ever be removed.
export async function pruneTelegramVideos() {
  const client = cloudflyVideoClient(), Bucket = cloudflyVideoSettings().bucket;
  const abortSignal = AbortSignal.timeout(10_000);
  const list = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix, MaxKeys: 1000 }), { abortSignal });
  const cutoff = Date.now() - ttl;
  const old = (list.Contents || []).filter(item => item.Key?.startsWith(prefix) &&
    /^[a-f0-9]{64}\.mp4$/.test(item.Key.slice(prefix.length)) && item.LastModified && item.LastModified.getTime() < cutoff);
  for (const item of old.slice(0, 20)) {
    await client.send(new DeleteObjectCommand({ Bucket, Key: item.Key }), { abortSignal });
  }
}
