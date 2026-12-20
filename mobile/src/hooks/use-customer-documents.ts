import {useEffect,useRef,useState} from 'react';
import {uuid} from 'expo';
import type {MobileCustomerInput} from '@himoto/mobile-contract';
import {nextCustomerDocumentSlot,type CustomerOcrKind,type CustomerOcrFields} from '../../../shared/mobile-customer-ocr';
import {useSession} from '@/providers/session';
import {selectRecordMediaPhoto,selectRecordMediaPhotos,type RecordMediaPhoto} from '@/lib/record-media-photo';
import {selectCustomerDocumentBatch} from '@/lib/customer-document-picker';
import {customerDocumentBody} from '@/lib/customer-document-body';

export type CustomerDocumentPhoto={id:string;slot:string;photo:RecordMediaPhoto;savedTo?:number};
type SectionKey='id'|'license';
type SectionState={reading:boolean;error:string;notice:string};
const emptySection=():SectionState=>({reading:false,error:'',notice:''});
export function useCustomerDocuments(getForm:()=>MobileCustomerInput,onOcr:(fields:CustomerOcrFields,before:MobileCustomerInput,previous:CustomerOcrFields)=>CustomerOcrFields){
  const {api,session}=useSession();
  const [photos,setPhotos]=useState<CustomerDocumentPhoto[]>([]),[picking,setPicking]=useState(false);
  const [sections,setSections]=useState<Record<SectionKey,SectionState>>({id:emptySection(),license:emptySection()});
  const current=useRef(photos),alive=useRef(true),busy=useRef(false),picker=useRef<AbortController|null>(null),reader=useRef<AbortController|null>(null);
  const epoch=useRef(0),previousAi=useRef<CustomerOcrFields>({}),token=useRef(session?.token);
  const get=useRef(getForm),apply=useRef(onOcr);
  useEffect(()=>{token.current=session?.token;get.current=getForm;apply.current=onOcr;},[session?.token,getForm,onOcr]);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;picker.current?.abort();reader.current?.abort();current.current.forEach(row=>row.photo.dispose());};},[]);
  function setSection(section:SectionKey,patch:Partial<SectionState>){
    setSections(prev=>({...prev,[section]:{...prev[section],...patch}}));
  }
  function replace(rows:CustomerDocumentPhoto[]){current.current=rows;setPhotos(rows);}
  function append(photo:RecordMediaPhoto,base:string){
    const slot=nextCustomerDocumentSlot(base,current.current.map(row=>row.slot));
    const row={id:uuid.v4().toLowerCase(),slot,photo};replace([...current.current,row]);return row;
  }
  function skip(section?:SectionKey){
    epoch.current++;reader.current?.abort();reader.current=null;
    const msg='Đã bỏ qua AI. Ảnh được giữ; tiếp tục nhập và kiểm tra thông tin bằng tay.';
    if(section)setSection(section,{reading:false,notice:msg});
    else setSections(prev=>({id:{...prev.id,reading:false,notice:prev.id.reading?msg:prev.id.notice},license:{...prev.license,reading:false,notice:prev.license.reading?msg:prev.license.notice}}));
  }
  async function read(rows:CustomerDocumentPhoto[],many=false){
    if(!api||!session||!rows.length||!alive.current)return;
    reader.current?.abort();const controller=new AbortController();reader.current=controller;
    const at=++epoch.current,atToken=session.token,before={...get.current()};
    const selected=many?rows.slice(0,3).reduce<CustomerDocumentPhoto[]>((list,row)=>list.reduce((n,item)=>n+item.photo.size,0)+row.photo.size<=3*1024*1024?[...list,row]:list,[]):rows.slice(0,3);
    if(!selected.length)return;
    const slot=selected[0].slot;
    const section:SectionKey=!many&&slot.startsWith('driver_license')?'license':'id';
    const kind:CustomerOcrKind=many?'customer_documents':slot.startsWith('driver_license')?'driver_license':before.customer_type==='foreign'?'passport':slot.startsWith('id_front')?'customer_documents':'cccd_back';
    setSection(section,{reading:true,error:'',notice:'Đang đọc giấy tờ. Anh/chị vẫn có thể sửa thông tin đang nhập.'});
    try{
      const expected=kind==='cccd_back'&&/^[A-Z0-9-]{3,100}$/i.test(before.id_card)?before.id_card:'';
      const fields: CustomerOcrFields = {};
      const warnings = new Set<string>();
      const batches = many ? [selected] : selected.map(row => [row]);
      for (const batch of batches) {
        const body = many ? await customerDocumentBody(batch.map(row => row.photo)) : await batch[0].photo.bytes();
        const result = await api.customerOcr(kind, body, uuid.v4().toLowerCase(), expected, controller.signal);
        if (!alive.current || controller.signal.aborted || epoch.current !== at || token.current !== atToken) return;
        for (const key of Object.keys(result.fields) as (keyof CustomerOcrFields)[]) {
          const value = result.fields[key];
          if (!fields[key] && value) fields[key] = value;
        }
        result.warnings.forEach(warning => warnings.add(warning));
      }
      const hasFields=Object.values(fields).some(v=>typeof v==='string'&&v.trim().length>0);
      const applied=apply.current(fields,before,previousAi.current);previousAi.current={...previousAi.current,...applied};
      if(!hasFields){
        setSection(section,{
          error:[...warnings][0]||'Không đọc được thông tin từ ảnh này. Vui lòng chụp rõ hơn hoặc nhập bằng tay.',
          notice:'Ảnh được giữ. Thử đọc lại hoặc tiếp tục nhập bằng tay.',
        });
      }else{
        setSection(section,{error:'',notice:['Đã đọc giấy tờ. Kiểm tra lại thông tin trước khi lưu.',...warnings].join('\n')});
      }
    }catch(failure){if(alive.current&&!controller.signal.aborted&&epoch.current===at&&token.current===atToken){setSection(section,{error:(failure as Error).message,notice:'Ảnh được giữ. Thử đọc lại hoặc tiếp tục nhập bằng tay.'});}}
    finally{if(alive.current&&epoch.current===at)setSection(section,{reading:false});}
  }
  async function pick(base:string,camera=false,many:boolean|'all'|'cccd'|'license'=false){
    if(busy.current)return;
    const section:SectionKey=base==='driver_license'||many==='license'?'license':'id';
    busy.current=true;setPicking(true);setSection(section,{error:''});reader.current?.abort();epoch.current++;
    setSections(prev=>({id:{...prev.id,reading:false},license:{...prev.license,reading:false}}));
    const controller=new AbortController();picker.current=controller;const atToken=token.current;const added:CustomerDocumentPhoto[]=[];
    try{
      if(many==='all'||many==='cccd'||many===true){
        const slotPlan=many==='cccd'?['id_front','id_back']:['id_front','id_back','driver_license'];
        const existingSlots=new Set(current.current.map(r=>r.slot));
        const freeFirst=slotPlan.filter(s=>!existingSlots.has(s));
        const orderedPlan=freeFirst.length?[...freeFirst,...slotPlan.filter(s=>existingSlots.has(s))]:slotPlan;
        await selectCustomerDocumentBatch(controller.signal,(photo,index)=>{
          if(!alive.current||token.current!==atToken){photo.dispose();return;}
          added.push(append(photo,orderedPlan[Math.min(index,orderedPlan.length-1)]));
        });
      }else if(many==='license'){
        await selectRecordMediaPhotos(camera,controller.signal,photo=>{
          if(!alive.current||token.current!==atToken){photo.dispose();return;}added.push(append(photo,'driver_license'));
        });
      }else{
        const photo=await selectRecordMediaPhoto(camera,controller.signal);
        if(photo){
          if(!alive.current||token.current!==atToken){photo.dispose();}
          else{added.push(append(photo,base));}
        }
      }
    }catch(failure){if(alive.current&&!controller.signal.aborted&&token.current===atToken)setSection(section,{error:(failure as Error).message});}
    finally{
      busy.current=false;
      if(alive.current){
        setPicking(false);
        if(token.current===atToken&&added.length){
          const batchOcr=many==='all'||many==='cccd'||many===true;
          void read(batchOcr?added:[added[0]],batchOcr);
        }
      }
    }
  }
  function remove(id:string){skip();const row=current.current.find(row=>row.id===id);replace(current.current.filter(row=>row.id!==id));row?.photo.dispose();}
  function markSaved(id:string,customerId:number){replace(current.current.map(row=>row.id===id?{...row,savedTo:customerId}:row));}
  function clear(){skip();const old=current.current;replace([]);old.forEach(row=>row.photo.dispose());setSections({id:emptySection(),license:emptySection()});previousAi.current={};}
  const reading=sections.id.reading||sections.license.reading;
  const error=sections.id.error||sections.license.error;
  const notice=sections.id.notice||sections.license.notice;
  return{photos,getPhotos:()=>current.current,picking,reading,error,notice,sections,pick,read,skip,remove,markSaved,clear};
}
