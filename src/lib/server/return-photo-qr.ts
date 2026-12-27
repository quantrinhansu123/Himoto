import sharp from 'sharp';
import jsQR from 'jsqr';
import { parseRefundQr } from '@/lib/management/refund-qr';

// Classify only opted-in vehicle photos. Never return bank details or run OCR here.
export async function isRefundPhoto(bytes: Buffer) {
  const {data,info} = await sharp(bytes,{limitInputPixels: 20000000}).rotate()
    .resize({width: 960,height: 960,fit:'inside',withoutEnlargement:true})
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const qr = jsQR(new Uint8ClampedArray(data.buffer,data.byteOffset,data.byteLength),
    info.width,info.height,{inversionAttempts:'attemptBoth'});
  return Boolean(qr && parseRefundQr(qr.data)?.recipient_account);
}
