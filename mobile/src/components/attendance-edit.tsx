import {useRef,useState} from 'react';
import {usePreventRemove} from 'expo-router';
import {Text} from 'react-native';
import type {AttendanceEntry} from '../../../shared/mobile-support';
import {useSession} from '@/providers/session';
import {haptics} from '@/lib/haptics';
import {toast} from '@/components/toast';
import {isDefiniteClientRejection} from '@/lib/write-error';
import {useTheme} from '@/theme';
import {EditorSheet,ConfirmEdit} from './editor-sheet';
import {KeyboardFormScrollView} from './keyboard-form-scroll-view';
import {RentalDateTime} from './rental-date-time';
import {Button,InlineError} from './ui';
const local=(value:string)=>new Date(Date.parse(value)+7*3600000).toISOString().slice(0,16);
function iso(value:string){const result=new Date(value+':00+07:00');if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)||!Number.isFinite(result.getTime())||local(result.toISOString())!==value)throw Error('Giờ chấm công không hợp lệ.');return result.toISOString();}
export function AttendanceEdit({row,onClose,onReload}:{row:AttendanceEntry;onClose:()=>void;onReload:()=>void}){
 const {api}=useSession(),theme=useTheme(),lock=useRef(false),[start,setStart]=useState(()=>local(row.clock_in_at)),[end,setEnd]=useState(()=>row.clock_out_at?local(row.clock_out_at):''),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[confirmDelete,setConfirmDelete]=useState(false);
 usePreventRemove(busy,()=>{});
 async function save(method:'PATCH'|'DELETE'){
  if(lock.current||uncertain||!row.can_manage)return;
  let input;try{if(method==='PATCH'&&row.clock_out_at&&!end.trim())throw Error('Lượt đã chấm công ra không được xóa trống giờ ra.');input={id:row.id,original_in:row.clock_in_at,original_out:row.clock_out_at,...(method==='PATCH'?{clock_in_at:start===local(row.clock_in_at)?row.clock_in_at:iso(start),clock_out_at:end===(row.clock_out_at?local(row.clock_out_at):'')?row.clock_out_at:iso(end)}:{})};}catch(cause){setConfirmDelete(false);setError((cause as Error).message);return;}
  lock.current=true;setBusy(true);setConfirmDelete(false);setError('');
  try{await api!.manageAttendance(method,input);haptics.success();toast.success(method==='DELETE'?'Đã xóa lượt chấm công.':'Đã lưu thay đổi chấm công.');onReload();}catch(cause){if(!isDefiniteClientRejection(cause)){setUncertain(true);setError((cause as Error).message+' Tải lại để đối chiếu trước khi sửa tiếp.');}else{setError((cause as Error).message);}}finally{lock.current=false;setBusy(false);}
 }
 return <EditorSheet title="Sửa chấm công" onClose={()=>{if(!busy)onClose();}}><KeyboardFormScrollView inModal contentContainerStyle={{padding:20,gap:18}}>
  <Text style={{color:theme.text,fontWeight:'700'}}>{row.staff_name} · #{row.id}</Text>
  <RentalDateTime label="vào ca" value={start} onChange={setStart} disabled={busy||uncertain}/><RentalDateTime label="ra ca" value={end} onChange={setEnd} disabled={busy||uncertain}/>
  <Text style={{color:theme.muted,lineHeight:22}}>Chỉ sửa giờ vào/ra; ảnh và GPS được giữ nguyên. Thời gian được hiển thị theo giờ Việt Nam.</Text>
  {!!error&&<InlineError message={error}/>}<Button label="Lưu thay đổi" loading={busy} disabled={busy||uncertain} onPress={()=>{void save('PATCH');}}/><Button secondary danger label="Xóa lượt chấm công" disabled={busy||uncertain} onPress={()=>setConfirmDelete(true)}/>
  {uncertain&&<Button secondary label="Tải lại để đối chiếu" disabled={busy} onPress={onReload}/>}
  {confirmDelete&&<ConfirmEdit title="Xóa lượt chấm công?" message={`Xóa lượt #${row.id} của ${row.staff_name}, gồm ảnh/GPS đính kèm.`} confirmLabel="Xóa lượt chấm công" onCancel={()=>setConfirmDelete(false)} onConfirm={()=>void save('DELETE')}/>}
 </KeyboardFormScrollView></EditorSheet>;
}
