'use client';

import {applyShiftStore, shiftStockSummary, headquartersText, headquartersTitle, HQ_SHIFT_TABS, HQ_STOCK_FIELDS, HQ_SHIFT_DESCRIPTION, isHeadquartersEndShift} from '../../../shared/headquarters-shift';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Save, CheckCircle2, ClipboardList, RefreshCw } from 'lucide-react';
import {SHIFT_EXPORT_HEADERS,shiftExportRows} from '@/lib/management/filtered-list-export';
import { RowActionsMenu } from './RowActionsMenu';
import { FilteredExcelButton } from './FilteredExcelButton';
import { useManagement } from './ManagementProvider';
import { useReloadAction } from './ReloadButton';
import { abortAny, abortTimeout } from '@/lib/abort-signal';
import { vietnamDate } from '@/lib/management/duty-roster';
import { shiftApi as api,ShiftApiError,UnconfirmedSaveError,uploadShiftEvidence,type PendingShiftFile,type ShiftUpload } from '@/lib/management/shift-report-client';
import { ShiftEvidence } from './ShiftEvidence';
import { ShiftAuditPanel } from './ShiftAuditPanel';
import type { ShiftMedia } from '@/lib/management/shift-audits';
import { emptyShiftSummary, shiftVehicleTotal, parseShiftInput, shiftReportTypeLabel, SHIFT_SUMMARY_GROUPS, type ShiftInput, type ShiftReport, type ShiftReportType } from '@/lib/management/shift-reports';
import type { ShiftAutofillResult, ShiftAutofillSection } from '@/lib/management/shift-autofill';
import {blankOwnershipReport,isOwnershipEndShift,validateOwnershipSubmission} from '@/lib/management/ownership-report';
import {OwnershipReportFields} from './OwnershipReportFields';
import {ShiftTelegramStatus} from './ShiftTelegramStatus';
import {ShiftInventoryCheck} from './ShiftInventoryCheck';
import { OWNERSHIP_END_SHIFT_TABS, SHIFT_REPORT_TABS, SHIFT_REPORT_PROGRESS, SHIFT_REPORT_DESCRIPTION, matchesShiftReportProgress } from '../../../shared/shift-report-workflow';
import {compareShiftStock,unexplainedShiftStock,isShiftStockCheck,isShiftStockDay,type ShiftStockCapture,type ShiftStockCheck} from '../../../shared/shift-stock-check';
import {ShiftStockPanel, ShiftStockProofs} from './ShiftStockPanel';
import {ShiftReopenPanel} from './ShiftReopenPanel';
import {ShiftGpsAlerts} from './ShiftGpsAlerts';
import {blankEndShiftFields,selectShiftStore,restoreShiftDraft,serializeShiftDraft,shiftFormIssues,type ShiftFormIssue} from '@/lib/management/shift-report-fields';

const blank = (store = 0): ShiftInput => ({ store_id: store, date: vietnamDate(), staff: '', vehicles: 0, batteries: 0, charged: 0, rented_batteries: 0, transfers: 0, cash: 0, personal: 0, company: 0, electricity_off: false, notes: '', summary: emptyShiftSummary(), daily_vehicles: 0, monthly_vehicles: 0, other_vehicles: 0 });

const money = (value: number) => new Intl.NumberFormat('vi-VN').format(value) + ' đồng';
const REPORT_TABS = SHIFT_REPORT_TABS;
type ReportTab = typeof REPORT_TABS[number][0];
const INVENTORY_TABS = [['vehicles','Tổng kết xe'],['batteries','Pin cửa hàng'],['transfers','Xe điều chuyển']] as const;
type InventoryTab = typeof INVENTORY_TABS[number][0];
type SavedReport = Pick<ShiftReport,'id'|'revision'|'status'|'photos'|'media'|'legacy_photos'|'stock_captures'|'gps_alerts'>;

type SavePlan = {
  input: ShiftInput; submit: boolean; current: SavedReport | null; draftSaved: boolean;
  draftKey: string; submitKey: string;
  photos: ShiftUpload[];
};

const transferTime = new Intl.DateTimeFormat('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit'});
const transferReceivedTime = new Intl.DateTimeFormat('vi-VN',{
  timeZone:'Asia/Ho_Chi_Minh',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',
});
const transferStatuses = {
  pending: 'Đã đi · Chưa nhận',
  received: 'Đã nhận',
  rejected: 'Đã từ chối',
  cancelled: 'Đã hủy',
};

