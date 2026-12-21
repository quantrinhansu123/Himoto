import { NextResponse, type NextRequest } from 'next/server';
import { ownerDatabase } from '@/lib/server/himoto-database';
import { requireMobileSession } from '@/lib/server/mobile-session';
import { MOBILE_HEADERS, mobileFailure, mobileJson } from '@/lib/server/mobile-response';
import { AttendanceError } from '@/lib/server/attendance';
import { createAttendanceExplanation, decideAttendanceExplanation, listAttendanceExplanations, readExplanationPhoto, resolveExplanation } from '@/lib/server/attendance-explanations';
import { EXPLANATION_MAX_UPLOAD_BYTES } from '../../../../../../../shared/attendance-explanations';

export const runtime = 'nodejs';
export const maxDuration = 30;
export async function GET(request: NextRequest) {
  try {
    const { user } = await requireMobileSession(request);
    const params = request.nextUrl.searchParams;
    const writing = request.method !== 'GET';
    let body: FormData | undefined;
    let decision: unknown;
    if (request.method === 'POST') {
      if (Number(request.headers.get('content-length')) > EXPLANATION_MAX_UPLOAD_BYTES + 65536) {
        throw new AttendanceError('Tổng dung lượng ảnh giải trình tối đa 4 MB.', 413);
      }
      body = await request.formData();
    } else if (request.method === 'PATCH') {
      const raw = await request.text();
      if (raw.length > 4096) throw new AttendanceError('Yêu cầu quá dài.');
      decision = JSON.parse(raw);
    }
    const db = await ownerDatabase.connect();
    try {
      await db.query(writing ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const photoId = writing ? null : params.get('photo');
      if (photoId !== null) {
        const { photo, mime } = await readExplanationPhoto(db, user, photoId, params.get('slot') ?? '1');
        await db.query('COMMIT');
        return new NextResponse(new Uint8Array(photo), { headers: { ...MOBILE_HEADERS, 'Content-Type': mime } });
      }
      const result = body ? await createAttendanceExplanation(db, user, body)
        : writing ? await decideAttendanceExplanation(db, user, decision)
        : params.has('request_id') ? await resolveExplanation(db, user, params.get('request_id') || '')
        : await listAttendanceExplanations(db, user, { status: params.get('status'), paged: params.get('paged') === '1', cursor: params.get('cursor') });
      await db.query('COMMIT');
      return mobileJson(result);
    } catch (error) {
      await db.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { db.release(); }
  } catch (error) {
    if (error instanceof AttendanceError) return mobileJson({ message: error.message }, error.status);
    if (error instanceof SyntaxError || error instanceof TypeError) return mobileJson({ message: 'Yêu cầu không hợp lệ.' }, 400);
    return mobileFailure(error);
  }
}
export const POST = GET;
export const PATCH = GET;
