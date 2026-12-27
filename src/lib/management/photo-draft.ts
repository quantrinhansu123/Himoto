import {trackDraftPhoto,type CloudUploadReceipt,type SavedPhoto} from './record-photos';

const lifetime=24*60*60*1000;
const text=new TextEncoder();
interface Entry {id:string;bucket:string;expires:number;iv:Uint8Array<ArrayBuffer>;data:ArrayBuffer}
interface Info {slot:string;previous:string|null;receipt?:CloudUploadReceipt}
export interface RecoveredPhoto {slot:string;file:File;receipt?:CloudUploadReceipt}
const writers=new WeakMap<File,(receipt?:CloudUploadReceipt)=>Promise<void>>();

async function transact<T>(action:(store:IDBObjectStore)=>IDBRequest<T>) {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const open=indexedDB.open('himoto-contract-photo-drafts',1);
    open.onupgradeneeded=()=>{
      const store=open.result.createObjectStore('files',{keyPath:'id'});
      store.createIndex('bucket','bucket');
      store.createIndex('expires','expires');
    };
    open.onsuccess=()=>resolve(open.result);
    open.onerror=open.onblocked=()=>reject(Error('Không mở được bộ nhớ ảnh.'));
  });
  try {
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction('files','readwrite');
      const request=action(tx.objectStore('files'));
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error||Error('Không lưu được ảnh trên trình duyệt.'));
    });
  } finally {db.close();}
}

export async function openPhotoDraft(secret:string,section:string) {
  if(!/^[0-9a-f]{64}$/.test(secret))throw Error('Thiếu khóa bản nháp.');
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(secret.match(/../g)!,v=>parseInt(v,16)),'AES-GCM',false,['encrypt','decrypt']);
  const digest=await crypto.subtle.digest('SHA-256',text.encode(secret+':'+section));
  const bucket=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  const remove=(id:string)=>transact(store=>store.delete(id));
  function bind(file:File,info:Info,id:string,expires:number) {
    let closed=false,tail=Promise.resolve();
    const write=(receipt?:CloudUploadReceipt)=>{
      if(closed)return Promise.resolve();
      if(receipt)info.receipt=receipt;
      tail=tail.catch(()=>{}).then(async()=>{
        if(closed)return;
        const meta=text.encode(JSON.stringify(info));
        const bytes=new Uint8Array(4+meta.length+file.size);
        new DataView(bytes.buffer).setUint32(0,meta.length);
        bytes.set(meta,4);
        bytes.set(new Uint8Array(await file.arrayBuffer()),4+meta.length);
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:text.encode(bucket+id+expires)},key,bytes);
        if(!closed)await transact(store=>store.put({id,bucket,expires,iv,data}));
      });
      return tail;
    };
    writers.set(file,write);
    trackDraftPhoto(file,async()=>{
      closed=true;
      writers.delete(file);
      await tail.catch(()=>{});
      await remove(id);
    },info.receipt,id);
    return write;
  }
  return {
    async keep(slot:string,file:File,saved:SavedPhoto[]){
      if(writers.has(file))return;
      const previous=saved.find(p=>p.slot===slot)?.updated_at??null;
      await bind(file,{slot,previous},crypto.randomUUID(),Date.now()+lifetime)();
    },
    async restore(saved:SavedPhoto[]){
      const ids=await transact(store=>{
        const expired=store.index('expires').openKeyCursor(IDBKeyRange.upperBound(Date.now()));
        expired.onsuccess=()=>{
          const cursor=expired.result;
          if(cursor){store.delete(cursor.primaryKey);cursor.continue();}
        };
        return store.index('bucket').getAllKeys(bucket);
      });
      const result:RecoveredPhoto[]=[];
      for(const id of ids){
        const entry:Entry=await transact(store=>store.get(id));
        if(!entry||entry.expires<=Date.now())continue;
        const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:entry.iv,additionalData:text.encode(bucket+id+entry.expires)},key,entry.data);
        const end=4+new DataView(bytes).getUint32(0);
        const info:Info=JSON.parse(new TextDecoder().decode(bytes.slice(4,end)));
        // An attached photo, a removed slot or an edit from another device always wins.
        if((saved.find(p=>p.slot===info.slot)?.updated_at??null)!==info.previous){
          await remove(entry.id);continue;
        }
        const file=new File([bytes.slice(end)],'anh-ho-so.jpg',{type:'image/jpeg'});
        bind(file,info,entry.id,entry.expires);
        result.push({slot:info.slot,file,receipt:info.receipt});
      }
      return result;
    }
  };
}
export function rememberPhotoReceipt(file:File,receipt:CloudUploadReceipt){
  return writers.get(file)?.(receipt);
}
