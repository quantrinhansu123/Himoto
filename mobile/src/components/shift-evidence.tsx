import {useRef,useState} from 'react';
import {Text,View} from 'react-native';
import {router} from 'expo-router';
import {uuid} from 'expo';
import {SHIFT_PHOTOS,type ShiftReport} from '../../../shared/mobile-shift-reports';
import {useSession} from '@/providers/session';
import {pendingWrites} from '@/lib/pending-writes';
import {isDefiniteClientRejection} from '@/lib/write-error';
import {useTheme} from '@/theme';
import {Button,Card,Chip,InlineError,KeyValueRow,SegmentedBar} from './ui';
import {PhotoBatch} from './photo-batch';
import {BillPhoto} from './bill-photo';
import {ConfirmEdit} from './editor-sheet';
import {RecordVideoPlayer} from './record-video-player';
import {ShiftTelegramStatus} from './shift-telegram-status';
import {CollapsibleList} from './collapsible-list';
export function ShiftEvidence({report,initialCategory,initialStage='pgd',onChanged}:{report:ShiftReport;initialCategory?:'vehicles'|'batteries'|'cash'|'personal'|'company'|'door';initialStage?:'pgd'|'audit';onChanged:()=>void}){
  const{api,session}=useSession(),theme=useTheme(),[stage,setStage]=useState<'pgd'|'audit'>(initialStage),[category,setCategory]=useState<string>(initialCategory??'vehicles'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[deleting,setDeleting]=useState<string|null>(null);
  const latestRevision=useRef<{key:string;revision:number|null}>({key:'',revision:null}),batchKey=`${report.id}:${stage}:${category}`;
  const writable=stage==='pgd'?report.status==='draft'&&(session!.user.allStores||session!.user.storeId===report.payload.store_id)&&session!.user.permissions.some(p=>p==='contracts.draft'||p==='finance.write'):report.status==='submitted'&&report.audit?.status!=='confirmed'&&session!.user.permissions.includes('shift.review');
  const categoryLabel=(value:string,label:string)=>value==='door'?'Ảnh an toàn cuối ca (thiết bị điện, khóa cửa)':label;
  const legacy=(report.legacy_photos||[]).filter(slot=>stage==='pgd'&&slot===category);
  const media=(report.media||[]).filter(m=>m.stage===stage&&m.category===category);
  const photoCount=legacy.length+media.filter(m=>m.mime_type.startsWith('image/')).length;
  const videoCount=media.filter(m=>m.mime_type.startsWith('video/')).length;
  const stagePhotoCount=(report.legacy_photos||[]).filter(()=>stage==='pgd').length+(report.media||[]).filter(m=>m.stage===stage&&m.mime_type.startsWith('image/')).length;
  const photoLimitReached=stagePhotoCount>=60;
  async function remove(){if(!api||!session||!deleting||busy)return;const file=report.media?.find(m=>m.id===deleting);if(!file)return;setBusy(true);setError('');setDeleting(null);const scope={origin:api.origin,userId:session.user.id,storeId:session.user.allStores?null:session.user.storeId,allStores:session.user.allStores},operation=`shift.media:${report.id}`;let reservedKey:string|undefined;
    try{const intent=await pendingWrites.reserveExclusive(scope,operation,[operation,`shift.update:${report.id}`,`shift.audit:${report.id}`],()=>uuid.v4().toLowerCase());if(!intent.created)throw Error('Còn thao tác báo cáo ca chưa đối chiếu. Mở Tài khoản để kiểm tra mã gốc.');reservedKey=intent.key;await api.deleteShiftMedia(report.id,file.id,file.stage,file.category,report.revision,intent.key);const proof=await api.shiftResult(intent.key);if(proof.receipt.id!==report.id)throw Error('Phiếu không khớp báo cáo.');await pendingWrites.complete(scope,operation,intent.key);onChanged();}catch(e){if(reservedKey&&isDefiniteClientRejection(e))await pendingWrites.complete(scope,operation,reservedKey).catch(()=>{});setError((e as Error).message);}finally{setBusy(false);}}
  return <View style={{gap:14}}><Text accessibilityRole="header" style={{color:theme.text,fontSize:18,fontWeight:'800'}}>Minh chứng PGD / KTNB</Text>
    <SegmentedBar value={stage} options={[{value:'pgd',label:'PGD kiểm kê'},{value:'audit',label:'KTNB đối soát'}]} disabled={busy} onChange={v=>setStage(v)}/>
    <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
      {SHIFT_PHOTOS.map(([value,label])=>{
        const count=(report.legacy_photos||[]).filter(slot=>stage==='pgd'&&slot===value).length+(report.media||[]).filter(m=>m.stage===stage&&m.category===value).length;
        const short=value==='door'?'An toàn cuối ca':label;
        return <Chip key={value} label={count?`${short} (${count})`:short} selected={category===value} disabled={busy} onPress={()=>setCategory(value)}/>;
      })}
    </View>
    <Text style={{color:theme.text,fontSize:14.5,fontWeight:'700'}}>{categoryLabel(category,SHIFT_PHOTOS.find(([v])=>v===category)?.[1]||category)}</Text>
    <KeyValueRow label="Số lượng minh chứng mục này" value={photoCount||videoCount ? [photoCount?`${photoCount} ảnh`:'',videoCount?`${videoCount} video`:''].filter(Boolean).join(' · ') + ' đã lưu' : 'Chưa có ảnh/video trong mục này'} emphasize={photoCount>0||videoCount>0} />
    {photoLimitReached&&writable&&<InlineError message="Phần này đã đạt tối đa 60 ảnh minh chứng. Xóa bớt ảnh cũ nếu cần thêm ảnh mới."/>}
    {!writable&&<Text style={{color:theme.muted,fontSize:13.5,lineHeight:20}}>{stage==='pgd'&&report.status==='submitted'
      ?(report.payload.report_type??'end_shift')==='end_shift'?'Báo cáo đã chốt. Mở lại báo cáo để bổ sung ảnh PGD.':'Báo cáo đã chốt. Ảnh PGD đang ở chế độ xem.'
      :stage==='audit'&&report.status==='draft'?'Chốt báo cáo trước khi thêm minh chứng KTNB.':'Tài khoản hoặc trạng thái hiện tại chỉ cho phép xem minh chứng.'}</Text>}
    <CollapsibleList key={batchKey} title="Minh chứng đã lưu" count={legacy.length+media.length}
      summary={`${legacy.length+media.length} tệp`} collapse={legacy.length+media.length>2}>
    {legacy.map(slot=><BillPhoto key={slot} context="minh chứng ca" label={`Ảnh cũ · ${slot}`} source={api!.shiftMediaSource(report.id,slot,true)}/>)}
    {media.map(m=><Card key={m.id} style={{gap:12}}><Text style={{color:theme.text,fontWeight:'700'}}>{m.filename}</Text>{m.mime_type.startsWith('image/')?<BillPhoto context="minh chứng ca" label={m.filename} source={api!.shiftMediaSource(report.id,m.id)}/>:m.mime_type.startsWith('video/')?<RecordVideoPlayer source={api!.shiftVideoSource(report.id,m.id,report.revision)} label={`Video ca · ${m.filename}`}/>:<Text style={{color:theme.muted}}>Tệp đính kèm không hỗ trợ xem trực tiếp.</Text>}{writable&&<Button size="sm" secondary danger label={`Xóa minh chứng ca · ${m.filename}`} disabled={busy} onPress={()=>setDeleting(m.id)}/>}</Card>)}
    </CollapsibleList>
    <PhotoBatch key={batchKey} cameraOnly captureGps disabled={!writable||busy||photoLimitReached} adapter={{identity:`shift:${report.id}:${stage}:${category}`,label:'Bộ ảnh minh chứng ca',operation:`shift.media:${report.id}`,conflicts:[`shift.media:${report.id}`,`shift.update:${report.id}`,`shift.audit:${report.id}`],
      prepare:async()=>{if(latestRevision.current.key!==batchKey||latestRevision.current.revision===null)latestRevision.current={key:batchKey,revision:(await api!.shift(String(report.id))).revision};return{revision:latestRevision.current.revision,stage,category};},
      upload:async(row,attempt,bytes)=>{const info=attempt as {revision:number;stage:'pgd'|'audit';category:string};const saved=await api!.saveShiftMedia(report.id,row.id,info.stage,info.category,info.revision,bytes,row.key,row.gps??null);latestRevision.current={key:batchKey,revision:saved.revision};const proof=await api!.shiftResult(row.key);if(proof.receipt.id!==report.id)throw Error('Phiếu minh chứng không khớp báo cáo gốc.');},
    }} nextSlot={rows=>`${category}-${rows.length+1}`} onSaved={onChanged}/>
    {writable&&<Button secondary label="Thêm video minh chứng ca" disabled={busy||(report.media||[]).filter(m=>m.stage===stage&&m.mime_type.startsWith('video/')).length>=3} onPress={()=>router.push({pathname:'/shift-video/[id]',params:{id:String(report.id),stage,category}})}/>}
    {!!error&&<InlineError message={error}/>}
    {report.status==='submitted'&&(stage==='pgd'||report.audit?.status==='confirmed')&&<ShiftTelegramStatus id={String(report.id)} stage={stage}/>}
    {deleting&&<ConfirmEdit title="Xóa minh chứng ca?" message={`${report.store_name} · ${stage==='pgd'?'PGD':'KTNB'} · ${category}`} confirmLabel="Xác nhận xóa minh chứng ca" onCancel={()=>setDeleting(null)} onConfirm={()=>{void remove();}}/>}
  </View>;
}
