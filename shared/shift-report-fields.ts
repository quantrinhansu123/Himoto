import { applyShiftStore, HQ_STOCK_FIELDS } from './headquarters-shift';
import { emptyShiftSummary, SHIFT_DRAFT_NUMBERS,SHIFT_SUMMARY_FIELDS,type ShiftDraftField,type ShiftInput,type ShiftSummary } from './shift-reports';
import { blankOwnershipReport, ownershipEndShiftFieldIssues, validateOwnershipSubmission } from './ownership-report';

type Section='information'|'inventory'|'summary'|'accounts'|'safety'|'ownership';
type Inventory='vehicles'|'batteries'|'transfers';
export type ShiftFormIssue={message:string;section:Section;id?:string;inventory?:Inventory};
const labels:Record<typeof SHIFT_DRAFT_NUMBERS[number],{label:string;section:Section;inventory?:Inventory}> = {
  vehicles:{label:'Số xe lưu kho thực tế',section:'inventory',inventory:'vehicles'},
  daily_vehicles:{label:'Số xe đang thuê ngày',section:'inventory',inventory:'vehicles'},
  monthly_vehicles:{label:'Số xe đang thuê tháng',section:'inventory',inventory:'vehicles'},
  other_vehicles:{label:'Số xe khác / thuê sở hữu',section:'inventory',inventory:'vehicles'},
  batteries:{label:'Tổng số pin',section:'inventory',inventory:'batteries'},
  charged:{label:'Số pin đầy',section:'inventory',inventory:'batteries'},
  rented_batteries:{label:'Số pin đã cho thuê',section:'inventory',inventory:'batteries'},
  transfers:{label:'Số xe điều chuyển',section:'inventory',inventory:'transfers'},
  cash:{label:'Tiền mặt thực tế',section:'accounts'},
  personal:{label:'Số dư tài khoản cá nhân',section:'accounts'},
  company:{label:'Số dư tài khoản công ty',section:'accounts'},
};
const summaryKey = (key:ShiftDraftField) => key.slice('summary.'.length) as keyof ShiftSummary;

export function selectShiftStore(input:ShiftInput,id:number,store?:{name:string;kind?:string}):ShiftInput {
  const next=applyShiftStore({...input,store_id:id,summary:emptyShiftSummary(),
    ownership_report:input.ownership_report||store?.kind==='lease_to_own'?blankOwnershipReport():undefined},store?.name);
  // Never carry counts or the transfer note into a different store's HQ form.
  if(input.store_id!==id&&(input.headquarters_inventory||next.headquarters_inventory)){
    next.vehicles=NaN;next.transfers=NaN;next.notes='';
  }
  return next;
}

export function blankEndShiftFields(input:ShiftInput):ShiftInput {
  return {...input,...Object.fromEntries(SHIFT_DRAFT_NUMBERS.map(key=>[key,NaN]))};
}
export function restoreShiftDraft(input:ShiftInput):ShiftInput {
  const {draft_missing,draft_charged,draft_external,...saved}=input;
  const draft={...saved,summary:saved.summary?{...saved.summary,income_outside:saved.summary.income_outside??0}:undefined};
  for(const field of draft_missing||[]){
    if(field==='staff')draft.staff='';
    else if(field.startsWith('summary.')){if(draft.summary)draft.summary[summaryKey(field)]=NaN;}
    else if(field!=='external_vehicles')draft[field as typeof SHIFT_DRAFT_NUMBERS[number]]=NaN;
  }
  if(draft_charged!==undefined)draft.charged=draft_charged;
  if(draft_external)draft.external_vehicles=draft_external;
  return draft;
}
export function serializeShiftDraft(input:ShiftInput,stockPhotos:boolean,actorName:string,ownershipCompact=false):ShiftInput {
  const draft={...input,ownership_compact:ownershipCompact?true as const:undefined,summary:input.summary?{...input.summary,income_outside:input.summary.income_outside??0}:undefined};
  const missing:ShiftDraftField[]=[];
  if(!draft.staff.trim()){
    missing.push('staff');draft.staff=actorName.trim()||'Nhân sự chưa điền';
  }
  if(input.headquarters_inventory){
    for(const key of ['vehicles','transfers'] as const){
      if(Number.isNaN(draft[key])){missing.push(key);draft[key]=0;}
    }
    const h=input.headquarters_inventory;
    return {store_id:draft.store_id,date:draft.date,report_type:'end_shift',staff:draft.staff,notes:draft.notes,
      vehicles:draft.vehicles,transfers:draft.transfers,headquarters_inventory:h,
      batteries:(h.pin15??0)+(h.pin24??0),charged:0,cash:0,personal:0,company:0,electricity_off:false,draft_missing:missing};
  }
  for(const key of SHIFT_DRAFT_NUMBERS){
    if(key==='vehicles'&&stockPhotos){draft.vehicles=0;continue;}
    if(Number.isNaN(draft[key])){missing.push(key);draft[key]=0;}
  }
  if(draft.summary){
    for(const [key] of SHIFT_SUMMARY_FIELDS){
      if(Number.isNaN(draft.summary[key])){missing.push(`summary.${key}`);draft.summary[key]=0;}
    }
  }
  if(draft.external_vehicles?.some(row=>!row.plate.trim()||!row.reason.trim())){
    missing.push('external_vehicles');
    draft.draft_external=draft.external_vehicles;
    draft.external_vehicles=draft.external_vehicles.filter(row=>row.plate.trim()&&row.reason.trim());
  }
  if(missing.includes('batteries')&&draft.charged>0){draft.draft_charged=draft.charged;draft.charged=0;}
  return {...draft,draft_missing:missing};
}

