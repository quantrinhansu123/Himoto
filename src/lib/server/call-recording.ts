import 'server-only';
import { createHash } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { NextRequest } from 'next/server';
import { CALL_RECORDING_TYPES, MAX_CALL_RECORDING_BYTES, callRecordingExtension } from '../../../shared/call-queue';
import { CallQueueError, readCallRecordingLog } from './call-queue';
import { cloudflyVideoClient, cloudflyVideoSettings } from './cloudfly-videos';
import { ownerDatabase } from './himoto-database';
import type { SessionUser } from './management-session';

const MAX_MULTIPART = MAX_CALL_RECORDING_BYTES + 16 * 1024;
type RecordingExtension = keyof typeof CALL_RECORDING_TYPES;

export function isCallRecordingFormat(extension: RecordingExtension, bytes: Buffer) {
  if (bytes.length < 12) return false;
  const starts = (text:string,offset=0)=>bytes.toString('ascii',offset,offset+text.length)===text;
  switch(extension){
    case 'm4a': case '3gp': return starts('ftyp',4);
    case 'mp3': return starts('ID3') || (bytes[0]===0xff && (bytes[1]&0xe0)===0xe0);
    case 'aac': return bytes[0]===0xff && (bytes[1]&0xf6)===0xf0;
    case 'wav': return starts('RIFF') && starts('WAVE',8);
    case 'ogg': return starts('OggS');
    case 'amr': return starts('#!AMR\n') || starts('#!AMR-WB\n');
  }
}

async function recordingBody(request: NextRequest) {
  const contentType=request.headers.get('content-type')||'';
  if (!contentType.startsWith('multipart/form-data;')) throw new CallQueueError('Chọn một tệp âm thanh.',415);
  if (Number(request.headers.get('content-length'))>MAX_MULTIPART) throw new CallQueueError('Mỗi bản ghi tối đa 4 MB.',413);
  const reader=request.body?.getReader();
  if (!reader) throw new CallQueueError('Thiếu tệp ghi âm.');
  const chunks:Uint8Array[]=[];
  let received=0;
  try {
    while (true) {
      const chunk=await reader.read();
      if (chunk.done) break;
      received+=chunk.value.byteLength;
      if (received>MAX_MULTIPART) {await reader.cancel();throw new CallQueueError('Mỗi bản ghi tối đa 4 MB.',413);}
      chunks.push(chunk.value);
    }
  } finally {reader.releaseLock();}
  let form:FormData;
  try {form=await new Response(new Uint8Array(Buffer.concat(chunks)),{headers:{'Content-Type':contentType}}).formData();}
  catch {throw new CallQueueError('Không đọc được tệp ghi âm.');}
  if (form.get('consent')!=='confirmed') throw new CallQueueError('Xác nhận khách đã đồng ý lưu bản ghi trước khi tải.');
  const files=form.getAll('audio'),file=files[0];
  if (files.length!==1 || !(file instanceof File)) throw new CallQueueError('Chọn một tệp âm thanh.');
  if (file.size>MAX_CALL_RECORDING_BYTES) throw new CallQueueError('Mỗi bản ghi tối đa 4 MB.',413);
  const extension=callRecordingExtension(file.name),bytes=Buffer.from(await file.arrayBuffer());
  if (!extension || !isCallRecordingFormat(extension,bytes)) throw new CallQueueError('Định dạng bản ghi chưa được hỗ trợ. Chọn tệp âm thanh hợp lệ.',415);
  return {bytes,extension};
}

export async function uploadCallRecording(user: SessionUser,id:number,request:NextRequest) {
  const precheck=await readCallRecordingLog(user,id,ownerDatabase,true);
  const {bytes,extension}=await recordingBody(request);
  const hash=createHash('sha256').update(bytes).digest('hex');
  const key=`himoto/call-recordings/${id}/${hash}.${extension}`;
  if (precheck.key && precheck.key!==key) throw new CallQueueError('Lần gọi đã có bản ghi.',409);
  // Upload to CloudFly S3 outside the database lock so network latency never holds FOR UPDATE.
  if (!precheck.key) {
    const {bucket}=cloudflyVideoSettings(), objectStorage=cloudflyVideoClient();
    const mime=CALL_RECORDING_TYPES[extension];
    try {
      await objectStorage.send(new PutObjectCommand({Bucket:bucket,Key:key,Body:bytes,ContentType:mime,
        ContentLength:bytes.length,ACL:'private',IfNoneMatch:'*',ContentMD5:createHash('md5').update(bytes).digest('base64'),Metadata:{sha256:hash}}),
        {abortSignal:AbortSignal.timeout(20_000)});
    } catch(error) {
      if ((error as {$metadata?:{httpStatusCode?:number}}).$metadata?.httpStatusCode!==412) throw error;
      const head=await objectStorage.send(new HeadObjectCommand({Bucket:bucket,Key:key}),{abortSignal:AbortSignal.timeout(8_000)});
      if (head.ContentLength!==bytes.length || head.ContentType!==mime || head.Metadata?.sha256!==hash)
        throw new CallQueueError('Bản ghi trên kho chưa khớp tệp đã chọn.',409);
    }
  }
  const client=await ownerDatabase.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout='5s'");
    const existing=await readCallRecordingLog(user,id,client,true);
    if (existing.key && existing.key!==key) throw new CallQueueError('Lần gọi đã có bản ghi.',409);
    if (!existing.key) {
      await client.query(`UPDATE himoto.management_call_logs SET recording_s3_key=$2,recording_consent_at=now() WHERE id=$1`,[id,key]);
    }
    await client.query('COMMIT');
    return {log_id:id,has_recording:true};
  } catch(error) {
    await client.query('ROLLBACK').catch(()=>{});
    throw error;
  } finally {client.release();}
}

export async function callRecordingUrl(user: SessionUser,id:number) {
  const {key}=await readCallRecordingLog(user,id);
  const record=key?.match(/^himoto\/call-recordings\/([1-9]\d*)\/[a-f0-9]{64}\.([a-z0-9]+)$/);
  const extension=record&&Number(record[1])===id?callRecordingExtension(record[2]):null;
  if (!key || !extension) throw new CallQueueError('Lần gọi này chưa có bản ghi.',404,'NOT_FOUND');
  return getSignedUrl(cloudflyVideoClient(),new GetObjectCommand({Bucket:cloudflyVideoSettings().bucket,Key:key,
    ResponseContentType:CALL_RECORDING_TYPES[extension],ResponseCacheControl:'private, no-store',
    ResponseContentDisposition:`inline; filename="cuoc-goi.${extension}"`}),{expiresIn:120});
}
