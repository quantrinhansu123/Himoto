'use client';
import { useEffect,useRef,useState } from 'react';
import { SHIFT_PHOTOS } from '@/lib/management/shift-reports';
import type { ShiftMedia } from '@/lib/management/shift-audits';
import type { PendingShiftFile } from '@/lib/management/shift-report-client';
import { MAX_VIDEO_BYTES, normalizeVideoFile, VIDEO_FILE_ACCEPT } from '@/lib/management/video-media';
import { requestBrowserLocation } from '@/lib/management/browser-geolocation';
import { ShiftStockCamera } from './ShiftStockCamera';
type Props={slots:readonly string[];media:ShiftMedia[];pending:Record<string,PendingShiftFile>;readonly:boolean;disabled:boolean;
  onFiles:(files:Record<string,PendingShiftFile>)=>void;onDelete?:(file:ShiftMedia)=>void};
export function ShiftEvidence({slots,media,pending,readonly,disabled,onFiles,onDelete}:Props){
  const [previews,setPreviews]=useState<Record<string,string>>({});
  const [error,setError]=useState('');
  const [camera,setCamera]=useState<{slot:string;label:string}|null>(null);
  const [reading,setReading]=useState(false),readBusy=useRef(false);
  disabled=disabled||reading;
  useEffect(()=>{const urls=Object.fromEntries(Object.entries(pending).map(([id,item])=>[id,URL.createObjectURL(item.file)]));setPreviews(urls);return()=>Object.values(urls).forEach(URL.revokeObjectURL);},[pending]);
  const currentImages=media.filter(f=>f.mime_type.startsWith('image/')).length+Object.values(pending).filter(f=>f.file.type.startsWith('image/')).length;
  const currentVideos=media.filter(f=>f.mime_type.startsWith('video/')).length+Object.values(pending).filter(f=>f.file.type.startsWith('video/')).length;
  return <div className="shift-evidence"><h3>Minh chứng</h3><p>Dùng nút Chụp ảnh để lấy ảnh minh chứng trực tiếp từ camera. Mỗi phần PGD / KTNB tối đa 60 ảnh và 3 video (45 MB, 3 phút/video).</p>
    {error&&<p role="alert" className="mg-field-error">{error}</p>}
    <div className="shift-photo-grid">{SHIFT_PHOTOS.filter(([slot])=>slots.includes(slot)).map(([slot,label])=>{
      const saved=media.filter(file=>file.category===slot),chosen=Object.entries(pending).filter(([,item])=>item.category===slot);
      return <div className="shift-photo" key={slot}><strong>{label}</strong><small>{saved.length} tệp đã lưu · {chosen.length} tệp chưa lưu</small>
        {!saved.length&&!chosen.length&&<div className="shift-photo-empty">Chưa có minh chứng</div>}
        <div className="shift-media-gallery">{saved.map(file=><div key={file.id}>{file.mime_type.startsWith('video/')?<video controls preload="metadata" src={file.url} aria-label={file.filename}/>:<a href={file.url} target="_blank" rel="noreferrer"><img src={file.url} alt={file.filename||label} loading="lazy"/></a>}<small>{file.filename||label}</small>{!readonly&&onDelete&&!file.id.startsWith('legacy:')&&<button type="button" className="mg-button" disabled={disabled} onClick={()=>onDelete(file)}>Xóa minh chứng</button>}</div>)}
          {chosen.map(([id,item])=><div key={id}>{item.file.type.startsWith('video/')?<video controls preload="metadata" src={previews[id]} aria-label={item.file.name}/>:<a href={previews[id]} target="_blank" rel="noreferrer"><img src={previews[id]} alt={item.file.name||label}/></a>}<small>{item.file.name} · Chưa lưu</small>{!readonly&&<button type="button" className="mg-button" disabled={disabled} onClick={()=>{const next={...pending};delete next[id];onFiles(next);}}>Bỏ tệp</button>}</div>)}
        </div>
        {!readonly&&<>
          <button type="button" className="mg-button" disabled={disabled||currentImages>=60} aria-label={`Chụp ảnh ${label}`} onClick={()=>{setError('');setCamera({slot,label});}}>Chụp ảnh</button>
          <label>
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
          </label>
        </>}</div>;
    })}</div>
    {camera&&!readonly&&!disabled&&<ShiftStockCamera label={`Chụp ảnh ${camera.label}`} onClose={()=>setCamera(null)} onCapture={({image,gps})=>{
      if(currentImages<60){
        const file=new File([image],`${camera.slot}-${Date.now()}.jpg`,{type:'image/jpeg'});
        onFiles({...pending,[crypto.randomUUID()]:{category:camera.slot,file,gps}});
      }
      setCamera(null);
    }}/>}
  </div>;
}