export function shiftFormIssues(input:ShiftInput,stockPhotos:boolean,ownershipCompact=false):ShiftFormIssue[] {
  const issues:ShiftFormIssue[]=[];
  if(!input.store_id)issues.push({message:'Chọn PGD.',section:'information',id:'shift-store'});
  if(!input.date)issues.push({message:'Chọn ngày báo cáo.',section:'information',id:'shift-date'});
  if(!input.staff.trim())issues.push({message:'Nhập nhân sự trực ca.',section:'information',id:'shift-staff'});
  if(input.headquarters_inventory){
    const h=input.headquarters_inventory;
    const count=(n:number|null,label:string,key:string)=>{
      if(n===null||!Number.isSafeInteger(n)||n<0||n>100000)
        issues.push({message:`${label} cần là số nguyên từ 0 đến 100.000. Điền 0 nếu không có.`,section:'inventory',id:'shift-'+key});
    };
    count(input.vehicles,'Xe lưu kho thực tế','vehicles');
    count(input.transfers,'Xe điều chuyển','transfers');
    for(const [key,label] of HQ_STOCK_FIELDS)count(h[key],label,key);
    if((h.pin15??0)+(h.pin24??0)>100000)issues.push({message:'Tổng số pin không được vượt 100.000.',section:'inventory',id:'shift-pin24'});
    if(input.notes.length>3000)issues.push({message:'Ghi chú tối đa 3.000 ký tự.',section:'inventory',id:'shift-notes'});
    return issues;
  }
  if (ownershipCompact && input.ownership_report) {
    return [...issues, ...ownershipEndShiftFieldIssues(input.ownership_report).map(({ key, message }) => ({
      message, section: 'ownership' as const, id: `ownership-${key}`,
    }))];
  }
  for(const field of SHIFT_DRAFT_NUMBERS){
    if(field==='vehicles'&&stockPhotos)continue;
    const n=input[field],{label,...position}=labels[field];
    if(!Number.isSafeInteger(n)||Number(n)<0||Number(n)>(position.section==='accounts'?1e12:100000)){
      issues.push({message:`${label} cần là số nguyên không âm. Điền 0 nếu thực tế bằng 0.`,id:`shift-${field}`,...position});
    }
  }
  if(input.charged>input.batteries)issues.push({message:'Số pin đầy phải bằng hoặc nhỏ hơn tổng số pin.',section:'inventory',inventory:'batteries',id:'shift-charged'});
  if(input.summary){
    for(const [key,label,currency] of SHIFT_SUMMARY_FIELDS){
      const n=key==='income_outside'&&input.summary[key]===undefined?0:input.summary[key];
      if(!Number.isSafeInteger(n)||n<0||n>(currency?1e12:100000))issues.push({message:`Nhập ${label.toLowerCase()}.`,section:'summary',id:`shift-summary-${key}`});
    }
  }
  if(input.external_vehicles?.some(row=>!row.plate.trim()||!row.reason.trim())){
    issues.push({message:'Điền biển số và lý do cho từng xe giữ bên ngoài.',section:'inventory',inventory:'vehicles',id:'shift-external-vehicles'});
  }
  const plates=input.external_vehicles?.map(row=>row.plate.toUpperCase().replace(/[^A-Z0-9]/g,'')).filter(Boolean)??[];
  if(new Set(plates).size!==plates.length)issues.push({message:'Mỗi xe giữ bên ngoài cần một biển số riêng.',section:'inventory',inventory:'vehicles',id:'shift-external-vehicles'});
  if(!input.electricity_off)issues.push({message:'Xác nhận đã tắt các thiết bị điện.',section:'safety',id:'shift-electricity-off'});
  if(input.ownership_report){
    try{validateOwnershipSubmission(input.ownership_report);}
    catch(error){issues.push({message:(error as Error).message,section:'ownership'});}
  }
  return issues;
}
