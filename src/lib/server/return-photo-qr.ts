import sharp from 'sharp';
import jsQR from 'jsqr';
import type { PoolClient } from 'pg';
import { parseRefundQr } from '@/lib/management/refund-qr';
import { parsePhotoTarget, RecordPhotoError } from './record-photos';
import { boundedObjectBytes, readObjectMedia } from './object-media';
import { readCloudinaryPhoto } from './cloudinary-photos';

// Classify only opted-in vehicle photos. Never return bank details or run OCR here.
export async function isRefundPhoto(bytes: Buffer) {
  const {data,info} = await sharp(bytes,{limitInputPixels: 20000000}).rotate()
    .resize({width: 960,height: 960,fit:'inside',withoutEnlargement:true})
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const qr = jsQR(new Uint8ClampedArray(data.buffer,data.byteOffset,data.byteLength),
    info.width,info.height,{inversionAttempts:'attemptBoth'});
  return Boolean(qr && parseRefundQr(qr.data)?.recipient_account);
}

/** Read an already-saved contract photo slot server-side so QR/OCR avoids re-uploading bytes over cellular. */
export async function readSavedContractPhotoForQr(
  db: Pick<PoolClient, 'query'>,
  orderId: number,
  rawSlot: string,
): Promise<{ mimeType: string; data: Buffer }> {
  const target = parsePhotoTarget('contracts', String(orderId), rawSlot);
  const slot = target.slot!;
  if (/-video-[1-3]$/.test(slot)) throw new RecordPhotoError('Chỉ đọc QR từ ảnh đã lưu.');
  const row = (await db.query(
    `SELECT mime_type, data, object_bucket, object_key, object_etag,
            cloudinary_public_id, cloudinary_cloud_name, cloudinary_version
     FROM himoto.management_record_photos
     WHERE entity_type='contracts' AND entity_id=$1 AND slot=$2`,
    [orderId, slot],
  )).rows[0];
  if (!row) throw new RecordPhotoError('Không tìm thấy ảnh QR đã lưu trong hợp đồng.', 404);
  const mimeType = String(row.mime_type || 'image/jpeg');
  if (!mimeType.startsWith('image/')) throw new RecordPhotoError('Tệp đã lưu không phải ảnh.');
  if (row.object_key && row.object_bucket && row.object_etag) {
    const res = await readObjectMedia(
      { object_bucket: row.object_bucket, object_key: row.object_key, object_etag: row.object_etag },
      mimeType,
    );
    return { mimeType, data: await boundedObjectBytes(res.body!, 2 * 1024 * 1024) };
  }
  if (row.cloudinary_public_id && row.cloudinary_cloud_name) {
    const res = await readCloudinaryPhoto({
      cloudinary_public_id: row.cloudinary_public_id,
      cloudinary_cloud_name: row.cloudinary_cloud_name,
      cloudinary_version: Number(row.cloudinary_version),
      mime_type: mimeType,
    });
    return { mimeType, data: Buffer.from(await res.arrayBuffer()) };
  }
  if (Buffer.isBuffer(row.data) && row.data.length) return { mimeType, data: row.data };
  throw new RecordPhotoError('Chưa đọc được nội dung ảnh QR đã lưu.', 404);
}
