'use client';
import { useEffect,useRef,useState } from 'react';
import { Camera, Images } from 'lucide-react';
import { OWNERSHIP_BALANCE_LABELS } from '@/lib/management/ownership-report';
import { SHIFT_PHOTOS } from '@/lib/management/shift-reports';
import type { ShiftMedia } from '@/lib/management/shift-audits';
import type { PendingShiftFile } from '@/lib/management/shift-report-client';
import { MAX_VIDEO_BYTES, normalizeVideoFile, VIDEO_FILE_ACCEPT } from '@/lib/management/video-media';
import { requestBrowserLocation } from '@/lib/management/browser-geolocation';
import { ShiftStockCamera } from './ShiftStockCamera';
type Props={balancePhoto?:boolean;slots:readonly string[];media:ShiftMedia[];pending:Record<string,PendingShiftFile>;readonly:boolean;disabled:boolean;
  onFiles:(files:Record<string,PendingShiftFile>)=>void;onDelete?:(file:ShiftMedia)=>void};
export function ShiftEvidence({balancePhoto=false,slots,media,pending,readonly,disabled,onFiles,onDelete}:Props){
  const library=useRef<HTMLInputElement>(null);
  const [previews,setPreviews]=useState<Record<string,string>>({});
  const [error,setError]=useState('');
  const [camera,setCamera]=useState<{slot:string;label:string}|null>(null);
  const [reading,setReading]=useState(false),readBusy=useRef(false);
  disabled=disabled||reading;
  useEffect(()=>{const urls=Object.fromEntries(Object.entries(pending).map(([id,item])=>[id,URL.createObjectURL(item.file)]));setPreviews(urls);return()=>Object.values(urls).forEach(URL.revokeObjectURL);},[pending]);
  const currentImages=media.filter(f=>f.mime_type.startsWith('image/')).length+Object.values(pending).filter(f=>f.file.type.startsWith('image/')).length;
  const currentVideos=media.filter(f=>f.mime_type.startsWith('video/')).length+Object.values(pending).filter(f=>f.file.type.startsWith('video/')).length;
  return <div className={balancePhoto?'shift-evidence shift-balance-photo':'shift-evidence'}>{!balancePhoto&&<><h3>Minh chứng</h3><p>Dùng nút Chụp ảnh để lấy ảnh minh chứng trực tiếp từ camera. Mỗi phần PGD / KTNB tối đa 60 ảnh và 3 video (45 MB, 3 phút/video).</p></>}
    {error&&<p role="alert" className="mg-field-error">{error}</p>}
    <div className="shift-photo-grid">{SHIFT_PHOTOS.filter(([slot])=>slots.includes(slot)).map(([slot,defaultLabel])=>{
      const balance=balancePhoto&&(slot==='personal'||slot==='company');
      const label=balance?OWNERSHIP_BALANCE_LABELS[slot]:defaultLabel;
      const saved=media.filter(file=>file.category===slot),chosen=Object.entries(pending).filter(([,item])=>item.category===slot);
      return <div className="shift-photo" key={slot}><strong>{label}</strong><small>{balance&&!saved.length&&!chosen.length?'Chưa có ảnh':`${saved.length} tệp đã lưu · ${chosen.length} tệp chưa lưu`}</small>
        {!balance&&!saved.length&&!chosen.length&&<div className="shift-photo-empty">Chưa có minh chứng</div>}
        {(saved.length>0||chosen.length>0)&&<div className="shift-media-gallery">{saved.map(file=><div key={file.id}>{file.mime_type.startsWith('video/')?<video controls preload="metadata" src={file.url} aria-label={file.filename}/>:<a href={file.url} target="_blank" rel="noreferrer"><img src={file.url} alt={file.filename||label} loading="lazy"/></a>}<small>{file.filename||label}</small>{!readonly&&onDelete&&!file.id.startsWith('legacy:')&&<button type="button" className="mg-button" disabled={disabled} onClick={()=>onDelete(file)}>Xóa minh chứng</button>}</div>)}
          {chosen.map(([id,item])=><div key={id}>{item.file.type.startsWith('video/')?<video controls preload="metadata" src={previews[id]} aria-label={item.file.name}/>:<a href={previews[id]} target="_blank" rel="noreferrer"><img src={previews[id]} alt={item.file.name||label}/></a>}<small>{item.file.name} · Chưa lưu</small>{!readonly&&<button type="button" className="mg-button" disabled={disabled} onClick={()=>{const next={...pending};delete next[id];onFiles(next);}}>Bỏ tệp</button>}</div>)}
        </div>}
        {!readonly&&<>
          <div className={balance?'shift-balance-actions':'shift-camera-action'}>
          <button type="button" className="mg-button" disabled={disabled||currentImages>=60} aria-label={`Chụp ${label}`} onClick={()=>{setError('');setCamera({slot,label});}}>{balance&&<Camera size={16} aria-hidden/>}Chụp ảnh</button>
          {balance&&<>
            <input ref={library} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" hidden
              disabled={disabled||currentImages>=60} aria-label={`Tệp ${label}`}
              onChange={event=>{
                const input=event.currentTarget,file=input.files?.[0];
                input.value='';
                if(!file||disabled||currentImages>=60)return;
                if(!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type)||!file.size||file.size>30*1024*1024){
                  setError('Chọn ảnh số dư tối đa 30 MB. Nên dùng ảnh JPEG hoặc PNG.');return;
                }
                setError('');
                // A screenshot has no camera capture location.
                onFiles({...pending,[crypto.randomUUID()]:{category:slot,file}});
              }}/>
            <button type="button" className="mg-button" aria-label={`Chọn ${label}`}
              disabled={disabled||currentImages>=60} onClick={()=>library.current?.click()}><Images size={16} aria-hidden/>Chọn ảnh</button>
          </>}
          </div>
          {!balance&&<label>
            Thêm video
            <input type="file" capture="environment" accept={VIDEO_FILE_ACCEPT} aria-label={`Thêm video ${label}`} disabled={disabled||currentVideos>=3} onChange={async event=>{
              const input=event.currentTarget,source=input.files?.[0];input.value='';
              if(readBusy.current||!source||currentVideos>=3)return;
              readBusy.current=true;setReading(true);setError('');
              try{
                const file=await normalizeVideoFile(source);
                if(!file.size||!file.type.startsWith('video/')||file.size>MAX_VIDEO_BYTES){setError('Chọn video MP4, MOV hoặc WebM tối đa 45 MB.');return;}
                const gps=await requestBrowserLocation().catch(()=>null);
                onFiles({...pending,[crypto.randomUUID()]:{category:slot,file,gps}});
              }catch{
                setError('Không đọc được video. Vui lòng thử lại.');
              }finally{
                readBusy.current=false;setReading(false);
              }
            }}/>
          </label>}
        </>}</div>;
    })}</div>
    {camera&&!readonly&&!disabled&&<ShiftStockCamera label={`Chụp ${camera.label}`} remainingPhotos={Math.max(0,60-currentImages)} onClose={()=>setCamera(null)} onCapture={({image,gps})=>{
      if(currentImages<60){
        const file=new File([image],`${camera.slot}-${Date.now()}.jpg`,{type:'image/jpeg'});
        onFiles({...pending,[crypto.randomUUID()]:{category:camera.slot,file,gps}});
      }
    }}/>}
  </div>;
}
