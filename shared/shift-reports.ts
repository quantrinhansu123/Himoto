import {parseHeadquartersInventory,type HeadquartersInventory} from './headquarters-shift';
import { parseExternalVehicles, type ExternalVehicle, type ShiftAudit, type ShiftMedia, type ShiftSnapshot } from './shift-audits';
import {parseOwnershipReport,type OwnershipReport} from './ownership-report';
import type { ShiftGpsAlertSummary, ShiftStockCapture } from './shift-stock-check';
export const SHIFT_PHOTOS = [
  ['vehicles', 'Ảnh kiểm kê xe'], ['batteries', 'Ảnh kiểm kê pin'],
  ['cash', 'Ảnh tiền mặt thực tế'], ['personal', 'Ảnh tài khoản cá nhân'],
  ['company', 'Ảnh tài khoản Công ty'], ['door', 'Ảnh khóa cửa'],
] as const;
export const SHIFT_SUMMARY_FIELDS = [
  ['contracts_total', 'Tổng số hợp đồng', false],
  ['contracts_completed', 'Hoàn thành', false],
  ['contracts_renting', 'Đang thuê', false],
  ['contracts_overdue', 'Quá hạn', false],
  ['income_total', 'Tổng thu thực tế', true],
  ['income_deposit', 'Tổng thu cọc', true],
  ['income_renewal', 'Tổng thu gia hạn', true],
  ['income_rental', 'Tổng thu phí thuê', true],
  ['income_outside', 'Thu ngoài của khách', true],
  ['expense_total', 'Tổng chi thực tế', true],
  ['deposit_refund', 'Tổng tiền cọc phải trả', true],
  ['early_refund', 'Tổng tiền hoàn lại do trả sớm', true],
  ['late_penalty', 'Tổng tiền phạt muộn', true],
] as const;
export const SHIFT_SUMMARY_GROUPS = [
  { title: 'Hợp đồng', fields: SHIFT_SUMMARY_FIELDS.slice(0, 4) },
  { title: 'Thu thực tế', fields: SHIFT_SUMMARY_FIELDS.slice(4, 9) },
  { title: 'Chi và các khoản liên quan', fields: SHIFT_SUMMARY_FIELDS.slice(9) },
] as const;
export type ShiftSummary = Record<typeof SHIFT_SUMMARY_FIELDS[number][0], number>;
export const SHIFT_REPORT_TYPE_LABELS = { mid_shift: 'Giữa ca', end_shift: 'Cuối ca' } as const;
export type ShiftReportType = keyof typeof SHIFT_REPORT_TYPE_LABELS;
export const shiftReportTypeLabel = (type?: ShiftReportType) => SHIFT_REPORT_TYPE_LABELS[type ?? 'end_shift'];
export const emptyShiftSummary = (): ShiftSummary => Object.fromEntries(SHIFT_SUMMARY_FIELDS.map(([key]) => [key, 0])) as ShiftSummary;
export const SHIFT_DRAFT_NUMBERS = ['vehicles','daily_vehicles','monthly_vehicles','other_vehicles','batteries','charged',
  'rented_batteries','transfers','cash','personal','company'] as const;
