import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import {StagedPhotoPicker} from './staged-photo-picker';
import {guardStagedPhotos,linkStagedPhotos,bindStagedPhotos,unlinkStagedPhotos} from '@/lib/staged-photo-work';
import { useEffect,useRef,useState } from "react";
import { router,usePreventRemove } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Modal,Platform,Pressable,Text,View } from "react-native";
import { SafeAreaView } from 'react-native-safe-area-context';
import { BATTERY_PRODUCT_PRESETS,BATTERY_STATUSES,BATTERY_COLLECTION_METHODS,DEFAULT_BATTERY_NAME,batteryPaymentAccounts,batteryInputFromRow,addRentalMonths,parseBatteryInput,type BatteryContract,type MobileBatteryInput,type MobileBatteryOptions,type BatteryContractPrefill } from "../../../shared/mobile-battery";
import { useSession } from "@/providers/session";
import { pendingWrites } from "@/lib/pending-writes";
import { releasePendingOnRejection } from "@/lib/write-error";
import { useTheme,money } from "@/theme";
import { DateField } from "./date-field";
import {BatteryCustomerPicker,BatteryStaffPicker} from './battery-people';
import { RentalDateTime } from "./rental-date-time";
import { ChoiceField,FormField } from "./form-fields";
import { ShiftNumberField } from "./shift-number-field";
import { Button,Card,InlineError,KeyValueRow,SegmentedBar } from "./ui";
import { ConfirmEdit } from "./editor-sheet";
import { PrintPaper } from "./print-paper";
function blank(store:number,actorName:string,prefill?:BatteryContractPrefill):MobileBatteryInput{const now=new Date(Date.now()+7*3600000).toISOString().slice(0,16);const value:MobileBatteryInput={store_id:store,customer_id:null,status:'renting',signed_on:now.slice(0,10),signed_place:'',customer_name:'',customer_phone:'',customer_address:'',customer_id_card:'',id_card_issued_on:'',id_card_issued_by:'',battery_name:DEFAULT_BATTERY_NAME,vehicle_license:'',vehicle_brand:'',vehicle_type:'',vehicle_color:'',vehicle_year:'',starts_at:now,ends_at:'',rent_price:null,price_unit:'tháng',package_name:'',paid_amount:null,paid_method:'',deposit_amount:null,deposit_note:'',deposit_method:'',notes:'',paid_account_type:'',paid_account_id:null,deposit_account_type:'',deposit_account_id:null,collected_at:now,...prefill,staff_name:prefill?.staff_name||actorName||''};if(!value.ends_at){value.ends_at=addRentalMonths(value.starts_at,1);if(!value.package_name)value.package_name='1 tháng';}return value;}
export function BatteryForm({record,options,prefill}:{record:BatteryContract|null;options:MobileBatteryOptions;prefill?:BatteryContractPrefill}){
  const{api,session}=useSession(),cache=useQueryClient(),theme=useTheme(),[form,setForm]=useState<MobileBatteryInput>(()=>record?batteryInputFromRow(record):blank(prefill?.store_id||options.defaultStoreId||0,session!.user.name,prefill)),[baseline]=useState(()=>JSON.stringify(form)),[part,setPart]=useState('general'),[busy,setBusy]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),[confirm,setConfirm]=useState(false),[exit,setExit]=useState<(()=>void)|null>(null),[leaving,setLeaving]=useState(false);
  const[photosBusy,setPhotosBusy]=useState(false);const photoNamespace='battery-create';
  const[customProduct,setCustomProduct]=useState(()=>Boolean(record&&!BATTERY_PRODUCT_PRESETS.some(p=>p.name===record.battery_name)));
  const[previewHtml,setPreviewHtml]=useState('');const[previewLoading,setPreviewLoading]=useState(false);const[saveAndPrint,setSaveAndPrint]=useState(false);
  const alive=useRef(true),running=useRef(false);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);const prevent=usePreventRemove(!leaving&&(busy||pending||JSON.stringify(form)!==baseline),({repeat})=>{if(!busy)setExit(()=>repeat);});
  const update=<K extends keyof MobileBatteryInput>(key:K,value:MobileBatteryInput[K])=>setForm(previous=>({...previous,[key]:value}));
  const text=(key:keyof MobileBatteryInput,label:string,max=255,placeholder?:string)=><FormField key={key} label={label} value={String(form[key]??'')} onChangeText={v=>update(key,v as never)} editable={!busy&&!pending} maxLength={max} placeholder={placeholder} keyboardType={key==='customer_phone'?'phone-pad':key==='vehicle_year'?'number-pad':'default'} autoCapitalize={key==='vehicle_license'?'characters':'none'} multiline={key==='customer_address'||key==='notes'||key==='deposit_note'} />;
  function preview(openPrintAfter=false){
    try{
      parseBatteryInput({...form,...(record?{revision:record.revision}:{request_id:'00000000-0000-4000-8000-000000000001'})},!!record,{paid:record?.legacy_paid_amount||0,deposit:record?.legacy_deposit_amount||0});
      if(form.paid_account_id&&!batteryPaymentAccounts(options.accounts,form.store_id,form.paid_account_type||'').some(a=>a.id===form.paid_account_id))
        throw Error('Tài khoản thu tiền thuê không thuộc cơ sở đã chọn.');
      if(form.deposit_account_id&&!batteryPaymentAccounts(options.accounts,form.store_id,form.deposit_account_type||'').some(a=>a.id===form.deposit_account_id))
        throw Error('Tài khoản thu cọc không thuộc cơ sở đã chọn.');
      setError('');setSaveAndPrint(openPrintAfter);setConfirm(true);
    }catch(cause){
      const msg=(cause as Error).message;
      setError(msg);
      const lower=msg.toLowerCase();
      if(lower.includes('cơ sở')||lower.includes('trạng thái')||lower.includes('ngày ký'))setPart('general');
      else if(lower.includes('khách')||lower.includes('cccd')||lower.includes('số điện thoại'))setPart('customer');
      else if(lower.includes('loại pin')||lower.includes('pin / sạc')||lower.includes('sản phẩm')||lower.includes('biển số')||lower.includes('xe'))setPart('product');
      else if(lower.includes('tiền')||lower.includes('cọc')||lower.includes('tài khoản')||lower.includes('thuê')||lower.includes('bắt đầu')||lower.includes('kết thúc')||lower.includes('giá'))setPart('payment');
    }
  }
  async function loadPrintPreview(){if(!api||previewLoading)return;setPreviewLoading(true);setError('');try{const result=await api.batteryPrintPreview({...form,...(record?{code:record.code}:{})});if(alive.current)setPreviewHtml(result.html);}catch(cause){if(alive.current)setError((cause as Error).message);}finally{if(alive.current)setPreviewLoading(false);}}
  async function printPreviewHtml(){if(!previewHtml||Platform.OS==='web')return;try{const Print=await import('expo-print');await Print.printAsync({html:previewHtml,width:595.28,height:841.89,orientation:Print.Orientation.portrait});}catch(cause){if(alive.current)setError((cause as Error).message);}}
  async function save(){if(!api||!session||running.current||photosBusy)return;running.current=true;setBusy(true);setError('');setConfirm(false);const scope={origin:api.origin,userId:session.user.id,storeId:session.user.allStores?null:session.user.storeId,allStores:session.user.allStores},operation=record?`battery.update:${record.id}`:'battery.create';
    let reservedKey:string|null=null;
    try{
      if(!record)await guardStagedPhotos(scope,photoNamespace);
      const conflicts=record?['update','delete','renew','collect_renewal','return'].map(a=>`battery.${a}:${record.id}`):[operation],intent=await pendingWrites.reserveExclusive(scope,operation,conflicts,()=>uuid.v4().toLowerCase());
      if(!alive.current)return;
      setPending(true);
      if(!intent.created)throw Error('Còn thao tác pin / sạc chưa đối chiếu. Mở Tài khoản để kiểm tra mã gốc.');
      reservedKey=intent.key;
      if(!record)await linkStagedPhotos(scope,intent.key,photoNamespace);
      const result=await api.saveBattery(record?String(record.id):null,{...form,...(record?{revision:record.revision}:{})},intent.key);
      const photoBatchId=!record?await bindStagedPhotos(scope,result.id,intent.key,photoNamespace):null;
      if(!alive.current)return;
      if(!photoBatchId){
        await pendingWrites.complete(scope,operation,intent.key).catch(()=>{});
        for(const key of [['batteries'],['battery'],['cashbook'],['cashbook-accounts'],['cashbook-account'],['cashbook-account-transactions']])void cache.invalidateQueries({queryKey:key});
        setLeaving(true);prevent();
        if(saveAndPrint)router.replace({pathname:'/print/[kind]/[id]',params:{kind:'battery-contracts',id:String(result.id)}});
        else router.replace({pathname:'/battery/[id]',params:{id:String(result.id)}});
        return;
      }
      setLeaving(true);prevent();router.replace({pathname:'/battery-result/[key]',params:{key:intent.key,...(saveAndPrint?{print:'1'}:{})}});
    }catch(cause){
      if(reservedKey&&await releasePendingOnRejection(scope,operation,reservedKey,cause)){
        if(!record)await unlinkStagedPhotos(scope,reservedKey,photoNamespace).catch(()=>{});
        if(alive.current)setPending(false);
      }
      if(alive.current)setError((cause as Error).message);
    }finally{running.current=false;if(alive.current)setBusy(false);}
  }
  function account(purpose:'paid'|'deposit',label:string){const method=form[`${purpose}_account_type`]||'',accounts=batteryPaymentAccounts(options.accounts,form.store_id,method),amount=form[purpose==='paid'?'paid_amount':'deposit_amount'],baseline=purpose==='paid'?record?.legacy_paid_amount:record?.legacy_deposit_amount;return <Card style={{gap:14}}><ShiftNumberField label={label} value={amount} nullable disabled={busy||pending} onChange={v=>update(purpose==='paid'?'paid_amount':'deposit_amount',v)} /><ChoiceField label={`Hình thức ${label.toLowerCase()}`} value={method} choices={[...BATTERY_COLLECTION_METHODS]} disabled={busy||pending} onChange={v=>{const methodVal=v as NonNullable<typeof form.paid_account_type>;const nextAccounts=batteryPaymentAccounts(options.accounts,form.store_id,methodVal);setForm(previous=>({...previous,[`${purpose}_account_type`]:methodVal,[`${purpose}_account_id`]:nextAccounts.length===1?nextAccounts[0].id:null,[`${purpose}_method`]:methodVal==='cash'?'TM':methodVal?'CK':''}));}} />{!!method&&<><ChoiceField label={`Tài khoản ${label.toLowerCase()}`} value={String(form[`${purpose}_account_id`]||'')} choices={[{value:'',label:Number(baseline)>0?'Giữ khoản thu từ app cũ':'Chọn tài khoản nhận tiền'},...accounts.map(a=>({value:String(a.id),label:a.label}))]} disabled={busy||pending} onChange={v=>update(`${purpose}_account_id`,v?Number(v):null)} searchable />{accounts.length===0&&<InlineError message="Không có tài khoản đang hoạt động phù hợp với cơ sở đã chọn." />}</>}{Number(baseline)>0&&<Text style={{color:theme.muted,lineHeight:24}}>Đã thu app cũ: {money(Number(baseline))}. Chỉ chọn tài khoản mới khi thu tăng thêm.</Text>}</Card>;}
  return <SafeAreaView edges={['bottom','left','right']} style={{flex:1,backgroundColor:theme.background}}><KeyboardFormScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:16,paddingBottom:40,gap:14,maxWidth:760,width:'100%',alignSelf:'center'}}>
    <Card style={{gap:8}}>
      <Text accessibilityRole="header" style={{color:theme.text,fontSize:20,fontWeight:'800'}}>{record?`Sửa hợp đồng · ${record.code}`:'Tạo hợp đồng thuê pin / sạc'}</Text>
      {form.vehicle_contract_id&&<KeyValueRow label="Liên kết HĐ xe" value={record?.vehicle_contract_code||`#${form.vehicle_contract_id}`}/>}
    </Card>
    <SegmentedBar value={part} options={[{value:'general',label:'Chung'},{value:'customer',label:'Bên thuê'},{value:'product',label:'Pin & xe'},{value:'payment',label:'Thanh toán'}]} disabled={busy} onChange={setPart} />
    {part==='general'&&<Card style={{gap:16}}><ChoiceField label="Cơ sở cho thuê pin *" value={String(form.store_id||'')} searchable choices={options.stores.filter(s=>session!.user.allStores||s.id===session!.user.storeId).filter(s=>['active','opening'].includes(s.status)||s.id===record?.store_id||s.id===prefill?.store_id).map(s=>({value:String(s.id),label:s.name}))} disabled={busy||pending} onChange={v=>{const nextStore=Number(v);setForm(previous=>{const paidOk=previous.paid_account_id&&batteryPaymentAccounts(options.accounts,nextStore,previous.paid_account_type||'').some(a=>a.id===previous.paid_account_id);const depOk=previous.deposit_account_id&&batteryPaymentAccounts(options.accounts,nextStore,previous.deposit_account_type||'').some(a=>a.id===previous.deposit_account_id);return{...previous,store_id:nextStore,paid_account_id:paidOk?previous.paid_account_id:null,deposit_account_id:depOk?previous.deposit_account_id:null};});}} /><ChoiceField label="Trạng thái hợp đồng pin *" value={form.status} choices={[...BATTERY_STATUSES]} disabled={busy||pending} onChange={v=>update('status',v as BatteryContract['status'])} /><BatteryStaffPicker value={form.staff_name} disabled={busy||pending} onChange={v=>update('staff_name',v)} /><DateField label="Ngày ký hợp đồng pin" value={form.signed_on} disabled={busy||pending} onChange={v=>update('signed_on',v)} />{text('signed_place','Nơi ký hợp đồng pin',255,'VD: Hà Nội')}</Card>}
    {part==='customer'&&<Card style={{gap:16}}><BatteryCustomerPicker value={form} disabled={busy||pending} onChange={next=>setForm(previous=>({...previous,...next}))}/>{text('customer_name','Tên khách thuê pin *',255,'Nhập họ tên khách hàng')}{text('customer_phone','Số điện thoại khách thuê pin',32,'VD: 0912345678')}{text('customer_address','Địa chỉ khách thuê pin',500,'Số nhà, đường, phường/xã…')}{text('customer_id_card','CCCD khách thuê pin',32,'9 hoặc 12 chữ số')}<DateField label="Ngày cấp CCCD thuê pin" value={form.id_card_issued_on} disabled={busy||pending} onChange={v=>update('id_card_issued_on',v)} />{text('id_card_issued_by','Nơi cấp CCCD thuê pin',255,'VD: Cục CSQLHC về TTXH')}</Card>}
    {part==='product'&&<Card style={{gap:16}}><ChoiceField label="Sản phẩm cho thuê" value={customProduct?'other':BATTERY_PRODUCT_PRESETS.find(p=>p.name===form.battery_name)?.value||'other'} choices={[...BATTERY_PRODUCT_PRESETS,{value:'other',label:'Tên sản phẩm khác'}]} disabled={busy||pending} onChange={v=>{const preset=BATTERY_PRODUCT_PRESETS.find(p=>p.value===v);if(preset){setCustomProduct(false);update('battery_name',preset.name);}else{setCustomProduct(true);if(BATTERY_PRODUCT_PRESETS.some(p=>p.name===form.battery_name))update('battery_name','');}}} />{text('battery_name','Tên pin / sạc cho thuê *',255,'VD: Pin Lithium 72V')}{text('vehicle_license','Biển số xe của khách thuê pin',32,'VD: 29E1-12345')}{text('vehicle_brand','Nhãn hiệu xe thuê pin',120,'VD: VinFast, Dat Bike…')}{text('vehicle_type','Loại xe thuê pin',120,'VD: Evo200, Feliz S…')}{text('vehicle_color','Màu xe thuê pin',60,'VD: Đen, Trắng…')}{text('vehicle_year','Năm sản xuất xe thuê pin',10,'VD: 2025')}</Card>}
    {part==='payment'&&<><Card style={{gap:16}}><RentalDateTime label="bắt đầu thuê pin" value={form.starts_at} disabled={busy||pending} onChange={v=>setForm(previous=>({...previous,starts_at:v,...(previous.ends_at===addRentalMonths(previous.starts_at,1)?{ends_at:addRentalMonths(v,1)}:{})}))} /><RentalDateTime label="kết thúc thuê pin" value={form.ends_at} disabled={busy||pending} onChange={v=>update('ends_at',v)} /><Button secondary label="Gợi ý thuê 1 tháng" disabled={busy||pending} onPress={()=>setForm(previous=>({...previous,ends_at:addRentalMonths(previous.starts_at,1),price_unit:'tháng',package_name:'1 tháng'}))} /><ShiftNumberField label="Giá thuê pin / sạc" value={form.rent_price} nullable disabled={busy||pending} onChange={v=>update('rent_price',v)} />{text('price_unit','Đơn vị giá thuê pin',30,'tháng / ngày')}</Card>{account('paid','Tiền thuê đã thanh toán')}<Card style={{gap:16}}>{text('package_name','Gói thuê pin',120,'VD: 1 tháng')}</Card>{account('deposit','Tiền cọc đã nhận')}<Card style={{gap:16}}><Text style={{color:theme.muted,fontSize:13,lineHeight:20}}>Khi ghi tiền thuê hoặc tiền cọc tăng thêm, hệ thống tự động tạo phiếu thu vào đúng tài khoản đã chọn.</Text><RentalDateTime label="đã nhận tiền pin" value={form.collected_at||''} disabled={busy||pending} onChange={v=>update('collected_at',v)} />{text('deposit_note','Ghi chú cọc pin / sạc',500,'Ghi chú giữ cọc hoặc điều kiện hoàn')}{text('notes','Ghi chú nội bộ (không in)',2000,'Ghi chú nội bộ')}</Card></>}
    {!record&&<StagedPhotoPicker namespace={photoNamespace} label="Bộ ảnh thuê pin / sạc" disabled={busy||pending} onBusyChange={setPhotosBusy}/>}
    {!!error&&<InlineError message={error} />}
    <Button secondary label="Xem mẫu in" loading={previewLoading} disabled={busy||pending} onPress={()=>{void loadPrintPreview();}} />
    <View style={{flexDirection:'row',gap:10}}>
      <Button equalWidth label="Lưu" loading={busy&&!saveAndPrint} disabled={pending||photosBusy} onPress={()=>preview(false)} />
      <Button equalWidth secondary label="Lưu và in" loading={busy&&saveAndPrint} disabled={pending||photosBusy} onPress={()=>preview(true)} />
    </View>
    {pending&&!busy&&<Button secondary label="Đối chiếu hợp đồng pin trong Tài khoản" onPress={()=>{setLeaving(true);prevent();router.push('/(tabs)/account');}} />}
    <Modal visible={!!previewHtml} animationType="slide" onRequestClose={()=>setPreviewHtml('')}>
      <SafeAreaView style={{flex:1,backgroundColor:theme.background}}>
        <View style={{padding:14,flexDirection:'row',justifyContent:'space-between',alignItems:'center',borderBottomWidth:1,borderBottomColor:theme.border,backgroundColor:theme.surface}}>
          <Text style={{color:theme.text,fontSize:16,fontWeight:'700'}}>Mẫu in hợp đồng pin / sạc</Text>
          <Pressable accessibilityRole="button" onPress={()=>setPreviewHtml('')}><Text style={{color:theme.primary,fontWeight:'700',fontSize:15}}>Đóng</Text></Pressable>
        </View>
        <View style={{flex:1}}>{!!previewHtml&&<PrintPaper html={previewHtml}/>}</View>
        <View style={{padding:14,flexDirection:'row',gap:10,borderTopWidth:1,borderTopColor:theme.border,backgroundColor:theme.surface}}>
          {Platform.OS!=='web'&&<Button equalWidth size="sm" label="Mở hộp thoại in" onPress={()=>{void printPreviewHtml();}} />}
          <Button equalWidth size="sm" secondary label="Đóng xem trước" onPress={()=>setPreviewHtml('')} />
        </View>
      </SafeAreaView>
    </Modal>
    {confirm&&<ConfirmEdit title="Lưu hợp đồng pin / sạc?" message={`${form.customer_name} · ${form.battery_name}\n${options.stores.find(s=>s.id===form.store_id)?.name||''}\nGiá thuê: ${form.rent_price===null?'Chưa ghi':money(form.rent_price)}\nĐã thu thuê: ${form.paid_amount===null?'Chưa ghi':money(form.paid_amount)}\nĐã nhận cọc: ${form.deposit_amount===null?'Chưa ghi':money(form.deposit_amount)}\nKhoản thu tăng thêm sẽ tạo phiếu thu vào đúng tài khoản đã chọn.`} confirmLabel="Xác nhận lưu hợp đồng pin" onCancel={()=>setConfirm(false)} onConfirm={()=>{void save();}} />}
    {exit&&<ConfirmEdit title="Rời hợp đồng pin?" message={pending?'Mã gốc vẫn giữ trong Tài khoản để đối chiếu. Không tạo lần lưu mới trước khi kiểm tra.':'Các thay đổi biểu mẫu chưa lưu sẽ bị bỏ.'} confirmLabel="Rời biểu mẫu pin" onCancel={()=>setExit(null)} onConfirm={()=>{const repeat=exit;setExit(null);setLeaving(true);prevent();repeat();}} />}
  </KeyboardFormScrollView></SafeAreaView>;
}