function ShiftTransferList({store,date,autofilled}: {store:number;date:string;autofilled?:ShiftAutofillResult}) {
  const [loaded,setLoaded] = useState<ShiftAutofillResult>();
  const [error,setError] = useState('');
  useEffect(()=>{
    if (!store || !date || autofilled) return;
    const controller = new AbortController();
    const query = new URLSearchParams({store_id:String(store),date,section:'transfers'});
    api<ShiftAutofillResult>(`/api/auth/shift-reports/autofill?${query}`,{signal:controller.signal})
      .then(result=>{
        if (result.store_id!==store || result.date!==date || !Array.isArray(result.transfers)) throw new Error('Danh sách điều chuyển trả về không hợp lệ.');
        if (!controller.signal.aborted) setLoaded(result);
      })
      .catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error ? cause.message : 'Không tải được danh sách điều chuyển.');});
    return ()=>controller.abort();
  },[store,date,autofilled]);
  const transfers = (autofilled ?? loaded)?.transfers;
  if (!store || !date) return <p>Chọn PGD và ngày báo cáo để xem danh sách xe điều chuyển.</p>;
  if (!transfers) return error ? <p className="mg-field-error" role="alert">{error}</p> : <p role="status">Đang tải xe điều chuyển…</p>;
  const outgoing = transfers.filter(item=>item.direction==='out').length;
  const headers = ['Biển số', 'Chiều', 'Cơ sở đi', 'Cơ sở đến', 'Giờ chuyển', 'Trạng thái'];
  return <section className="shift-transfer-list" aria-label="Danh sách xe điều chuyển">
    <h4>Danh sách xe điều chuyển</h4>
    <p>{new Set(transfers.map(item=>item.vehicle_id)).size} xe · {outgoing} lượt đi · {transfers.length-outgoing} lượt đến</p>
    <FilteredExcelButton disabled={!transfers.length} filename={`himoto-xe-dieu-chuyen-${store}-${date}`}
      headers={[...headers, 'Giờ xác nhận']} getRows={() => transfers.map(item => [
        item.plate, item.direction === 'out' ? 'Đi' : 'Đến', item.from, item.to,
        transferTime.format(new Date(item.at)), transferStatuses[item.status],
        item.resolved_at ? transferReceivedTime.format(new Date(item.resolved_at)) : null,
      ])}/>
    {transfers.length>0 && <div className="mg-table-scroll" tabIndex={0} role="region" aria-label="Bảng xe điều chuyển">
      <table className="mg-table">
        <thead><tr>{headers.map(label=><th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{transfers.map(item=><tr key={item.id}>
          <td><strong>{item.plate || '—'}</strong></td>
          <td>{item.direction==='out'?'Đi':'Đến'}</td>
          <td>{item.from || '—'}</td><td>{item.to || '—'}</td>
          <td><time dateTime={item.at}>{transferTime.format(new Date(item.at))}</time></td>
          <td><span className="shift-transfer-status" data-status={item.status}>{transferStatuses[item.status]}</span>
            {item.resolved_at && <time className="shift-transfer-resolved" dateTime={item.resolved_at}>{transferReceivedTime.format(new Date(item.resolved_at))}</time>}
          </td>
        </tr>)}</tbody>
      </table>
    </div>}
  </section>;
}

export function ShiftReportsPage({ reportType = 'end_shift' }: { reportType?: ShiftReportType }) {
  const midShift = reportType === 'mid_shift';
  const title = midShift ? 'Báo cáo giữa ca' : 'Báo cáo Hết ca';
  const [tab, setTab] = useState<ReportTab>('information');
  const [inventoryTab, setInventoryTab] = useState<InventoryTab>('vehicles');
  const { dataset, selectedStore, can, notify, accessUser, error: directoryError } = useManagement();
  const [rows, setRows] = useState<ShiftReport[]>([]), [loading, setLoading] = useState(true), [retry, setRetry] = useState(0);
  useReloadAction(useCallback(() => setRetry(n => n + 1), []));
  const [editing, setEditing] = useState(false), [input, setInput] = useState<ShiftInput>(() => blank());
  const [showList, setShowList] = useState(true);
  const [record, setRecord] = useState<SavedReport | null>(null);
  const [files, setFiles] = useState<Record<string,PendingShiftFile>>({});
  const [workflow,setWorkflow]=useState<'pgd'|'audit'>('pgd'),[auditTarget,setAuditTarget]=useState<ShiftReport|null>(null);
  const [auditOpened,setAuditOpened]=useState(false);
  const [historyDate,setHistoryDate]=useState(''),[historyStatus,setHistoryStatus]=useState('all');
  const pendingDelete=useRef<{file:ShiftMedia;key:string;revision:number}|null>(null);
  const [busy, setBusy] = useState(false), [busyAction, setBusyAction] = useState<'draft'|'submit'|null>(null), [saveStatus, setSaveStatus] = useState(''), [error, setError] = useState(''), [listError, setListError] = useState('');
  const [issues,setIssues]=useState<ShiftFormIssue[]>([]);
  const [duplicate,setDuplicate]=useState(false);
  const issueList=useRef<HTMLDivElement>(null);
  const errorRef=useRef<HTMLParagraphElement>(null);
  useEffect(()=>{if(error)requestAnimationFrame(()=>{errorRef.current?.scrollIntoView({block:'nearest'});});},[error]);
  const lock = useRef(false);
  const stockLock = useRef(false);
  const stockPhotos = useRef(false);
  const [stockBlocking,setStockBlocking] = useState(false);
  const [stockHasPhoto,setStockHasPhoto] = useState(false);
  const rememberStockPhotos = useCallback((value:boolean)=>{
    stockPhotos.current=value;
    setStockHasPhoto(value);
  },[]);
  const pendingSave = useRef<SavePlan | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [autofilled, setAutofilled] = useState<Partial<Record<ShiftAutofillSection, ShiftAutofillResult>>>({});
  const fillController = useRef<AbortController | null>(null);
  const autoStarted=useRef(new Set<string>());
  useEffect(() => () => fillController.current?.abort(), []);
  const writable = can('contracts.draft') || can('finance.write');
  const readonly = !writable || record?.status === 'submitted';
  const stores = dataset?.stores || [];
  const compact = readonly ? input.ownership_compact === true : isOwnershipEndShift(input, stores.find(s=>s.id===input.store_id)?.kind);
  const hq=input.headquarters_inventory;
  const headquartersPage = editing && !showList ? !!hq : isHeadquartersEndShift(reportType,stores.find(s=>String(s.id)===selectedStore)?.name);
  const formTabs = hq ? HQ_SHIFT_TABS : compact ? OWNERSHIP_END_SHIFT_TABS : REPORT_TABS;
  const stockPhotosRequired = !hq && !compact && (input.report_type ?? 'end_shift') === 'end_shift' &&
    (isShiftStockDay(input.date) || record?.stock_captures !== undefined);
  const inventoryValues = !readonly && stockPhotosRequired ? {...input,vehicles:record?.stock_captures?.length ?? 0} : input;
  const historyForStore = rows.filter(row => row.payload.store_id === input.store_id);
  const deviceOptions = Array.from(new Set([
    'Đèn chiếu sáng, quạt, điều hòa, máy tính, bộ sạc pin',
    ...historyForStore.map(row => row.payload.electrical_devices?.trim()).filter((value): value is string => Boolean(value)),
  ]));
  const noteOptions = Array.from(new Set(['Không', ...historyForStore.map(row => row.payload.notes.trim()).filter(Boolean)]));
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setListError('');
    const query=new URLSearchParams({report_type:reportType,...selectedStore!=='all'?{store_id:selectedStore}:{},...historyDate?{date:historyDate}:{}});
    api<ShiftReport[]>(`/api/auth/shift-reports?${query}`, { signal: controller.signal })
      .then(data => { if (!Array.isArray(data)) throw new Error('Không tải được danh sách báo cáo. Vui lòng thử lại.'); if (!controller.signal.aborted) setRows(data); }).catch(e => { if (!controller.signal.aborted) setListError(e.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });

    return () => controller.abort();
  }, [selectedStore,retry,historyDate,reportType]);
  const dirty = useRef(false);
  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      if (dirty.current || lock.current || stockLock.current || stockPhotos.current) { event.preventDefault(); event.returnValue = ''; }
    };
    const navigate = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
      const url = new URL(link.href, window.location.href);
      if (!['http:','https:'].includes(url.protocol) || (url.origin === location.origin && url.pathname === location.pathname && url.search === location.search)) return;
      if (lock.current || stockLock.current || ((dirty.current||stockPhotos.current) && !window.confirm('Báo cáo có dữ liệu hoặc ảnh chưa lưu. Rời trang và bỏ các thay đổi?'))) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    };
    window.addEventListener('beforeunload',leave);
    document.addEventListener('click',navigate,true);
    return () => { window.removeEventListener('beforeunload',leave); document.removeEventListener('click',navigate,true); };
  }, []);
  function open(row?: ShiftReport) {
    if (stockLock.current) return false;
    if (stockHasPhoto && row?.id!==record?.id && !window.confirm('Bỏ ảnh đang chụp để mở báo cáo khác?')) return false;
    if (dirty.current && !window.confirm('Có thay đổi chưa lưu. Bỏ thay đổi để mở báo cáo khác?')) return false;
    if (row?.id!==record?.id) rememberStockPhotos(false);
    dirty.current = false;
    const empty={...blank(selectedStore==='all'?0:Number(selectedStore)),report_type:reportType,staff:accessUser?.name.trim()??''};
    const storeKind=stores.find(s=>s.id===(row?.payload.store_id??empty.store_id))?.kind;
    const next=row ? restoreShiftDraft({...row.payload,...(row.status==='draft'?{
      rented_batteries:row.payload.rented_batteries??0,daily_vehicles:row.payload.daily_vehicles??0,monthly_vehicles:row.payload.monthly_vehicles??0,
      other_vehicles:row.payload.other_vehicles??0,summary:row.payload.summary??emptyShiftSummary(),
    }:{})}) : reportType==='end_shift'?blankEndShiftFields(empty):empty;
    if(!row&&storeKind==='lease_to_own')next.ownership_report=blankOwnershipReport();
    const openCompact=row?.status==='submitted'?next.ownership_compact===true:isOwnershipEndShift(next,storeKind);
    if(openCompact&&!next.staff.trim())next.staff=accessUser?.name.trim()??'';
    const opened=row?.status==='submitted'||!writable?next:
      applyShiftStore(next,stores.find(s=>s.id===next.store_id)?.name??row?.store_name);
    setInput(opened);
    autoStarted.current.clear();pendingDelete.current=null;setAuditTarget(row?.status==='submitted'?row:null);setAuditOpened(false);setWorkflow('pgd');
    pendingSave.current = null; setUnconfirmed(false);
    setRecord(row || null); setFiles({}); setError(''); setIssues([]); setDuplicate(false); setEditing(true); setShowList(false); setTab(opened.headquarters_inventory?'inventory':openCompact?'ownership':'information'); setInventoryTab('vehicles'); setAutofilled({});
    return true;

  }
  function visitIssue(issue:ShiftFormIssue){
    setTab(issue.section);
    if(issue.inventory)setInventoryTab(issue.inventory);
    requestAnimationFrame(()=>{
      const field=document.getElementById(issue.id||`shift-panel-${issue.section}`);
      if(field instanceof HTMLDetailsElement)field.open=true;
      field?.closest('details')?.setAttribute('open','');
      field?.focus();
      field?.scrollIntoView({block:'nearest'});
    });
  }
  function showIssues(missing:ShiftFormIssue[]){
    setIssues(missing);
    requestAnimationFrame(()=>{
      issueList.current?.focus();
      issueList.current?.scrollIntoView({block:'nearest'});
    });
  }
  async function openExisting() {
    if(!input.store_id||!input.date||busy)return;
    setBusy(true);
    try{
      const params=new URLSearchParams({store_id:String(input.store_id),date:input.date,report_type:reportType});
      const existing=await api<ShiftReport[]>(`/api/auth/shift-reports?${params}`);
      if(!existing[0])throw Error('Chưa tìm thấy báo cáo đã có. Tải lại danh sách để kiểm tra.');
      open(existing[0]);
    }catch(error){setError((error as Error).message);}
    finally{setBusy(false);}
  }
  function acceptStock(from:number,revision:number,captures:ShiftStockCapture[]) {
    setRecord(current=>current?.id===record?.id && current?.revision===from
      ? {...current,revision,stock_captures:captures} : current);
    setRows(previous=>previous.map(row=>row.id===record?.id && row.revision===from
      ? {...row,revision,stock_captures:captures,payload:{...row.payload,vehicles:captures.length}} : row));
    setInput(current=>({...current,vehicles:captures.length}));
    setRetry(value=>value+1);
  }
  function update<K extends keyof ShiftInput>(key: K, value: ShiftInput[K]) { dirty.current = true;
    if(key==='store_id'||key==='date')autoStarted.current.clear();
    if(key==='store_id'){
      const store=stores.find(s=>s.id===value);
      const next=selectShiftStore(input,Number(value),store);
      setIssues([]);setError('');setInput(next);
      if(next.headquarters_inventory)setTab('inventory');
      return;
    }
    setInput(current => ({ ...current, [key]: value,
    ...(key==='date'?{summary:emptyShiftSummary(),ownership_report:current.ownership_report?blankOwnershipReport():undefined}:{}),
  })); }
  async function autofill(section: ShiftAutofillSection,silent=false) {
    if (lock.current || stockLock.current || readonly || unconfirmed) return;
    if (!input.store_id || !input.date) { setTab('information'); setError('Chọn PGD và ngày báo cáo ở tab Thông tin trước khi tự điền.'); return; }
    const controller = new AbortController(); fillController.current = controller;
    const store = input.store_id, date = input.date;
    lock.current = true; setBusy(true); setError('');
    try {
      const params = new URLSearchParams({ store_id: String(store), date, section });
      const response = await fetch(`/api/auth/shift-reports/autofill?${params}`, { cache: 'no-store', credentials: 'same-origin', signal: abortAny([controller.signal, abortTimeout(60_000)]) });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.data) throw new Error(body?.message || 'Không tải được số liệu từ DB. Các giá trị đang nhập được giữ nguyên.');
      const result = body.data as ShiftAutofillResult;
      if (controller.signal.aborted) return;
      if (result.store_id !== store || result.date !== date || result.section !== section) throw new Error('Dữ liệu trả về không đúng PGD/ngày đang chọn.');
      const inventory = section === 'inventory' ? result.inventory : undefined;
      if (section === 'inventory' && !inventory) throw new Error('DB chưa trả về số liệu kiểm kê xe. Vui lòng thử lại.');
      const values = inventory ? {
        vehicles: inventory.stock_vehicles,
        daily_vehicles: inventory.daily_vehicles,
        monthly_vehicles: inventory.monthly_vehicles,
        other_vehicles: inventory.other_vehicles,
      } : result.values;
      setInput(current => {
        if(current.store_id!==store||current.date!==date)return current;
        const ownership=result.values.ownership_report;
        if(ownership&&current.ownership_report){for(const key of current.ownership_report.manual)ownership.values[key]=current.ownership_report.values[key];ownership.manual=[...current.ownership_report.manual];}
        return {...current,...values};
      });
      if (Object.keys(values).length) dirty.current = true;
      setAutofilled(current => ({ ...current, [section]: result }));
      if(!silent)notify(Object.keys(values).length ? 'Đã tự điền dữ liệu. Kiểm tra số liệu trước khi lưu báo cáo.' : 'Chưa có dữ liệu phù hợp để tự điền. Xem thông báo tại tab.');
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không lấy được dữ liệu.'); }
    finally { lock.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  const autoFillAction=useRef(autofill);autoFillAction.current=autofill;
  const ownershipEnabled=Boolean(input.ownership_report);
  useEffect(()=>{
    if(hq||!editing||readonly||record?.id||!input.store_id||!input.date||unconfirmed)return;
    const sections:ShiftAutofillSection[]=[...(compact?[]:['summary' as const]),...(ownershipEnabled?['ownership' as const]:[])];
    const pending=sections.filter(section=>!autoStarted.current.has(`${input.store_id}:${input.date}:${section}`));
    for(const section of pending)autoStarted.current.add(`${input.store_id}:${input.date}:${section}`);
    void(async()=>{for(const section of pending)await autoFillAction.current(section,true);})();
  },[editing,readonly,record?.id,input.store_id,input.date,ownershipEnabled,compact,unconfirmed,hq]);
  function renderAutofill(section: ShiftAutofillSection) {
    const result = autofilled[section];
    const visible = result?.store_id === input.store_id && result.date === input.date;
    return <div className="shift-autofill">
      {!readonly && <button type="button" className="mg-button" disabled={busy || unconfirmed} onClick={() => void autofill(section)}><RefreshCw size={16}/>{busy ? 'Đang xử lý…' : section === 'inventory' || compact && section === 'ownership' ? 'Lấy số liệu xe' : 'Tự điền từ DB'}</button>}
      {visible && section === 'inventory' && result.inventory && <p role="status">
        {Object.keys(result.values).length ? 'Đã điền số xe vào các ô kiểm kê.' :
          'Đã điền theo hiện trạng xe lúc tải. Kiểm tra lại số liệu thực tế của ngày báo cáo trước khi lưu.'}
      </p>}
      {visible && section !== 'inventory' && !compact && <div role="status"><small>Cập nhật {new Date(result.read_at).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false })}</small>{result.sources.map(text => <p key={text}>{text}</p>)}{result.notices.length > 0 && <ul>{result.notices.map(text => <li key={text}>{text}</li>)}</ul>}</div>}
    </div>;
  }
  async function save(submit: boolean) {
    if (lock.current || stockLock.current) return;
    if(pendingDelete.current){await removeEvidence(pendingDelete.current.file);return;}
    setError('');
    setIssues([]);setDuplicate(false);
    if (!pendingSave.current) {
      const missing=submit&&!midShift?shiftFormIssues(input,stockPhotosRequired,compact):[];
      if(submit&&stockPhotosRequired){
        const message=(text:string):ShiftFormIssue=>({message:text,section:'inventory',inventory:'vehicles',id:'shift-stock-check'});
        if(stockHasPhoto)missing.push(message('Quét và lưu hoặc bỏ ảnh đang chụp trước khi chốt báo cáo.'));
        else if(!record)missing.push(message('Lưu nháp để mở kiểm kê bằng ảnh xe Lưu kho.'));
        else {
          lock.current=true;setBusy(true);setBusyAction('submit');setSaveStatus('Đang đối chiếu ảnh xe lưu kho…');
          try{
            const check=await api<ShiftStockCheck>(`/api/auth/shift-reports/${record.id}/stock-photos`);
            if(!isShiftStockCheck(check)||check.revision!==record.revision)throw Error('Kiểm kê đã thay đổi. Mở lại báo cáo để đối chiếu.');
            const result=compareShiftStock(check.expected,check.captures);
            result.missing=unexplainedShiftStock(result.missing,input.external_vehicles);
            if(result.missing.length||result.unexpected.length){
              const plates=result.missing.map(vehicle=>vehicle.license||vehicle.name||`#${vehicle.id}`);
              missing.push(message([
                result.missing.length?`Thiếu ảnh ${result.missing.length} xe (${plates.slice(0,6).join(', ')}${plates.length>6?', …':''}). Bổ sung ảnh hoặc ghi biển số và lý do ở mục xe giữ bên ngoài.`:'',
                result.unexpected.length?`Có ${result.unexpected.length} ảnh lệch kho cần đối chiếu.`:'',
              ].filter(Boolean).join(' ')));
            }
          }catch(error){missing.push(message((error as Error).message));}
          finally{lock.current=false;setBusy(false);setBusyAction(null);setSaveStatus('');}
        }
      }
      if(missing.length){showIssues(missing);return;}
      const data=midShift?input:serializeShiftDraft(input,stockPhotosRequired,accessUser?.name??'',compact);
      try {
        parseShiftInput(data);
        if(submit&&midShift){
          if(data.ownership_report)validateOwnershipSubmission(data.ownership_report);
          if(!data.electricity_off){setTab('safety');throw new Error('Xác nhận đã tắt thiết bị điện trước khi chốt.');}
        }
      } catch (e) { setError((e as Error).message); return; }
      if (submit && !window.confirm(hq?headquartersText(data)+'\n\nChốt và gửi báo cáo vào nhóm Telegram của Trụ sở chính?':input.ownership_report?'Chốt và gửi báo cáo thuê sở hữu cùng các ảnh minh chứng vào nhóm Telegram? Báo cáo và ảnh sẽ được khóa.':`Chốt báo cáo ${shiftReportTypeLabel(input.report_type).toLowerCase()}? Báo cáo và ảnh sẽ được khóa sau khi chốt.`)) return;
      const pendingPhotos = Object.entries(files).map(([key,item]) => ({ slot:item.category, file:item.file, key, gps:item.gps, saved: false }));
      pendingSave.current = { input:data, submit, current: record, draftSaved: Boolean(submit && record && pendingPhotos.length === 0), draftKey: crypto.randomUUID(), submitKey: crypto.randomUUID(),
        photos: pendingPhotos };
    }
    const plan = pendingSave.current;
    dirty.current = true;
    lock.current = true; setBusy(true); setBusyAction(plan.submit ? 'submit' : 'draft');
    try {
      if (!plan.draftSaved) {
        setSaveStatus('Đang lưu bản nháp báo cáo…');
        const result = await api<{id:number;revision:number}>('/api/auth/shift-reports', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-shift-request-id': plan.draftKey }, body: JSON.stringify({ id: plan.current?.id, revision: plan.current?.revision, payload: plan.input, status: 'draft' }) });
        plan.current = { ...result, status: 'draft', photos: plan.current?.photos || [],media:plan.current?.media||[],legacy_photos:plan.current?.legacy_photos||[],stock_captures:plan.current?.stock_captures }; plan.draftSaved = true; setRecord(plan.current);
      }
      const totalFiles = plan.photos.length;
      for (let index = 0; index < plan.photos.length; index++) {
        const item = plan.photos[index];
        if (item.saved) continue;
        const prefix = `Tệp ${index + 1}/${totalFiles}: `;
        setSaveStatus(`${prefix}Đang chuẩn bị…`);
        const uploaded=await uploadShiftEvidence(plan.current!.id,plan.current!.revision,'pgd',item,message=>setSaveStatus(`${prefix}${message}`));
        plan.current = { ...plan.current!, revision: uploaded.revision, media:[...(plan.current!.media||[]),uploaded.media],photos: Array.from(new Set([...plan.current!.photos,...(uploaded.media.mime_type.startsWith('image/')?[item.slot]:[])])) }; item.saved = true; setRecord(plan.current);
        setFiles(previous => { const next = { ...previous }; delete next[item.key]; return next; });
      }
      if (plan.submit) {
        setSaveStatus('Đang chốt và gửi báo cáo…');
        const completed = await api<{id:number;revision:number;vehicles?:number;ownership_report?:ShiftInput['ownership_report']}>('/api/auth/shift-reports', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-shift-request-id': plan.submitKey }, body: JSON.stringify({ id: plan.current!.id, revision: plan.current!.revision, payload: plan.input, status: 'submitted' }) });
        setInput(current=>({...current,ownership_compact:plan.input.ownership_compact,ownership_report:completed.ownership_report??current.ownership_report,vehicles:completed.vehicles??current.vehicles}));
        plan.current = { ...plan.current!, ...completed, status: 'submitted' }; setRecord(plan.current);
        setAuditTarget({...plan.current,payload:{...plan.input,vehicles:completed.vehicles??plan.input.vehicles},store_name:stores.find(s=>s.id===plan.input.store_id)?.name||'PGD',created_by_name:'PGD',updated_at:new Date().toISOString()});
      }
      pendingSave.current = null; setUnconfirmed(false);
      dirty.current = false; notify(plan.submit ? 'Đã chốt báo cáo cuối ca.' : 'Đã lưu nháp báo cáo và ảnh.');
    } catch (e) {
      const uncertain = e instanceof UnconfirmedSaveError;
      if (!uncertain) pendingSave.current = null;
      setUnconfirmed(uncertain);
      if(e instanceof ShiftApiError&&e.code==='SHIFT_REPORT_EXISTS')setDuplicate(true);
      if(e instanceof ShiftApiError&&e.code==='SHIFT_STOCK_INCOMPLETE'){
        showIssues([{message:e.message,section:'inventory',inventory:'vehicles',id:'shift-stock-check'}]);
      }
      setError((e as Error).message + (uncertain ? ' Bấm “Thử lại thao tác lưu” để tiếp tục. Dữ liệu và ảnh đang được giữ nguyên.' : ' Các phần đã lưu được giữ lại; kiểm tra trước khi thử lại.'));
    }
    finally { lock.current = false; setBusy(false); setBusyAction(null); setSaveStatus(''); setRetry(n => n + 1); }
  }
  async function removeEvidence(file:ShiftMedia){
    if(!record||lock.current||stockLock.current)return;
    if(!pendingDelete.current&&!window.confirm('Xóa minh chứng kiểm kê này?'))return;
    pendingDelete.current??={file,key:crypto.randomUUID(),revision:record.revision};
    lock.current=true;setBusy(true);dirty.current=true;setError('');
    try{
      const item=pendingDelete.current;
      const saved=await api<{revision:number}>(file.url,{method:'DELETE',headers:{'x-shift-request-id':item.key,'x-report-revision':String(item.revision),'x-shift-category':file.category,'x-shift-stage':'pgd'}});
      const media=(record.media||[]).filter(m=>m.id!==file.id);
      setRecord({...record,revision:saved.revision,media,photos:Array.from(new Set([...(record.legacy_photos||[]),...media.filter(m=>m.stage==='pgd'&&m.mime_type.startsWith('image/')).map(m=>m.category)]))});
      pendingDelete.current=null;setUnconfirmed(false);
    }catch(e){const unknown=e instanceof UnconfirmedSaveError;if(!unknown)pendingDelete.current=null;setUnconfirmed(unknown);setError((e as Error).message);}
    finally{lock.current=false;setBusy(false);setRetry(n=>n+1);}
  }
  const numeric = (key: 'vehicles'|'batteries'|'charged'|'rented_batteries'|'transfers'|'cash'|'personal'|'company'|'daily_vehicles'|'monthly_vehicles'|'other_vehicles', label: string, currency = false) => <div className="mg-field"><label htmlFor={'shift-'+key}>{label}</label><input id={'shift-'+key} type="number" min="0" max={currency ? 1e12 : 100000} step="1" value={input[key] === undefined || Number.isNaN(input[key]) ? '' : input[key]} onChange={e => update(key,e.target.value === '' ? (midShift&&['daily_vehicles','monthly_vehicles','other_vehicles'].includes(key)?undefined:NaN) : Number(e.target.value))}/>{currency && Number.isFinite(input[key]) && <small>{money(input[key]!)}</small>}</div>;
  const legacyMedia:ShiftMedia[]=(record?.legacy_photos||[]).map(slot=>({id:'legacy:'+slot,category:slot,stage:'pgd',mime_type:'image/jpeg',filename:'Ảnh đã lưu trước đây',url:`/api/auth/shift-reports/${record!.id}/photos/${slot}`}));
  const renderPhotos = (slots: readonly string[], balancePhoto=false) => <ShiftEvidence slots={slots} balancePhoto={balancePhoto} media={[...legacyMedia,...(record?.media||[]).filter(m=>m.stage==='pgd')]} pending={files} readonly={readonly} disabled={busy||unconfirmed} onFiles={value=>{dirty.current=true;setFiles(value);}} onDelete={file=>void removeEvidence(file)}/>;
  const filterHistory=(list:ShiftReport[])=>list.filter(row=>matchesShiftReportProgress(row,historyStatus));
  const visibleRows=filterHistory(rows);
  async function exportHistory() {
    const params=new URLSearchParams({all:'1',report_type:reportType});
    if(selectedStore!=='all')params.set('store_id',selectedStore);
    if(historyDate)params.set('date',historyDate);
    const result=await api<ShiftReport[]>(`/api/auth/shift-reports?${params}`);
    if(!Array.isArray(result))throw new Error('Không tải được danh sách báo cáo.');
    return shiftExportRows(filterHistory(result));
  }
  return <section className="mg-page"><div className="mg-page-content shift-reports">
    <div className="mg-page-heading"><div><div className="mg-eyebrow">VẬN HÀNH PGD</div><h1>{title}</h1><p>{midShift ? 'Kiểm kê xe, pin và tiền tại thời điểm giữa ca.' : headquartersPage ? HQ_SHIFT_DESCRIPTION : SHIFT_REPORT_DESCRIPTION}</p></div><div className="mg-heading-actions"><FilteredExcelButton disabled={loading || Boolean(listError)} filename={midShift ? "himoto-bao-cao-giua-ca" : "himoto-bao-cao-het-ca"} headers={SHIFT_EXPORT_HEADERS} getRows={exportHistory}/><button className="mg-button" disabled={busy || loading} onClick={() => setRetry(n => n+1)}><RefreshCw size={16}/>Làm mới</button>{writable && <button className="mg-button mg-button-primary" disabled={busy || stockBlocking || unconfirmed || !stores.length} onClick={() => open()}><Plus size={16}/>Tạo báo cáo</button>}</div></div>
    {directoryError && <p role="alert">{directoryError}</p>}
    <div className="shift-view-navigation" aria-label="Danh sách và chi tiết báo cáo">
      <button type="button" className={'mg-button'+(showList ? ' mg-button-primary' : '')} aria-pressed={showList} disabled={busy || stockBlocking || unconfirmed} onClick={() => setShowList(true)}><ClipboardList size={16}/>Danh sách báo cáo{!loading && !listError ? ` (${rows.length})` : ''}</button>
      {editing && <button type="button" className={'mg-button'+(!showList ? ' mg-button-primary' : '')} aria-pressed={!showList} disabled={busy} onClick={() => setShowList(false)}>{record?.status === 'submitted' ? 'Chi tiết báo cáo' : 'Tiếp tục soạn báo cáo'}</button>}
    </div>
    {editing&&!showList&&auditTarget&&<div className="shift-workflow" role="group" aria-label="Bước báo cáo"><button type="button" className="mg-button" aria-pressed={workflow==='pgd'} onClick={()=>setWorkflow('pgd')}>1. PGD kiểm kê</button><button type="button" className="mg-button" aria-pressed={workflow==='audit'} onClick={()=>{setAuditOpened(true);setWorkflow('audit');}}>2. KTNB đối soát</button></div>}
    {editing && <form hidden={showList||workflow!=='pgd'} className="mg-data-panel shift-form" noValidate onSubmit={e => { e.preventDefault(); void save(false); }}>
      <div className="shift-form-title"><ClipboardList size={22}/><div><h2>{hq?headquartersTitle(input.date):<>BÁO CÁO KIỂM KÊ PGD{compact?' THUÊ SỞ HỮU':''}{input.date ? ' - NGÀY '+input.date.split('-').reverse().join('/') : ''}</>}</h2><p>{record?.status === 'submitted' ? 'Đã chốt · Chỉ xem' : compact ? 'Bản nháp' : stockPhotosRequired ? 'Bản nháp · Xe thiếu ảnh cần ghi biển số và lý do ở mục xe giữ bên ngoài' : 'Bản nháp · Ảnh đính kèm không bắt buộc'}</p></div></div>
      {record?.status==='submitted'&&!showList&&workflow==='pgd'&&<ShiftTelegramStatus key={record.id} id={record.id} canSend={writable}/>}
      <ShiftGpsAlerts alerts={record?.gps_alerts} />
      {!!issues.length&&<div ref={issueList} tabIndex={-1} className="mg-billing-reminder shift-missing-fields" role="alert">
        <strong>Mục cần bổ sung trước khi chốt</strong>
        <ul>{issues.map(issue=><li key={issue.message}><button type="button" className="mg-button" onClick={()=>visitIssue(issue)}>{issue.message}</button></li>)}</ul>
      </div>}
      {duplicate&&<button type="button" className="mg-button" disabled={busy} onClick={()=>void openExisting()}>Mở báo cáo đã có</button>}
      <div className="shift-tabs" role="tablist" aria-label="Các phần báo cáo cuối ca">{formTabs.map(([key,label], index) => <button key={key} id={'shift-tab-'+key} type="button" role="tab" aria-selected={tab === key} aria-controls={'shift-panel-'+key} tabIndex={tab === key ? 0 : -1} disabled={stockBlocking && tab!==key} onClick={() => setTab(key)} onKeyDown={event => {
        if (stockBlocking) return;
        const next = event.key === 'ArrowRight' ? (index+1)%formTabs.length : event.key === 'ArrowLeft' ? (index+formTabs.length-1)%formTabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? formTabs.length-1 : -1;
        if (next >= 0) { event.preventDefault(); setTab(formTabs[next][0]); document.getElementById('shift-tab-'+formTabs[next][0])?.focus(); }
      }}>{label}</button>)}</div>
      {!hq && tab === 'inventory' && <div className="shift-tabs shift-inventory-tabs" role="tablist" aria-label="Các mục kiểm kê">{INVENTORY_TABS.map(([key,label],index) => <button key={key} id={'shift-inventory-tab-'+key} type="button" role="tab" aria-selected={inventoryTab === key} aria-controls={'shift-inventory-panel-'+key} tabIndex={inventoryTab === key ? 0 : -1} disabled={stockBlocking && inventoryTab!==key} onClick={() => setInventoryTab(key)} onKeyDown={event => {
        if (stockBlocking) return;
        const next = event.key === 'ArrowRight' ? (index+1)%INVENTORY_TABS.length : event.key === 'ArrowLeft' ? (index+INVENTORY_TABS.length-1)%INVENTORY_TABS.length : event.key === 'Home' ? 0 : event.key === 'End' ? INVENTORY_TABS.length-1 : -1;
        if (next >= 0) { event.preventDefault(); setInventoryTab(INVENTORY_TABS[next][0]); document.getElementById('shift-inventory-tab-'+INVENTORY_TABS[next][0])?.focus(); }
      }}>{label}</button>)}</div>}
      {error && tab !== 'inventory' && <p ref={errorRef} className="mg-field-error" role="alert">{error}</p>}
      <fieldset disabled={busy || readonly || unconfirmed}>
        <div id="shift-panel-information" role="tabpanel" aria-labelledby="shift-tab-information" hidden={tab !== 'information'} tabIndex={0}>
        <h3>Thông tin chung</h3>{!hq&&!compact&&<>{renderAutofill('information')}<p>PGD, ngày báo cáo và nhân sự trực ca dùng chung cho tất cả các tab báo cáo.</p></>}
        <div className="mg-form-grid shift-info-grid">
          <label className="mg-field">Loại báo cáo<input value={shiftReportTypeLabel(reportType)} readOnly /></label>
          {!hq&&<label className="mg-field">Mẫu báo cáo<select value={input.ownership_report?'ownership':'pgd'} onChange={e=>update('ownership_report',e.target.value==='ownership'?blankOwnershipReport():undefined)}><option value="pgd">Kiểm kê PGD</option><option value="ownership">Thuê sở hữu · Tự thống kê và gửi Telegram khi chốt</option></select></label>}
          <div className="mg-field"><label htmlFor="shift-store">PGD</label><select id="shift-store" required value={input.store_id || ''} disabled={!!record} onChange={e => update('store_id',Number(e.target.value))}><option value="">Chọn PGD</option>{stores.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
          <div className="mg-field"><label htmlFor="shift-date">Ngày báo cáo</label><input id="shift-date" type="date" required disabled={!!record} value={input.date} onChange={e => update('date',e.target.value)}/></div>
          <div className="mg-field mg-field-wide"><label htmlFor="shift-staff">Nhân sự trực ca</label><input id="shift-staff" required maxLength={1000} placeholder="Nhập họ tên các nhân sự trực ca" value={input.staff} onChange={e => update('staff',e.target.value)}/></div>
        </div>
        </div>
        {hq&&<div id="shift-panel-inventory" role="tabpanel" aria-labelledby="shift-tab-inventory" hidden={tab!=='inventory'} tabIndex={0}>
          {error&&tab==='inventory'&&<p ref={errorRef} className="mg-field-error" role="alert">{error}</p>}
          <div className="mg-form-grid">
            {numeric('vehicles','1. Xe lưu kho thực tế')}
            {numeric('transfers','2. Xe điều chuyển')}
            <div className="mg-field mg-field-wide">
              <label htmlFor="shift-notes">Ghi chú</label>
              <textarea id="shift-notes" rows={2} maxLength={3000} value={input.notes} onChange={e=>update('notes',e.target.value)}/>
            </div>
          </div>
          <div className="mg-form-grid shift-hq-equipment">
            {HQ_STOCK_FIELDS.map(([key,label])=><div className="mg-field" key={key}>
              <label htmlFor={'shift-'+key}>{label}</label>
              <input id={'shift-'+key} type="number" min={0} max={100000} step={1} value={hq[key]??''}
                onChange={e=>update('headquarters_inventory',{...hq,[key]:e.target.value===''?null:Number(e.target.value)})}/>
            </div>)}
          </div>
          {renderPhotos(['vehicles','batteries'])}
        </div>}
        {!hq&&!compact&&<><div id="shift-panel-summary" role="tabpanel" aria-labelledby="shift-tab-summary" hidden={tab !== 'summary'} tabIndex={0}><h3>Thống kê hợp đồng và thu chi trong ngày</h3>{renderAutofill('summary')}
        <p>Tự điền theo PGD và ngày báo cáo từ phiếu đã duyệt, sau đó kiểm tra và bổ sung số liệu thực tế.</p>

        {!input.summary ? <p>Báo cáo này chưa ghi nhận thống kê hợp đồng và thu chi.</p> : <div className="shift-summary-grid">{SHIFT_SUMMARY_GROUPS.map(({ title, fields }) => <div key={title} className="shift-summary-card"><h4>{title}</h4>{fields.map(([key, label, currency]) => { const currentValue = input.summary![key] ?? 0; return <div key={key} className="mg-field"><label htmlFor={'shift-summary-' + key}>{label}{currency ? ' (đồng)' : ''}</label><input id={'shift-summary-' + key} type="number" min="0" max={currency ? 1e12 : 100000} step="1" required value={Number.isNaN(currentValue) ? '' : currentValue} onChange={event => update('summary', { ...input.summary!, [key]: event.target.value === '' ? NaN : Number(event.target.value) })}/>{currency && Number.isFinite(currentValue) && <small>{money(currentValue)}</small>}</div>; })}</div>)}</div>}
        </div><div id="shift-panel-inventory" role="tabpanel" aria-labelledby="shift-tab-inventory" hidden={tab !== 'inventory'} tabIndex={0}>
        {error && tab === 'inventory' && <p ref={errorRef} className="mg-field-error" role="alert">{error}</p>}
        <div id="shift-inventory-panel-vehicles" role="tabpanel" aria-labelledby="shift-inventory-tab-vehicles" data-inventory-section="vehicles" hidden={inventoryTab !== 'vehicles'} tabIndex={0}><h3>Kiểm kê xe</h3>{renderAutofill('inventory')}
        {(stockPhotosRequired || record?.stock_captures) && <details id="shift-stock-check" tabIndex={-1} open>
          <summary>Kiểm kê xe bằng ảnh{record?.status==='submitted' ? ` · ${record.stock_captures?.length ?? 0} xe đã chụp` : ''}</summary>
          {!readonly && !record && <div className="shift-stock-panel">
            <p>Chọn PGD và lưu nháp để mở camera chụp xe tại cơ sở.</p>
            <button type="submit" className="mg-button mg-button-primary"><Save size={16}/>Lưu nháp để bắt đầu chụp</button>
          </div>}
          {record && (stockPhotosRequired && record.status === 'draft'
            ? <ShiftStockPanel key={record.id} reportId={record.id} revision={record.revision} captures={record.stock_captures ?? []}
              writable={!readonly} active={!showList && workflow==='pgd' && tab==='inventory' && inventoryTab==='vehicles'}
              blocked={busy||unconfirmed} onBlocking={value=>{stockLock.current=value;setStockBlocking(value);}}
              onChanged={acceptStock} onHasPhoto={rememberStockPhotos}/>
            : <ShiftStockProofs reportId={record.id} captures={record.stock_captures ?? []}/>)}
        </details>}
        <div className="mg-form-grid shift-vehicle-grid">{numeric('daily_vehicles','Đang thuê ngày')}{numeric('monthly_vehicles','Đang thuê tháng')}
          {stockPhotosRequired && !readonly
            ? <div className="mg-field"><label htmlFor="shift-stock-confirmed">Lưu kho đã chụp</label><input id="shift-stock-confirmed" value={inventoryValues.vehicles} readOnly /></div>
            : numeric('vehicles','Lưu kho thực tế')}
          {numeric('other_vehicles','Xe khác / thuê sở hữu')}</div>
        <p className="shift-vehicle-total"><strong>Tổng số xe</strong> <output id="shift-vehicle-total">{shiftVehicleTotal(inventoryValues) ?? 'Chưa đủ số liệu'}</output><small>Gồm cả xe giữ bên ngoài.</small></p>
        {autofilled.inventory?.store_id===input.store_id&&autofilled.inventory.date===input.date&&<details><summary>Chi tiết đối chiếu xe</summary><ShiftInventoryCheck result={autofilled.inventory}/></details>}
        {readonly && shiftVehicleTotal(input) === null && <p>Báo cáo cũ chưa ghi nhận đủ số xe cho thuê ngày/tháng để tính tổng.</p>}
        <details id="shift-external-vehicles" tabIndex={-1}><summary>Xe giữ bên ngoài (CA giữ, sửa chữa…)</summary><p>Tách khỏi số xe có mặt tại PGD và cộng vào tổng tài sản xe.</p>{(input.external_vehicles||[]).map((item,index)=><div className="shift-edit-row" key={index}><input aria-label={`PGD biển số xe ngoài ${index+1}`} placeholder="Biển số" value={item.plate} onChange={e=>update('external_vehicles',input.external_vehicles!.map((v,i)=>i===index?{...v,plate:e.target.value}:v))}/><input aria-label={`PGD lý do xe ngoài ${index+1}`} placeholder="Lý do / nơi giữ" value={item.reason} onChange={e=>update('external_vehicles',input.external_vehicles!.map((v,i)=>i===index?{...v,reason:e.target.value}:v))}/>{!readonly&&<button type="button" className="mg-button" onClick={()=>update('external_vehicles',input.external_vehicles!.filter((_,i)=>i!==index))}>Bỏ dòng</button>}</div>)}{!readonly&&<button type="button" className="mg-button" onClick={()=>update('external_vehicles',[...(input.external_vehicles||[]),{plate:'',reason:''}])}>Thêm xe giữ bên ngoài</button>}</details>
        {(!stockPhotosRequired || readonly || record?.photos.includes('vehicles') || record?.media?.some(item=>item.category==='vehicles')) && renderPhotos(['vehicles'])}</div>
        <div id="shift-inventory-panel-batteries" role="tabpanel" aria-labelledby="shift-inventory-tab-batteries" data-inventory-section="batteries" hidden={inventoryTab !== 'batteries'} tabIndex={0}><h3>Pin cửa hàng</h3>{renderAutofill('batteries')}<div className="mg-form-grid shift-battery-grid">{numeric('batteries','Tổng số pin (pin)')}{numeric('charged','Trong đó pin đầy (pin)')}{numeric('rented_batteries','Pin đã cho thuê (pin)')}</div>
        {renderPhotos(['batteries'])}</div>
        <div id="shift-inventory-panel-transfers" role="tabpanel" aria-labelledby="shift-inventory-tab-transfers" data-inventory-section="transfers" hidden={inventoryTab !== 'transfers'} tabIndex={0}>
          <h3>Xe điều chuyển</h3>{renderAutofill('transfers')}
          <div className="mg-form-grid">{numeric('transfers','Số xe điều chuyển trong ngày')}</div>
          {tab==='inventory' && inventoryTab==='transfers' && <ShiftTransferList key={`${input.store_id}:${input.date}`} store={input.store_id} date={input.date}
            autofilled={autofilled.transfers?.store_id===input.store_id&&autofilled.transfers.date===input.date?autofilled.transfers:undefined}/>}
        </div>
        </div><div id="shift-panel-accounts" role="tabpanel" aria-labelledby="shift-tab-accounts" hidden={tab !== 'accounts'} tabIndex={0}><h3>Tiền các tài khoản</h3>{renderAutofill('accounts')}<div className="mg-form-grid">{numeric('cash','Tiền mặt thực tế (đồng)',true)}{numeric('personal','TK cá nhân được phân công (đồng)',true)}{numeric('company','TK Công ty (đồng)',true)}</div>
        {renderPhotos(['cash','personal','company'])}</div><div id="shift-panel-safety" role="tabpanel" aria-labelledby="shift-tab-safety" hidden={tab !== 'safety'} tabIndex={0}><h3>An toàn cuối ca</h3>{renderAutofill('safety')}<label className="shift-checkbox"><input type="checkbox" id="shift-electricity-off" checked={input.electricity_off} onChange={e => update('electricity_off',e.target.checked)}/>Xác nhận đã tắt các thiết bị điện</label>

        <div className="mg-form-grid">
          <div className="mg-field"><label htmlFor="shift-devices">Thiết bị điện đã tắt gồm</label><input id="shift-devices" list="shift-device-options" maxLength={1000} placeholder="Chọn danh sách cũ hoặc nhập thiết bị thực tế" value={input.electrical_devices ?? ''} onChange={e => update('electrical_devices',e.target.value)}/><datalist id="shift-device-options">{deviceOptions.map(value => <option key={value} value={value}/>)}</datalist><small>Ví dụ: đèn, quạt, điều hòa, máy tính, bộ sạc pin. Chọn đúng các thiết bị thực tế đã tắt.</small></div>
          <div className="mg-field"><label htmlFor="shift-notes">Bất thường / chênh lệch (nếu có)</label><input id="shift-notes" list="shift-note-options" maxLength={5000} placeholder="Chọn nội dung cũ hoặc gõ nội dung mới" value={input.notes} onChange={e => update('notes',e.target.value)}/><datalist id="shift-note-options">{noteOptions.map(value => <option key={value} value={value}/>)}</datalist><small>Gợi ý từ các báo cáo đã tải của PGD đang chọn. Nội dung mới được lưu khi lưu báo cáo.</small></div>
        </div>
        {renderPhotos(['door'])}</div></>}
        {!hq&&<div id="shift-panel-ownership" role="tabpanel" aria-labelledby="shift-tab-ownership" hidden={tab!=='ownership'} tabIndex={0}><h3>Báo cáo cuối ngày thuê sở hữu</h3>{tab==='ownership'&&(input.ownership_report?<>{renderAutofill('ownership')}<OwnershipReportFields renderBalancePhoto={slot=>renderPhotos([slot],true)} report={input.ownership_report} input={input} transfers={autofilled.transfers} readonly={readonly} compact={compact} onChange={value=>update('ownership_report',value)}/></>:<p>Chọn mẫu Thuê sở hữu trong tab Thông tin để lập báo cáo theo mẫu và gửi Telegram khi chốt.</p>)}</div>}
      </fieldset>
      {!midShift&&writable&&record?.status==='submitted'&&!showList&&workflow==='pgd'&&<ShiftReopenPanel key={record.id} id={record.id}
        onReopened={row=>{if(open(row)){setRetry(n=>n+1);notify('Đã mở lại báo cáo. Chỉnh và chốt để gửi bản mới.');}}}/>}
      {!readonly && busy && saveStatus && <p role="status">{saveStatus}</p>}
      {!readonly && <div className="shift-actions">{unconfirmed ? <button type="button" className="mg-button mg-button-primary" disabled={busy} onClick={() => void save(false)}><RefreshCw size={16}/>{busy ? 'Đang xác nhận…' : 'Thử lại thao tác lưu'}</button> : <><button type="submit" className="mg-button" disabled={busy||stockBlocking}><Save size={16}/>{busy && busyAction !== 'submit' ? 'Đang lưu…' : 'Lưu nháp'}</button><button type="button" className="mg-button mg-button-primary" disabled={busy||stockBlocking} onClick={() => void save(true)}><CheckCircle2 size={16}/>{busy && busyAction === 'submit' ? 'Đang chốt…' : 'Chốt báo cáo'}</button></>}</div>}
    </form>}
    {auditTarget&&auditOpened&&<div hidden={showList||workflow!=='audit'}><ShiftAuditPanel key={auditTarget.id} report={auditTarget} onDirty={value=>{dirty.current=value;}} onBusy={value=>{lock.current=value;setBusy(value);}} onSaved={()=>setRetry(n=>n+1)}/></div>}
    {showList&&<div className="mg-data-panel shift-history"><h2 id="shift-history-title">Báo cáo theo cơ sở</h2><p>100 báo cáo gần nhất trong phạm vi PGD đang chọn. Chọn ngày để xem báo cáo cũ. Mỗi PGD có một báo cáo mỗi ngày cho loại báo cáo này.</p>
      <div className="shift-history-filters"><div className="mg-field"><label htmlFor="shift-history-date">Xem ngày</label><input id="shift-history-date" type="date" value={historyDate} onChange={e=>setHistoryDate(e.target.value)}/></div><div className="mg-field"><label htmlFor="shift-history-status">Tiến độ báo cáo</label><select id="shift-history-status" value={historyStatus} onChange={e=>setHistoryStatus(e.target.value)}>{SHIFT_REPORT_PROGRESS.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select></div>{historyDate&&<button type="button" className="mg-button" onClick={()=>setHistoryDate('')}>Xóa ngày lọc</button>}</div>
      {listError?<div role="alert"><p>{listError}</p><button type="button" className="mg-button" onClick={()=>setRetry(n=>n+1)}>Tải lại danh sách</button></div>:loading?<p role="status">Đang tải báo cáo…</p>:!visibleRows.length?<p>Chưa có báo cáo phù hợp.</p>:<div className="shift-table-scroll" role="region" aria-labelledby="shift-history-title" tabIndex={0}><table><thead><tr><th>Ngày / PGD</th><th>Loại báo cáo</th><th>Nhân sự trực ca</th><th>Xe tại PGD / Pin</th><th>Tiền mặt</th><th>PGD</th><th>KTNB</th><th>Thao tác</th></tr></thead><tbody>{visibleRows.map(row=><tr key={row.id}><td><strong>{row.payload.date.split('-').reverse().join('/')}</strong><br/>{row.store_name}</td><td>{shiftReportTypeLabel(row.payload.report_type)}</td><td>{row.payload.staff}</td><td>{shiftStockSummary(row.payload)}</td><td className="shift-report-cash">{row.payload.headquarters_inventory?'—':money(row.payload.cash)}</td><td><span className={row.status === 'submitted' ? 'shift-badge is-confirmed' : 'shift-badge'}>{row.status==='submitted'?'Đã chốt':'Bản nháp'}</span>{row.gps_alerts&&row.gps_alerts.total_alerts>0&&<><br/><span className="shift-badge" style={{backgroundColor:'#fee2e2',color:'#b91c1c',borderColor:'#fca5a5'}}>{row.gps_alerts.total_alerts} cảnh báo GPS</span></>}<br/><small>{row.created_by_name}</small></td><td><span className={'shift-badge '+(row.audit?.status==='confirmed'?'is-confirmed':'')}>{row.status==='draft'?'Chưa gửi':row.audit?.status==='confirmed'?(row.audit.result==='matched'?'Đã xác nhận · Khớp':'Có chênh lệch'):row.audit?'Đang đối soát':'Chờ đối soát'}</span>{row.audit&&<small>{row.audit.reviewer_name}</small>}</td><td><RowActionsMenu vertical label={'Thao tác báo cáo ' + row.store_name} disabled={busy||unconfirmed} actions={[
        {key:'open',label:'Mở báo cáo',icon:<ClipboardList size={16}/>,onSelect:()=>open(row)},
        ...(row.status==='submitted'?[{
          key:'audit',label:can('shift.review')&&row.audit?.status!=='confirmed'?'Đối soát KTNB':'Xem đối soát',
          icon:<CheckCircle2 size={16}/>,onSelect:()=>{if(open(row)){setAuditOpened(true);setWorkflow('audit');}},
        }]:[]),
      ]}/></td></tr>)}</tbody></table></div>}
    </div>}

  </div></section>;
}