export type ShiftDraftField = 'staff' | 'external_vehicles' | typeof SHIFT_DRAFT_NUMBERS[number] | `summary.${keyof ShiftSummary}`;
const draftFields = new Set<string>(['staff','external_vehicles',...SHIFT_DRAFT_NUMBERS,...SHIFT_SUMMARY_FIELDS.map(([key])=>`summary.${key}`)]);
export interface ShiftInput {
  report_type?: ShiftReportType;
  ownership_report?:OwnershipReport;
  ownership_compact?:true;
  headquarters_inventory?:HeadquartersInventory;
  store_id: number; date: string; staff: string; vehicles: number; batteries: number;
  charged: number; transfers: number; cash: number; personal: number; company: number;
  rented_batteries?: number;
  electricity_off: boolean; notes: string;
  electrical_devices?: string;
  summary?: ShiftSummary;
  daily_vehicles?: number;
  monthly_vehicles?: number;
  external_vehicles?: ExternalVehicle[];
  other_vehicles?:number;
  draft_missing?:ShiftDraftField[];
  draft_charged?:number;
  draft_external?:ExternalVehicle[];
}
export interface ShiftReport {
  telegram?:{status:string;message_id:number|null;error_code:string|null}|null;
  id: number; store_name: string; payload: ShiftInput; status: 'draft' | 'submitted';
  revision: number; created_by_name: string; updated_at: string; photos: string[];
  media?:ShiftMedia[]; audit?:ShiftAudit|null; app_snapshot?:ShiftSnapshot|null;
  legacy_photos?:string[];
  stock_captures?: ShiftStockCapture[];
  gps_alerts?: ShiftGpsAlertSummary | null;
}
export function shiftVehicleTotal(input: Pick<ShiftInput, 'vehicles'|'daily_vehicles'|'monthly_vehicles'|'external_vehicles'|'other_vehicles'>): number | null {
  if(input.other_vehicles!==undefined&&(!Number.isSafeInteger(input.other_vehicles)||input.other_vehicles<0))return null;
  const counts = [input.vehicles, input.daily_vehicles, input.monthly_vehicles];
  return counts.every(value => Number.isSafeInteger(value) && Number(value) >= 0)
    ? counts.reduce<number>((sum, value) => sum + Number(value), 0) + (input.external_vehicles?.length??0) + (input.other_vehicles??0) : null;
}
export function parseShiftInput(raw: unknown): ShiftInput {
  if (!raw || typeof raw !== 'object') throw new Error('Thông tin báo cáo không hợp lệ.');
  const b = raw as Record<string, unknown>;
  if (b.report_type !== undefined && b.report_type !== 'mid_shift' && b.report_type !== 'end_shift') throw new Error('Loại báo cáo không hợp lệ.');
  if (b.ownership_compact !== undefined && (b.ownership_compact !== true || !b.ownership_report || b.report_type === 'mid_shift')) throw new Error('Mẫu báo cáo cuối ca thuê sở hữu không hợp lệ.');
  if (!Number.isSafeInteger(b.store_id) || Number(b.store_id) <= 0) throw new Error('Chọn PGD.');
  if (typeof b.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b.date) || !Number.isFinite(Date.parse(b.date)) || new Date(b.date).toISOString().slice(0, 10) !== b.date) throw new Error('Ngày báo cáo không hợp lệ.');
  if (typeof b.staff !== 'string' || !b.staff.trim() || b.staff.length > 1000) throw new Error('Nhập nhân sự trực ca (tối đa 1.000 ký tự).');
  if (typeof b.notes !== 'string' || b.notes.length > 5000 || typeof b.electricity_off !== 'boolean') throw new Error('Kiểm tra ghi chú và xác nhận an toàn.');
  if (b.draft_missing!==undefined&&(!Array.isArray(b.draft_missing)||b.draft_missing.length>draftFields.size||
      b.draft_missing.some(key=>typeof key!=='string'||!draftFields.has(key)))) throw new Error('Các mục chưa điền trong bản nháp không hợp lệ.');
  const missing=Array.isArray(b.draft_missing)?b.draft_missing:[];
  if(b.draft_charged!==undefined&&(!missing.includes('batteries')||!Number.isSafeInteger(b.draft_charged)||
     Number(b.draft_charged)<0||Number(b.draft_charged)>100000))throw Error('Số pin đầy trong bản nháp không hợp lệ.');
  if(b.draft_external!==undefined&&(!missing.includes('external_vehicles')||!Array.isArray(b.draft_external)||b.draft_external.length>100||
     b.draft_external.some(row=>!row||typeof row.plate!=='string'||row.plate.length>30||typeof row.reason!=='string'||row.reason.length>500))){
    throw Error('Dòng xe bên ngoài trong bản nháp không hợp lệ.');
  }
  if (b.electrical_devices !== undefined && (typeof b.electrical_devices !== 'string' || b.electrical_devices.length > 1000)) throw new Error('Danh sách thiết bị điện tối đa 1.000 ký tự.');
  if(b.headquarters_inventory!==undefined){
    if(b.report_type==='mid_shift'||b.ownership_report!==undefined||b.ownership_compact)
      throw Error('Mẫu kiểm kê Trụ sở chính chỉ dùng cho báo cáo cuối ca.');
    if(b.notes.length>3000)throw Error('Ghi chú Trụ sở chính tối đa 3.000 ký tự.');
    const inventory=parseHeadquartersInventory(b.headquarters_inventory);
    for(const key of ['vehicles','transfers']){
      if(!Number.isSafeInteger(b[key])||Number(b[key])<0||Number(b[key])>100000)
        throw Error('Số xe phải là số nguyên từ 0 đến 100.000.');
    }
    // Legacy report readers require these numeric keys. Only the counted
    // stock and transfers are observations on this template.
    return {store_id:Number(b.store_id),date:b.date,report_type:'end_shift',staff:b.staff.trim(),notes:b.notes.trim(),
      vehicles:Number(b.vehicles),transfers:Number(b.transfers),headquarters_inventory:inventory,
      batteries:(inventory.pin15??0)+(inventory.pin24??0),charged:0,cash:0,personal:0,company:0,electricity_off:false,
      ...(missing.length?{draft_missing:[...new Set(missing)] as ShiftDraftField[]}:{}),
    };
  }
  const numbers = ['vehicles', 'batteries', 'charged', 'transfers', 'cash', 'personal', 'company'] as const;
  for (const key of numbers) if (!Number.isSafeInteger(b[key]) || Number(b[key]) < 0 || Number(b[key]) > (['cash', 'personal', 'company'].includes(key) ? 1e12 : 100000)) throw new Error('Số lượng và số tiền phải là số nguyên không âm hợp lệ.');
  if (Number(b.charged) > Number(b.batteries)) throw new Error('Số pin đầy không được vượt tổng số pin.');
  if (b.rented_batteries !== undefined && (!Number.isSafeInteger(b.rented_batteries) || Number(b.rented_batteries) < 0 || Number(b.rented_batteries) > 100000)) throw new Error('Số pin đã cho thuê phải là số nguyên không âm hợp lệ.');
  const hasVehicleCounts = b.daily_vehicles !== undefined || b.monthly_vehicles !== undefined;
  if(b.other_vehicles!==undefined&&(!Number.isSafeInteger(b.other_vehicles)||Number(b.other_vehicles)<0||Number(b.other_vehicles)>100000))throw Error('Số xe khác phải là số nguyên không âm.');
  if (hasVehicleCounts) {
    for (const key of ['daily_vehicles','monthly_vehicles']) {
      if (!Number.isSafeInteger(b[key]) || Number(b[key]) < 0 || Number(b[key]) > 100000) throw new Error('Số xe cho thuê ngày và tháng phải là số nguyên không âm hợp lệ.');
    }
  }
  let summary: ShiftSummary | undefined;
  if (b.summary !== undefined) {
    if (!b.summary || typeof b.summary !== 'object' || Array.isArray(b.summary)) throw new Error('Thống kê hợp đồng và thu chi không hợp lệ.');
    const values = b.summary as Record<string, unknown>;
    const normalized: Record<string, number> = {};
    for (const [key, label, currency] of SHIFT_SUMMARY_FIELDS) {
      const value = key === 'income_outside' && values[key] === undefined ? 0 : values[key];
      if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > (currency ? 1e12 : 100000)) throw new Error(`${label} phải là số nguyên không âm hợp lệ.`);
      normalized[key] = Number(value);
    }
    summary = normalized as ShiftSummary;
  }
  return { store_id: Number(b.store_id), date: b.date, staff: b.staff.trim(), notes: b.notes.trim(), electricity_off: b.electricity_off,
    ...(missing.length?{draft_missing:[...new Set(missing)] as ShiftDraftField[]}:{}),
    ...(b.draft_charged!==undefined?{draft_charged:Number(b.draft_charged)}:{}),
    ...(Array.isArray(b.draft_external)?{draft_external:b.draft_external.map(row=>({plate:row.plate,reason:row.reason}))}:{}),
    ...(b.report_type !== undefined ? { report_type: b.report_type } : {}),
    ...(b.ownership_report!==undefined?{ownership_report:parseOwnershipReport(b.ownership_report)}:{}),
    ...(b.ownership_compact===true?{ownership_compact:true}:{}),
    ...(typeof b.electrical_devices === 'string' ? { electrical_devices: b.electrical_devices.trim() } : {}),
    ...(b.rented_batteries !== undefined ? { rented_batteries: b.rented_batteries } : {}),
    ...(b.external_vehicles!==undefined?{external_vehicles:parseExternalVehicles(b.external_vehicles)}:{}),
    ...(b.other_vehicles!==undefined?{other_vehicles:b.other_vehicles}:{}),

    ...Object.fromEntries(numbers.map(k => [k, b[k]])), ...(summary ? { summary } : {}),
    ...(hasVehicleCounts ? { daily_vehicles: b.daily_vehicles, monthly_vehicles: b.monthly_vehicles } : {}) } as ShiftInput;
}
