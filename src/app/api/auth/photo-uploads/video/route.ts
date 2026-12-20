import { NextRequest, NextResponse } from 'next/server';
import { withAccessRequest } from '@/lib/server/access-request';
import { dataAccess } from '@/lib/server/access-context';
import { RecordPhotoError } from '@/lib/server/record-photos';
import { browserVideosEnabled, signBrowserVideo, completeBrowserVideo } from '@/lib/server/browser-videos';
import { failureResponse } from '@/lib/server/public-failure';
import { MAX_VIDEO_BYTES } from '@/lib/management/video-media';

export const runtime = 'nodejs';
export const maxDuration = 180;
function reportedTiming(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const timing = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries({ prepare_ms: 60_000, upload_ms: 190_000, bytes: MAX_VIDEO_BYTES })
    .filter(([key, max]) => typeof timing[key] === 'number' && Number.isSafeInteger(timing[key]) && Number(timing[key]) >= 0 && Number(timing[key]) <= max)
    .map(([key]) => [key, timing[key]]));
}

async function POSTHandler(request: NextRequest) {
  try {
    const user = dataAccess.getStore()!;
    // Mọi tài khoản đã đăng nhập đều được tải video lên web.
    const reader = request.body?.getReader();
    if (!reader) throw new RecordPhotoError('Thiếu thông tin video.');
    const chunks: Uint8Array[] = []; let size = 0;
    try { while (true) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.length; if (size > 2048) { await reader.cancel(); throw new RecordPhotoError('Thông tin video quá lớn.', 413); }
      chunks.push(part.value);
    } } finally { reader.releaseLock(); }
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RecordPhotoError('Thông tin video không hợp lệ.');
    if (input.action === 'verify') {
      const start = performance.now();
      const data = await completeBrowserVideo(user.id, input.ticket);
      const verifyMs = Math.round(performance.now() - start);
      console.info(JSON.stringify({ event: 'web_video_verified', upload_id: data.receipt.upload_id, verify_ms: verifyMs, ...reportedTiming(input.timing) }));
      return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store', 'Server-Timing': `video_verify;dur=${verifyMs}` } });
    }
    const data = input.action === 'config' ? { enabled: browserVideosEnabled() }
      : input.action === 'sign' ? await signBrowserVideo(user.id, input)
      : (() => { throw new RecordPhotoError('Thao tác video không hợp lệ.'); })();
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof RecordPhotoError || error instanceof SyntaxError) return NextResponse.json({ status: 'error', message: error instanceof RecordPhotoError ? error.message : 'Thông tin video không hợp lệ.' }, { status: error instanceof RecordPhotoError ? error.status : 400 });
    return failureResponse('Chưa xử lý được video. Tệp vẫn được giữ để thử lại.', error);
  }
}
export const POST = withAccessRequest(POSTHandler);
