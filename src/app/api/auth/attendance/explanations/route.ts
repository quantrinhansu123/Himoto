import { NextRequest, NextResponse } from 'next/server';
import { withAccessRequest } from '@/lib/server/access-request';
import { ownerDatabase } from '@/lib/server/himoto-database';
import { SESSION_COOKIE, userFromSession } from '@/lib/server/management-session';
import { AttendanceError } from '@/lib/server/attendance';
import { createAttendanceExplanation, decideAttendanceExplanation, listAttendanceExplanations, readExplanationPhoto, resolveExplanation } from '@/lib/server/attendance-explanations';
import { failureResponse } from '@/lib/server/public-failure';
import { EXPLANATION_MAX_UPLOAD_BYTES } from '../../../../../../shared/attendance-explanations';

export const runtime = 'nodejs';
async function handle(request: NextRequest) {
  let client;
  try {
    const user = await userFromSession(request.cookies.get(SESSION_COOKIE)?.value);
    if (!user) return NextResponse.json({ status: 'error', message: 'Phiên đăng nhập đã hết hạn.' }, { status: 401 });
    const writing = request.method !== 'GET';
    let form: FormData | null = null, body: unknown = null;
    if (request.method === 'POST') {
      if (Number(request.headers.get('content-length')) > EXPLANATION_MAX_UPLOAD_BYTES + 65536) throw new AttendanceError('Tổng dung lượng ảnh giải trình tối đa 4 MB.', 413);
      form = await request.formData();
    } else if (request.method === 'PATCH') {
      const text = await request.text();
      if (text.length > 4096) throw new AttendanceError('Yêu cầu quá dài.');
      body = JSON.parse(text);
    }
    // Danh tính và phạm vi cơ sở lấy từ phiên đăng nhập, không lấy từ dữ liệu client.
    client = await ownerDatabase.connect();
    await client.query(writing ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const params = request.nextUrl.searchParams;
    if (!writing && params.has('photo')) {
      const { photo, mime } = await readExplanationPhoto(client, user, params.get('photo') || '', params.get('slot') ?? '1');
      await client.query('COMMIT');
      return new NextResponse(new Uint8Array(photo), { headers: { 'Content-Type': mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    const data = request.method === 'POST' ? await createAttendanceExplanation(client, user, form!)
      : request.method === 'PATCH' ? await decideAttendanceExplanation(client, user, body)
      : params.has('request_id') ? await resolveExplanation(client, user, params.get('request_id') || '')
      : await listAttendanceExplanations(client, user, { status: params.get('status'), paged: params.get('paged') === '1', cursor: params.get('cursor') });
    await client.query('COMMIT');
    return NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error instanceof AttendanceError) return NextResponse.json({ status: 'error', message: error.message }, { status: error.status });
    if (error instanceof SyntaxError || error instanceof TypeError) return NextResponse.json({ status: 'error', message: 'Yêu cầu không hợp lệ.' }, { status: 400 });
    if ((error as { code?: string })?.code === '42P01') return NextResponse.json({ status: 'error', message: 'Chưa cài đặt dữ liệu giải trình chấm công.' }, { status: 503 });
    return failureResponse('Chưa xử lý được giải trình chấm công. Tải lại để kiểm tra.', error);
  } finally { client?.release(); }
}
export const GET = withAccessRequest(handle);
export const POST = withAccessRequest(handle);
export const PATCH = withAccessRequest(handle);
