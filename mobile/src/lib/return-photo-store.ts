import { uuid } from 'expo';
import { File, Paths } from 'expo-file-system';
import { isMobileMediaSlot, isMobileMediaTarget, matchesMobileMediaTarget,
  type MobileMediaTarget, type MobileMediaIdentity, type MobileMediaReceipt } from '../../../shared/mobile-record-media';
import { returnRefundQrSlot } from '../../../shared/contract-photos';
import { openPhotoDatabase } from './photo-batch-store';
import { OFFLINE_TTL } from './offline-policy';
import type { RecordMediaPhoto } from './record-media-photo';

export type PendingReturnImage = {
  key: string; slot: string; group?: 'vehicle' | 'evidence' | 'documents';
  bound?: MobileMediaTarget; attempted?: boolean; detectQr?: boolean;
  kind: 'image'; file: RecordMediaPhoto;
};
type Stored = Omit<PendingReturnImage, 'file'> & Pick<RecordMediaPhoto,'width'|'height'|'size'>;
const invalid = () => Error('Ảnh chờ lưu không khớp lượt trả xe. Giữ bản nháp để kiểm tra.');
function metadata(item:PendingReturnImage) {
  const { file, key, slot, group, bound, attempted, detectQr } = item;
  return { key, slot, group, bound, attempted, detectQr, kind:'image' as const,
    width:file.width, height:file.height, size:file.size };
}
function valid(row:Stored, target:MobileMediaIdentity) {
  return row.kind==='image' && isMobileMediaTarget(row.bound) && matchesMobileMediaTarget(row.bound,target) &&
    isMobileMediaSlot(target,row.slot) && !/-video-/.test(row.slot) &&
    ['vehicle','documents','evidence'].includes(row.group || '') &&
    Number.isInteger(row.size) && row.size>0 && row.size<=2097152;
}
export function verifiedReturnPhoto(item:PendingReturnImage, proof:MobileMediaReceipt, actor:number) {
  const bound=item.bound;
  return !!bound && proof.current && proof.actorId===actor && proof.requestId===item.key &&
    matchesMobileMediaTarget(proof.target,bound) && proof.target.snapshot===bound.snapshot &&
    proof.target.revision===bound.revision && proof.target.referenceRevision===bound.referenceRevision &&
    proof.bytes===item.file.size && (proof.slot===item.slot ||
      (item.detectQr===true && bound.kind==='return' && proof.slot===returnRefundQrSlot(bound.referenceId)));
}

const DURABLE_CONTRACT_KINDS = new Set(['return', 'rental', 'swap', 'renewal']);

// SQLCipher is shared with contract photo batches. A draft never authorizes a write.
export async function openTransactionPhotos(scope:string,target:MobileMediaIdentity) {
  if (!scope || target.entity!=='contracts' || !DURABLE_CONTRACT_KINDS.has(target.kind)) throw invalid();
  const db=await openPhotoDatabase();
  await db.execAsync('CREATE TABLE IF NOT EXISTS return_images(scope TEXT NOT NULL,id TEXT NOT NULL,metadata TEXT NOT NULL,bytes BLOB NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(scope,id));');
  await db.runAsync('DELETE FROM return_images WHERE expires<=?',Date.now());
  async function read(id:string,size:number) {
    const row=await db.getFirstAsync<{bytes:Uint8Array}>('SELECT bytes FROM return_images WHERE scope=? AND id=?',scope,id);
    if (!row || row.bytes.byteLength!==size) throw invalid();
    return row.bytes;
  }
  return {
    async restore() {
      const rows=await db.getAllAsync<{id:string;metadata:string}>('SELECT id,metadata FROM return_images WHERE scope=? ORDER BY rowid',scope);
      const result:PendingReturnImage[]=[];
      try {
        for (const {id,metadata:raw} of rows) {
          const row:Stored=JSON.parse(raw);
          if (row.key!==id || !valid(row,target)) throw invalid();
          const {width,height,size,...item}=row;
          const file=new File(Paths.cache,'return-'+uuid.v4()+'.jpg');
          result.push({...item,file:{uri:file.uri,width,height,size,mimeType:'image/jpeg',
            bytes:async()=> (await read(id,size)).slice().buffer,
            dispose:()=>{try { if(file.exists) file.delete(); } catch { /* temporary preview */ }} }});
          file.create({overwrite:false});
          await file.write(await read(id,size));
        }
        return result;
      } catch (error) { result.forEach(item=>item.file.dispose()); throw error; }
    },
    async add(item:PendingReturnImage) {
      const row=metadata(item);
      if(!valid(row,target)) throw invalid();
      const bytes=new Uint8Array(await item.file.bytes());
      if (bytes.byteLength!==row.size) throw invalid();
      await db.runAsync('INSERT INTO return_images(scope,id,metadata,bytes,expires) VALUES(?,?,?,?,?)',
        scope,item.key,JSON.stringify(row),bytes,Date.now()+OFFLINE_TTL);
    },
    async markSending(item:PendingReturnImage) {
      const result=await db.runAsync('UPDATE return_images SET metadata=? WHERE scope=? AND id=?',
        JSON.stringify({...metadata(item),attempted:true}),scope,item.key);
      if(result.changes!==1) throw invalid();
    },
    async remove(id:string) {
      await db.runAsync('DELETE FROM return_images WHERE scope=? AND id=?',scope,id);
    },
  };
}

export async function openReturnPhotos(scope:string,target:MobileMediaIdentity) {
  if (!scope || target.kind!=='return' || target.entity!=='contracts') throw invalid();
  return openTransactionPhotos(scope, target);
}
export type ReturnPhotoStore = Awaited<ReturnType<typeof openTransactionPhotos>>;
