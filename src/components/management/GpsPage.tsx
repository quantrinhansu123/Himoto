'use client';
import { useCallback,useEffect,useMemo,useState } from 'react';
import { MapPin,RefreshCw,Search } from 'lucide-react';
import {GPS_EXPORT_HEADERS,gpsExportRows} from '@/lib/management/filtered-list-export';
import { FilteredExcelButton } from './FilteredExcelButton';
import { useManagement } from './ManagementProvider';
import { useReloadAction } from './ReloadButton';
import { Dialog } from './Dialog';
import { GPS_POLL_INTERVAL_MS,gpsGroupId,groupGpsDevices,gpsMappingWarning,gpsPositionOld,matchesGpsSearch,GPS_STATE_LABELS,displayedGpsState,gpsMapLink,gpsStopEvidence,gpsStoppedDurationMs,longStoppedVehicleIds,type GpsVehicle } from '@/lib/management/gps';
import { statusTone, VEHICLE_STATUSES } from '@/lib/management/config';
import { isAdminAccount } from '@/lib/management/permissions';
import { integrationRequest } from '@/lib/management/integrations';
import { formatDateTime } from '@/lib/formatters';
import { GpsEvidence } from './GpsEvidence';
type GpsEvent={id:number;license:string;from_status:string|null;to_status:string|null;observed_at:string;event_at:string;event_kind:string;source:string};
const eventLabels:Record<string,string>={connection_online:'Thiết bị kết nối',connection_offline:'Thiết bị mất kết nối',ignition_on:'Bật khóa điện',ignition_off:'Tắt khóa điện'};
const eventSources:Record<string,string>={poll:'Lấy mẫu',history:'Đọc bù lịch sử',webhook:'Sự kiện trực tiếp'};
export function GpsPage() {
  const {selectedStore,accessUser,dataset,ensureData}=useManagement(),admin=isAdminAccount(accessUser);
  const [data,setData]=useState<{devices:GpsVehicle[];events:GpsEvent[]}>({devices:[],events:[]}),[loading,setLoading]=useState(true),[error,setError]=useState(''),[version,setVersion]=useState(0),[syncing,setSyncing]=useState(false);
  useReloadAction(useCallback(()=>setVersion(value=>value+1),[]));
  const [search,setSearch]=useState(''),[state,setState]=useState(''),[provider,setProvider]=useState(''),[now,setNow]=useState(()=>Date.now());
  const [historyOpen,setHistoryOpen]=useState(false),[historyLoading,setHistoryLoading]=useState(false),[historyError,setHistoryError]=useState('');
  const [eventSource,setEventSource]=useState('all'),[eventDevice,setEventDevice]=useState('');
  const [vehicleState,setVehicleState]=useState('');
  useEffect(()=>{
    setData({devices:[],events:[]});
    setLoading(true);
  },[selectedStore]);
  const [expanded,setExpanded]=useState<Set<number>>(()=>new Set());
  const [page,setPage]=useState(1);const pageSize=50;
  const [mapping,setMapping]=useState<GpsVehicle|null>(null),[vehicle,setVehicle]=useState(''),[plateFilter,setPlateFilter]=useState(''),[saving,setSaving]=useState(false),[formError,setFormError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    void integrationRequest('/api/auth/gps/refresh',{method:'POST',signal:controller.signal})
      .then(()=>{if(!controller.signal.aborted)setVersion(value=>value+1);}).catch(()=>{});
    return()=>controller.abort();
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    let reading=false,lastReadAt=0;
    const read=async(force=false)=>{
      if(document.visibilityState!=='visible')return;
      setNow(Date.now());
      if(reading||(!force&&Date.now()-lastReadAt<30_000))return;
      reading=true;lastReadAt=Date.now();
      try{
        const value=await integrationRequest<typeof data>(`/api/auth/gps?store=${encodeURIComponent(selectedStore)}&view=devices`,{signal:controller.signal});
        if(!controller.signal.aborted){
          setData(current=>({...current,devices:value.devices}));
          setError('');
        }
      }catch(cause){
        if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'Chưa tải được GPS. Đang giữ dữ liệu gần nhất.');
      }finally{
        reading=false;
        if(!controller.signal.aborted)setLoading(false);
      }
    };
    // The timer and visibility handler only read the cached devices from Himoto.
    void read(true);
    const onVisible=()=>void read(false);
    const timer=window.setInterval(()=>void read(true),GPS_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange',onVisible);
    return()=>{
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',onVisible);
    };
  },[selectedStore,version]);
  useEffect(()=>{
    if(!historyOpen)return;
    const controller=new AbortController();let reading=false;
    setData(current=>({...current,events:[]}));
    const read=()=>{if(document.visibilityState!=='visible'||reading)return;reading=true;setHistoryLoading(true);setHistoryError('');
      void integrationRequest<{events:GpsEvent[]}>(`/api/auth/gps?view=history&store=${encodeURIComponent(selectedStore)}&event_source=${encodeURIComponent(eventSource)}&event_device=${encodeURIComponent(eventDevice)}`,{signal:controller.signal})
        .then(value=>{if(!controller.signal.aborted)setData(current=>({...current,events:value.events}));})
        .catch(()=>{if(!controller.signal.aborted)setHistoryError('Chưa tải được lịch sử GPS; danh sách thiết bị vẫn được giữ.');})
        .finally(()=>{reading=false;if(!controller.signal.aborted)setHistoryLoading(false);});
    };read();
    return()=>controller.abort();
  },[historyOpen,selectedStore,eventSource,eventDevice,version]);
  const longStopped=useMemo(()=>longStoppedVehicleIds(data.devices,now),[data,now]);
  const displayState=(row:GpsVehicle)=>{const current=displayedGpsState(row.management_status,row.sync_received_at,now);return current==='stopped'&&row.vehicle_id!==null&&longStopped.has(row.vehicle_id)?'long_stopped':current;};
  const filtered=data.devices.filter(row=>(!state||displayState(row)===state)&&(!vehicleState||row.vehicle_status===vehicleState)&&(!provider||row.provider===provider)&&matchesGpsSearch(row,search.trim()));
  const groups=groupGpsDevices(filtered,now);
  const pages=Math.max(1,Math.ceil(groups.length/pageSize)),currentPage=Math.min(page,pages),offset=(currentPage-1)*pageSize;
  const rows=groups.slice(offset,offset+pageSize).flatMap(group=>{
    const open=expanded.has(gpsGroupId(group[0]));
    return (open?group:group.slice(0,1)).map((row,index)=>({row,extra:index===0?group.length-1:0,secondary:index>0,open}));
  });
  useEffect(()=>{setPage(1);setExpanded(new Set());},[state,vehicleState,provider,search,selectedStore]);
  const counts:Record<string,number>={};
  for(const group of groupGpsDevices(data.devices,now)){
    for(const key of new Set(group.map(displayState)))counts[key]=(counts[key]||0)+1;
  }
  function toggleDevices(row:GpsVehicle,extra:number,open:boolean){
    if(!extra)return null;
    const key=gpsGroupId(row);
    return <button type="button" className="mg-gps-toggle" aria-expanded={open} onClick={()=>setExpanded(previous=>{
      const next=new Set(previous);
      if(next.has(key))next.delete(key);else next.add(key);
      return next;
    })}>{open?'Thu gọn':`Xem ${extra} thiết bị khác`}</button>;
  }
  const fleetCount=new Set(data.devices.map(row=>row.vehicle_id).filter(id=>id!==null)).size;
  async function sync(){setSyncing(true);setError('');try{await integrationRequest('/api/auth/gps/refresh',{method:'POST'});setVersion(value=>value+1);}catch(cause){setError(cause instanceof Error?cause.message:'Chưa đồng bộ được GPS.');}finally{setSyncing(false);}}
  async function openMapping(row:GpsVehicle){setMapping(row);setPlateFilter('');setVehicle(String(row.vehicle_id||''));setFormError('');try{await ensureData(['vehicles']);}catch{setFormError('Không tải được danh sách xe.');}}
  async function saveMapping(){if(!mapping||saving)return;setSaving(true);setFormError('');try{await integrationRequest('/api/auth/gps',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({device_id:mapping.id,vehicle_id:vehicle?Number(vehicle):null})});setMapping(null);setVersion(value=>value+1);}catch(cause){setFormError(cause instanceof Error?cause.message:'Không ghép được xe.');}finally{setSaving(false);}}
  const position=(row:GpsVehicle)=>{const url=gpsMapLink(row.last_latitude,row.last_longitude);return url?<a className="mg-button" href={url} target="_blank" rel="noopener noreferrer"><MapPin size={15} aria-hidden="true"/>{gpsPositionOld(row.position_recorded_at,now)?'Mở vị trí cũ':'Mở bản đồ'}</a>:<span>Chưa có tọa độ</span>;};
  const deviceInfo=(row:GpsVehicle)=>row.provider?`${row.provider} · ${row.external_device_id}`:'Chưa ghép thiết bị';
  const status=(row:GpsVehicle)=>{const s=displayState(row),warning=gpsMappingWarning(row);return <><span className={`mg-status mg-status-${statusTone(s==='long_stopped'?'warning':s)}`}><span/>{GPS_STATE_LABELS[s]||s}</span>{warning&&<p className="mg-reminder-help"><strong>{warning}</strong></p>}</>;};
  const vehicleStatus=(row:GpsVehicle)=><span className={`mg-status mg-status-${statusTone(row.vehicle_status||'')}`}><span/>{VEHICLE_STATUSES.find(option=>option.value===row.vehicle_status)?.label||row.vehicle_status||'Chưa xác định'}</span>;
  const stopDuration=(row:GpsVehicle)=>{const elapsed=gpsStoppedDurationMs(row,now),evidence=gpsStopEvidence(row,now);return elapsed===null||!evidence?<span>{displayedGpsState(row.management_status,row.sync_received_at,now)==='stopped'?'Chưa đủ dữ liệu':'—'}</span>:<div><strong>{Math.floor(elapsed/86_400_000)} ngày {Math.floor(elapsed/3_600_000)%24} giờ</strong><p>Từ {formatDateTime(evidence.since)}</p><small>{evidence.source==='protrack'?'Theo Protrack':'Himoto ghi nhận'}</small></div>;};
  const speed=(row:GpsVehicle)=>{const state=displayedGpsState(row.management_status,row.sync_received_at,now);return state==='stopped'?'Đang dừng':state==='online'&&row.last_speed!==null?`${row.last_speed} km/h`:'Chưa có tốc độ hiện tại';};
  return <section className="mg-page"><div className="mg-page-content"><div className="mg-page-heading"><div><h1>Định vị GPS</h1><p>Tự làm mới mỗi phút khi đang xem.</p></div><FilteredExcelButton disabled={loading || Boolean(error) || !filtered.length} filename="himoto-gps" headers={GPS_EXPORT_HEADERS} getRows={() => gpsExportRows(groups.flat(),displayState)}/><button className="mg-button mg-button-primary" disabled={syncing} onClick={()=>void sync()}><RefreshCw size={16} className={syncing?'mg-spin':''}/>{syncing?'Đang đồng bộ…':'Đồng bộ ngay'}</button></div>
    <div className="mg-gps-summary"><button className={`mg-button ${!state?'mg-button-primary':''}`} onClick={()=>{setState('');setVehicleState('');setProvider('');setSearch('');}}>Toàn bộ xe <strong>{loading?'…':fleetCount}</strong></button>{['online','stopped','long_stopped','offline','warning','stale','unavailable','none'].map(key=><button className={`mg-button ${state===key?'mg-button-primary':''}`} key={key} onClick={()=>setState(state===key?'':key)} aria-pressed={state===key}>{GPS_STATE_LABELS[key]} <strong>{loading?'…':counts[key]||0}</strong></button>)}</div>
    <p className="mg-reminder-help">{data.devices.filter(row=>row.vehicle_id===null).length} thiết bị chưa ghép xe. Mỗi xe hiện một dòng, ưu tiên thiết bị ON. Mở rộng để xem thiết bị khác. Bộ lọc chỉ hiển thị thiết bị phù hợp. Một xe có thể thuộc nhiều nhóm trạng thái.</p>
    <div className="mg-toolbar"><label className="mg-search"><Search size={16}/><span className="mg-sr-only">Tìm GPS</span><input type="search" placeholder="Biển số, tên GPS hoặc IMEI" value={search} onChange={event=>setSearch(event.target.value)}/></label><label className="mg-field">Trạng thái xe<select value={vehicleState} onChange={event=>setVehicleState(event.target.value)}><option value="">Tất cả</option>{VEHICLE_STATUSES.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></label><label className="mg-field">Nền tảng<select value={provider} onChange={event=>setProvider(event.target.value)}><option value="">Tất cả</option><option value="protrack">Protrack</option><option value="iopgps">IOPGPS</option></select></label></div>
    <p className="mg-reminder-help">Bấm “Đồng bộ ngay” để kiểm tra lại dữ liệu. ON/OFF là kết nối thiết bị, độc lập với khóa điện bật/tắt. Protrack báo OFF sau 25 phút không có tín hiệu; tốc độ bản tin cũ không được coi là đang chạy. Vị trí có thể giữ từ lần định vị trước dù thiết bị vẫn ON. Đồng bộ gián đoạn hiện “Chưa cập nhật”.</p>
    <p className="mg-reminder-help">Xe dừng trên 3 ngày: xe đang dừng, đã ghép GPS và thời gian dừng hơn 72 giờ. Ưu tiên thời gian dừng từ Protrack; khi nhà cung cấp không có mốc, dùng thời gian Himoto ghi nhận liên tục. Xe đang chạy, OFF hoặc dữ liệu quá 10 phút không vào nhóm. Thời gian tắt khóa điện không phải thời gian dừng. Xe có nhiều GPS phải được các thiết bị còn trong tài khoản cùng xác nhận.</p>
    {error&&<p role="alert" className="mg-field-error">{error}</p>}{loading?<p role="status">Đang tải định vị…</p>:<>
    <div className="mg-data-panel mg-desktop-records"><div className="mg-table-scroll" tabIndex={0} role="region" aria-label="Danh sách GPS"><table className="mg-table"><thead><tr>{['Xe / Thiết bị','Cơ sở','Trạng thái xe','Trạng thái GPS','Dừng liên tiếp','Tốc độ','Đồng bộ gần nhất','Vị trí',...(admin?['Ghép xe']:[])].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{rows.map(({row,extra,secondary,open})=><tr key={row.id} className={secondary?'mg-gps-secondary':undefined}><td><strong>{row.license||'Chưa ghép xe'}</strong><p>{row.provider_device_name}</p><small>{deviceInfo(row)}</small>{toggleDevices(row,extra,open)}</td><td>{row.store_name||'—'}</td><td>{vehicleStatus(row)}</td><td>{status(row)}</td><td>{stopDuration(row)}</td><td>{speed(row)}</td><td><GpsEvidence syncedAt={row.sync_received_at} heartbeatAt={row.heartbeat_at} positionAt={row.position_recorded_at} now={now}/></td><td>{position(row)}</td>{admin&&<td>{row.id>0&&<button className="mg-button" onClick={()=>void openMapping(row)}>Ghép với xe</button>}</td>}</tr>)}</tbody></table></div></div>
    <div className="mg-mobile-records"><ul className="mg-mobile-card-list">{rows.map(({row,extra,secondary,open})=><li key={row.id} className={secondary?'mg-reminder-card mg-gps-secondary':'mg-reminder-card'}><strong>{row.license||row.provider_device_name||'Chưa ghép xe'}</strong>{row.license&&row.provider_device_name&&row.provider_device_name!==row.license&&<p>Tên thiết bị: {row.provider_device_name}</p>}<p>{deviceInfo(row)} · {row.store_name||'Chưa gán cơ sở'}</p>{toggleDevices(row,extra,open)}<p>Trạng thái xe: {vehicleStatus(row)}</p>{status(row)}<div>Dừng liên tiếp: {stopDuration(row)}</div><p>{speed(row)}</p><GpsEvidence syncedAt={row.sync_received_at} heartbeatAt={row.heartbeat_at} positionAt={row.position_recorded_at} now={now}/>{position(row)}{admin&&row.id>0&&<button className="mg-button" onClick={()=>void openMapping(row)}>Ghép với xe</button>}</li>)}</ul></div>
    {!rows.length&&<p>Không có thiết bị phù hợp.</p>}
    {groups.length>pageSize&&<nav className="mg-pagination" aria-label="Phân trang GPS"><span>Hiển thị {offset+1}–{Math.min(offset+pageSize,groups.length)} / {groups.length} kết quả</span><div className="mg-page-buttons"><button className="mg-button" type="button" disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>Trang GPS trước</button><span>Trang {currentPage}/{pages}</span><button className="mg-button" type="button" disabled={currentPage>=pages} onClick={()=>setPage(currentPage+1)}>Trang GPS sau</button></div></nav>}</>}
    <details className="mg-gps-history" onToggle={event=>setHistoryOpen(event.currentTarget.open)}><summary>Lịch sử đổi trạng thái gần nhất</summary><p>Hiển thị thời điểm phát sinh từ nhà cung cấp cho nhật ký đọc bù / sự kiện trực tiếp; các lần lấy mẫu hiển thị thời điểm hệ thống quan sát được.</p>
      <div className="mg-toolbar"><label className="mg-field">Nguồn nhật ký<select value={eventSource} onChange={event=>setEventSource(event.target.value)}><option value="all">Tất cả nguồn</option><option value="history">Đọc bù lịch sử</option><option value="webhook">Sự kiện trực tiếp</option><option value="poll">Lấy mẫu</option></select></label><label className="mg-field">Thiết bị nhật ký<select value={eventDevice} onChange={event=>setEventDevice(event.target.value)}><option value="">Tất cả thiết bị</option>{data.devices.filter(row=>row.id>0).map(row=><option key={row.id} value={row.id}>{row.license||row.provider_device_name||row.external_device_id} · {row.provider}</option>)}</select></label></div>
      {historyLoading&&<p role="status">Đang tải lịch sử GPS…</p>}{historyError&&<p role="alert">{historyError}</p>}{!historyLoading&&!historyError&&!data.events.length&&<p>Chưa có sự kiện phù hợp bộ lọc.</p>}<ul>{data.events.map(event=><li key={event.id}><strong>{event.license}</strong> · {eventLabels[event.event_kind]||(event.to_status?`${event.from_status?GPS_STATE_LABELS[event.from_status]+' → ':''}${GPS_STATE_LABELS[event.to_status]}`:'Sự kiện GPS')} · {formatDateTime(event.event_at||event.observed_at)} <small>· {eventSources[event.source]||event.source}</small></li>)}</ul></details>
    {mapping&&<Dialog title="Ghép GPS với xe" subtitle={mapping.provider_device_name||mapping.external_device_id} onClose={()=>{if(!saving)setMapping(null);}}><div className="mg-dialog-body"><label className="mg-field">Tìm biển số<input type="search" maxLength={120} value={plateFilter} onChange={event=>setPlateFilter(event.target.value)} placeholder="Có thể bỏ dấu chấm và gạch ngang"/></label><label className="mg-field">Xe trong HIMOTO<select value={vehicle} onChange={event=>setVehicle(event.target.value)}><option value="">Chưa ghép với xe</option>{dataset?.vehicles.filter(row=>String(row.id)===vehicle||matchesGpsSearch({license:String(row.license||''),provider_device_name:'',external_device_id:'',store_name:null},plateFilter.trim())).map(row=><option key={row.id} value={row.id}>{row.license} · {row.name} · {row.store_name}</option>)}</select></label>{formError&&<p role="alert">{formError}</p>}</div><div className="mg-dialog-footer"><button className="mg-button" disabled={saving} onClick={()=>setMapping(null)}>Đóng</button><button className="mg-button mg-button-primary" disabled={saving} onClick={()=>void saveMapping()}>Lưu ghép xe</button></div></Dialog>}
  </div></section>;
}
