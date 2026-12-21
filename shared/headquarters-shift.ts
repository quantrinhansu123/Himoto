import type { ShiftInput, ShiftReportType } from './shift-reports';

export const HQ_SHIFT_DESCRIPTION = 'Kiểm kê xe lưu kho, xe điều chuyển, pin 1.5, pin 2.4 và sạc tại Trụ sở chính.';
export const HQ_SHIFT_TABS = [['inventory','Kiểm kê Trụ sở chính'],['information','Thông tin']] as const;
export const HQ_STOCK_FIELDS = [
  ['pin15', '3. Pin 1.5'],
  ['pin24', '4. Pin 2.4'],
  ['chargers', '5. Sạc'],
] as const;
export type HeadquartersInventory = Record<typeof HQ_STOCK_FIELDS[number][0],number|null>;

export function isHeadquartersEndShift(type:ShiftReportType|undefined,storeName?:string) {
  if(type==='mid_shift')return false;
  const name=(storeName||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
    .replace(/[^a-z0-9]+/g,' ').trim();
  return /(?:^| )tru so chinh(?: |$)/.test(name)||name==='tsc';
}

export function applyShiftStore(input:ShiftInput,storeName?:string):ShiftInput {
  if(!isHeadquartersEndShift(input.report_type,storeName)){
    if(!input.headquarters_inventory)return input;
    const next={...input};
    delete next.headquarters_inventory;
    return next;
  }
  return {...input,ownership_compact:undefined,ownership_report:undefined,
    headquarters_inventory:input.headquarters_inventory??{pin15:null,pin24:null,chargers:null}};
}

export function parseHeadquartersInventory(value:unknown):HeadquartersInventory {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==3)
    throw Error('Kiểm tra các mục kiểm kê Trụ sở chính.');
  const inventory=value as HeadquartersInventory;
  for(const [key,label] of HQ_STOCK_FIELDS){
    const n=inventory[key];
    if(n!==null&&(!Number.isSafeInteger(n)||n<0||n>100000))
      throw Error(`${label} cần là số nguyên từ 0 đến 100.000.`);
  }
  const {pin15,pin24,chargers}=inventory;
  if((pin15??0)+(pin24??0)>100000)throw Error('Tổng số pin không được vượt 100.000.');
  return {pin15,pin24,chargers};
}

export function headquartersTitle(date:string){
  return 'BÁO CÁO KIỂM KÊ TRỤ SỞ CHÍNH'+(date?' - Ngày '+date.split('-').reverse().join('/'):'');
}
function display(value:number|null|undefined){
  return value==null||!Number.isFinite(value)?'Chưa nhập':String(value);
}
export function shiftStockSummary(p:ShiftInput){
  const h=p.headquarters_inventory;
  const vehicles=p.draft_missing?.includes('vehicles')?null:p.vehicles;
  const pins=h&&(h.pin15===null||h.pin24===null)?null:p.batteries;
  return `${display(vehicles)} xe / ${display(pins)} pin`;
}
export function headquartersText(p:ShiftInput){
  const h=p.headquarters_inventory;
  return [
    headquartersTitle(p.date),
    '1. Xe lưu kho thực tế: '+display(p.draft_missing?.includes('vehicles')?null:p.vehicles),
    '2. Xe điều chuyển: '+display(p.draft_missing?.includes('transfers')?null:p.transfers),
    'Ghi chú: '+p.notes.trim(),
    ...HQ_STOCK_FIELDS.map(([key,label])=>label+': '+display(h?.[key])),
  ].join('\n');
}
