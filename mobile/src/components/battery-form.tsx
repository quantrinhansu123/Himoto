import { KeyboardFormScrollView } from "./keyboard-form-scroll-view";
import {StagedPhotoPicker} from './staged-photo-picker';
import {guardStagedPhotos,linkStagedPhotos,bindStagedPhotos,unlinkStagedPhotos} from '@/lib/staged-photo-work';
import { useEffect,useRef,useState } from "react";
import { router,Stack,usePreventRemove } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { uuid } from "expo";
import { Pressable,Text,View,type ScrollViewInstance } from "react-native";
import { SafeAreaView } from 'react-native-safe-area-context';
import { BATTERY_PRODUCT_PRESETS,BATTERY_STATUSES,BATTERY_COLLECTION_METHODS,DEFAULT_BATTERY_NAME,batteryProductKind,batteryPaymentAccounts,batteryInputFromRow,addRentalMonths,parseBatteryInput,type BatteryContract,type MobileBatteryInput,type MobileBatteryOptions,type BatteryContractPrefill } from "../../../shared/mobile-battery";
import { useSession } from "@/providers/session";
import { haptics } from "@/lib/haptics";
import { toast } from "@/components/toast";
import { pendingWrites } from "@/lib/pending-writes";
import { releasePendingOnRejection } from "@/lib/write-error";
import { autoUploadStagedBatteryPhotos } from "@/lib/auto-upload-staged";
import { useTheme,money } from "@/theme";
import { DateField } from "./date-field";
import {BatteryCustomerPicker,BatteryStaffPicker} from './battery-people';
import { RentalDateTime } from "./rental-date-time";
import { ChoiceField,FormField } from "./form-fields";
import { Button,Card,InlineError } from "./ui";
import { ConfirmEdit } from "./editor-sheet";
import { BatteryPrintDialog } from "./battery-print-dialog";
const vietnamNow = () => new Date(Date.now()+7*3600000).toISOString().slice(0,16);
function blank(store:number,actorName:string,prefill?:BatteryContractPrefill):MobileBatteryInput{const now=vietnamNow();const value:MobileBatteryInput={store_id:store,customer_id:null,status:'renting',signed_on:now.slice(0,10),signed_place:'',customer_name:'',customer_phone:'',customer_address:'',customer_id_card:'',id_card_issued_on:'',id_card_issued_by:'',battery_name:DEFAULT_BATTERY_NAME,vehicle_license:'',vehicle_brand:'',vehicle_type:'',vehicle_color:'',vehicle_year:'',starts_at:now,ends_at:'',rent_price:null,price_unit:'tháng',package_name:'',paid_amount:null,paid_method:'',deposit_amount:null,deposit_note:'',deposit_method:'',notes:'',paid_account_type:'',paid_account_id:null,deposit_account_type:'',deposit_account_id:null,...prefill,collected_at:prefill?.collected_at||now,staff_name:prefill?.staff_name||(prefill ? '' : actorName)};if(!value.ends_at){value.ends_at=addRentalMonths(value.starts_at,1);if(!value.package_name)value.package_name='1 tháng';}return value;}
export function BatteryForm({record,options,prefill,sourceCode}:{record:BatteryContract|null;options:MobileBatteryOptions;prefill?:BatteryContractPrefill;sourceCode?:string}){
  const{api,session}=useSession(),cache=useQueryClient(),theme=useTheme(),[form,setForm]=useState<MobileBatteryInput>(()=>record?{...batteryInputFromRow(record),collected_at:record.collected_at||vietnamNow()}:blank(prefill?.store_id||options.defaultStoreId||0,session!.user.name,prefill)),[baseline]=useState(()=>JSON.stringify(form)),[busy,setBusy]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),[exit,setExit]=useState<(()=>void)|null>(null),[leaving,setLeaving]=useState(false);
  const[photosBusy,setPhotosBusy]=useState(false);const photoNamespace='battery-create';
  const stagePhotos=!record&&!sourceCode;
  const[previewHtml,setPreviewHtml]=useState('');const[previewLoading,setPreviewLoading]=useState(false);const[saveAndPrint,setSaveAndPrint]=useState(false);
  const scroll=useRef<ScrollViewInstance>(null),alive=useRef(true),running=useRef(false);useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);const prevent=usePreventRemove(!leaving&&(busy||pending||JSON.stringify(form)!==baseline),({repeat})=>{if(!busy)setExit(()=>repeat);});
  const update=<K extends keyof MobileBatteryInput>(key:K,value:MobileBatteryInput[K])=>setForm(previous=>({...previous,[key]:value}));
  const text=(key:keyof MobileBatteryInput,label:string,max=255,placeholder?:string)=><FormField key={key} label={label} value={String(form[key]??'')} onChangeText={v=>update(key,v as never)} editable={!busy&&!pending} maxLength={max} placeholder={placeholder} keyboardType={key==='customer_phone'?'phone-pad':key==='vehicle_year'?'number-pad':'default'} autoCapitalize={key==='vehicle_license'?'characters':'none'} multiline={key==='notes'} />;
  const amount = (key: 'rent_price' | 'paid_amount' | 'deposit_amount', label: string) =>
    <FormField label={label} placeholder="0" keyboardType="number-pad" editable={!busy&&!pending}
      value={form[key] == null ? '' : form[key].toLocaleString('vi-VN')}
      onChangeText={value => {
        const digits = value.replace(/\D/g, '').slice(0, 13);
        update(key, digits ? Number(digits) : null);
      }} />;
  function preview(openPrintAfter=false){
    try{
      parseBatteryInput({...form,...(record?{revision:record.revision}:{request_id:'00000000-0000-4000-8000-000000000001'})},!!record,{paid:record?.legacy_paid_amount||0,deposit:record?.legacy_deposit_amount||0});
      if(form.paid_account_id&&!batteryPaymentAccounts(options.accounts,form.store_id,form.paid_account_type||'').some(a=>a.id===form.paid_account_id))
        throw Error('Tài khoản thu tiền thuê không thuộc cơ sở đã chọn.');
      if(form.deposit_account_id&&!batteryPaymentAccounts(options.accounts,form.store_id,form.deposit_account_type||'').some(a=>a.id===form.deposit_account_id))
        throw Error('Tài khoản thu cọc không thuộc cơ sở đã chọn.');
      setError('');setSaveAndPrint(openPrintAfter);void save(openPrintAfter);
    }catch(cause){
      setError((cause as Error).message);
      requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: true }));
    }
  }
  async function loadPrintPreview(){if(!api||previewLoading)return;setPreviewLoading(true);setError('');try{const result=await api.batteryPrintPreview({...form,...(record?{code:record.code}:{})});if(alive.current)setPreviewHtml(result.html);}catch(cause){if(alive.current)setError((cause as Error).message);}finally{if(alive.current)setPreviewLoading(false);}}
  async function save(printOverride?: boolean){if(!api||!session||running.current||photosBusy)return;const shouldPrint=printOverride??saveAndPrint;running.current=true;setBusy(true);setError('');const scope={origin:api.origin,userId:session.user.id,storeId:session.user.allStores?null:session.user.storeId,allStores:session.user.allStores},operation=record?`battery.update:${record.id}`:'battery.create';
    let reservedKey:string|null=null;
    try{
      if(stagePhotos)await guardStagedPhotos(scope,photoNamespace);
      const conflicts=record?['update','delete','renew','collect_renewal','return'].map(a=>`battery.${a}:${record.id}`):[operation],intent=await pendingWrites.reserveExclusive(scope,operation,conflicts,()=>uuid.v4().toLowerCase());
      if(!alive.current)return;
      setPending(true);
      if(!intent.created)throw Error('Còn thao tác pin / sạc chưa đối chiếu. Mở Tài khoản để kiểm tra mã gốc.');
      reservedKey=intent.key;
      if(stagePhotos)await linkStagedPhotos(scope,intent.key,photoNamespace);
      const result=await api.saveBattery(record?String(record.id):null,{...form,...(record?{revision:record.revision}:{})},intent.key);
      const photoBatchId=stagePhotos?await bindStagedPhotos(scope,result.id,intent.key,photoNamespace):null;
      let photosUploaded=false;
      if(photoBatchId){
        photosUploaded=await autoUploadStagedBatteryPhotos(api,scope,result.id,'rental',intent.key,photoBatchId,photoNamespace);
      }
      if(!alive.current)return;
      if(!photoBatchId||photosUploaded){
        await pendingWrites.complete(scope,operation,intent.key).catch(()=>{});
        for(const key of [['batteries'],['battery'],['battery-media'],['battery-telegram'],['contract-detail'],['contract-operation'],['record'],['cashbook'],['cashbook-accounts'],['cashbook-account'],['cashbook-account-transactions']])void cache.invalidateQueries({queryKey:key});
        setLeaving(true);prevent();
        haptics.success();
        toast.success(record?'Đã lưu thay đổi hợp đồng pin.':photosUploaded?'Đã tạo hợp đồng pin và tải ảnh.':'Đã tạo hợp đồng pin / sạc.');
        if(sourceCode)router.replace({pathname:'/battery-result/[key]',params:{key:intent.key,linked:'1',...(shouldPrint?{print:'1'}:{})}});
        else if(shouldPrint)router.replace({pathname:'/print/[kind]/[id]',params:{kind:'battery-contracts',id:String(result.id)}});
        else router.replace({pathname:'/battery/[id]',params:{id:String(result.id)}});
        return;
      }
      setLeaving(true);prevent();router.replace({pathname:'/battery-result/[key]',params:{key:intent.key,...(shouldPrint?{print:'1'}:{})}});
    }catch(cause){
      if(reservedKey&&await releasePendingOnRejection(scope,operation,reservedKey,cause)){
        if(stagePhotos)await unlinkStagedPhotos(scope,reservedKey,photoNamespace).catch(()=>{});
        if(alive.current)setPending(false);
      }
      if(alive.current){
        setError((cause as Error).message);
        requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: true }));
      }
    }finally{running.current=false;if(alive.current)setBusy(false);}
  }
  const disabled = busy || pending;
  const store = options.stores.find(item => item.id === form.store_id);
  const heading = (label: string) => <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 15, fontWeight: '700' }}>{label}</Text>;
  const hint = (label: string) => <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>{label}</Text>;
  function account(purpose: 'paid' | 'deposit', label: string) {
    const method = form[`${purpose}_account_type`] || '';
    const accounts = method ? batteryPaymentAccounts(options.accounts, form.store_id, method) : [];
    return <>
      <ChoiceField label={label} mode="modal" value={method} choices={[...BATTERY_COLLECTION_METHODS]} disabled={disabled} onChange={value => {
        const next = value as NonNullable<MobileBatteryInput['paid_account_type']>;
        setForm(previous => ({ ...previous, [`${purpose}_account_type`]: next, [`${purpose}_account_id`]: null,
          [`${purpose}_method`]: next === 'cash' ? 'TM' : next ? 'CK' : '' }));
      }} />
      {method !== '' && <>
        <ChoiceField label={purpose === 'paid' ? 'Tài khoản nhận tiền thuê' : 'Tài khoản nhận tiền cọc'} mode="modal"
          value={String(form[`${purpose}_account_id`] || '')} choices={[{ value: '', label: 'Chọn tài khoản nhận' }, ...accounts.map(a => ({value: String(a.id), label: a.label}))]}
          disabled={disabled} onChange={value => update(`${purpose}_account_id`, value ? Number(value) : null)} />
        {!accounts.length && <InlineError message="Không có tài khoản đang hoạt động phù hợp với cơ sở đã chọn." />}
      </>}
    </>;
  }

  const footer = <View style={{ padding: 12, backgroundColor: theme.surface, borderTopWidth: 1, borderColor: theme.border }}>
    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 6 }}>
      <Button size="sm" secondary label="Đóng" disabled={busy} onPress={() => router.back()} />
      <Button size="sm" secondary label="Xem mẫu in" loading={previewLoading} disabled={disabled} onPress={() => void loadPrintPreview()} />
      <Button size="sm" secondary label="Lưu" loading={busy && !saveAndPrint} disabled={pending || photosBusy || busy} onPress={() => preview(false)} />
      <Button size="sm" label="Lưu và in" loading={busy && saveAndPrint} disabled={pending || photosBusy || busy} onPress={() => preview(true)} />
    </View>
  </View>;
  const linkLabel = sourceCode || record?.vehicle_contract_code || (form.vehicle_contract_id ? `#${form.vehicle_contract_id}` : '');
  return <SafeAreaView edges={['bottom','left','right']} style={{flex:1,backgroundColor:theme.background}}>
    <Stack.Screen options={{ title: sourceCode ? `Thuê pin / sạc · ${sourceCode}` : record ? `Sửa hợp đồng thuê pin ${record.code}` : 'Tạo hợp đồng thuê pin' }} />
    <KeyboardFormScrollView ref={scroll} footer={footer} contentContainerStyle={{padding:16,gap:12,maxWidth:760,width:'100%',alignSelf:'center'}}>
      {linkLabel && hint(`Liên kết hợp đồng xe ${linkLabel}. Chọn Pin, Sạc hoặc Pin + Sạc, kiểm tra giá rồi lưu.`)}
      <Card style={{gap:10,padding:12}}>
        {heading('Thông tin chung')}
        <ChoiceField label="Cơ sở cho thuê *" mode="modal" value={String(form.store_id || '')}
          choices={options.stores.filter(s => session!.user.allStores || s.id === session!.user.storeId)
            .filter(s => ['active','opening'].includes(s.status) || s.id === record?.store_id || s.id === prefill?.store_id)
            .map(s => ({ value: String(s.id), label: s.name }))}
          disabled={disabled} onChange={value => {
            const store_id = Number(value);
            setForm(previous => ({
              ...previous, store_id,
              paid_account_id: batteryPaymentAccounts(options.accounts, store_id, previous.paid_account_type || '').some(a => a.id === previous.paid_account_id) ? previous.paid_account_id : null,
              deposit_account_id: batteryPaymentAccounts(options.accounts, store_id, previous.deposit_account_type || '').some(a => a.id === previous.deposit_account_id) ? previous.deposit_account_id : null,
            }));
          }} />
        <ChoiceField label="Trạng thái" mode="modal" value={form.status} choices={[...BATTERY_STATUSES]} disabled={disabled} onChange={v => update('status', v as BatteryContract['status'])} />
        <BatteryStaffPicker value={form.staff_name} disabled={disabled} onChange={v => update('staff_name',v)} />
        <DateField label="Ngày ký *" value={form.signed_on} disabled={disabled} showClear={false} onChange={v => update('signed_on',v)} />
        {text('signed_place','Nơi ký (Tại)',255,store?.address ? `Mặc định: ${store.address}` : 'Mặc định: địa chỉ cơ sở')}
      </Card>
      <Card style={{gap:10,padding:12}}>
        {heading('Bên B (Bên thuê)')}
        <BatteryCustomerPicker value={form} disabled={disabled} onChange={next => setForm(previous => ({...previous,...next}))} />
        {text('customer_name','Họ tên Ông/Bà *',255)}
        {text('customer_phone','Điện thoại',32)}
        {text('customer_address','Địa chỉ',500)}
        {text('customer_id_card','Số CCCD',32)}
        <DateField label="Cấp ngày" value={form.id_card_issued_on} disabled={disabled} onChange={v => update('id_card_issued_on',v)} />
        {text('id_card_issued_by','Nơi cấp',255,'Mặc định: Cục cảnh sát')}
      </Card>
      <Card style={{gap:10,padding:12}}>
        {heading('Điều 1 · Pin / sạc và xe của khách')}
        <View accessibilityRole="tablist" style={{flexDirection:'row',gap:4,borderBottomWidth:1,borderColor:theme.border}}>
          {BATTERY_PRODUCT_PRESETS.map(option => {
            const selected = batteryProductKind(form.battery_name) === option.value;
            return <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{selected,disabled}} aria-selected={selected} disabled={disabled}
              onPress={() => update('battery_name',option.name)} style={{padding:10,minHeight:44,borderBottomWidth:2,borderBottomColor:selected?theme.primary:'transparent'}}>
              <Text style={{color:selected?theme.primary:theme.text,fontWeight:selected?'700':'400'}}>{option.label}</Text>
            </Pressable>;
          })}
        </View>
        {text('battery_name','Loại pin / sạc cho thuê *',255)}
        {text('vehicle_license','Biển số xe của khách',32)}
        {text('vehicle_brand','Nhãn hiệu',120)}
        {text('vehicle_type','Loại xe',120)}
        {text('vehicle_color','Màu sắc',60)}
        {text('vehicle_year','Năm sản xuất',10)}
      </Card>
      <Card style={{gap:10,padding:12}}>
        {heading('Điều 2 · Thời hạn, giá thuê, thanh toán')}
        <RentalDateTime label="bắt đầu" combinedLabel="Bắt đầu (24h) *" value={form.starts_at} disabled={disabled}
          onChange={v => setForm(previous => ({...previous,starts_at:v,...(previous.ends_at===addRentalMonths(previous.starts_at,1)?{ends_at:addRentalMonths(v,1)}:{})}))} />
        <RentalDateTime label="kết thúc" combinedLabel="Đến (24h)" value={form.ends_at} disabled={disabled} allowClear onChange={v => update('ends_at',v)} />
        <View style={{alignItems:'flex-start'}}><Button size="sm" secondary label="Gợi ý thuê 1 tháng" disabled={disabled}
          onPress={() => setForm(previous => ({...previous,ends_at:addRentalMonths(previous.starts_at,1),price_unit:'tháng',package_name:'1 tháng'}))} /></View>
        {amount('rent_price','Giá thuê (đ)')}
        {text('price_unit','Đơn vị tính (/…)',30,'tháng, tuần, ngày…')}
        {amount('paid_amount','Đã thanh toán (đ)')}
        {account('paid','Hình thức thanh toán')}
        {text('package_name','Gói thuê',120)}
        {amount('deposit_amount','Tiền cọc đã nhận (đ)')}
        {account('deposit','Hình thức đặt cọc')}
        {!!(record?.legacy_paid_amount || record?.legacy_deposit_amount) && hint(`Đã thu trên app cũ: tiền thuê ${money(record?.legacy_paid_amount || 0)}, tiền cọc ${money(record?.legacy_deposit_amount || 0)}. Chỉ chọn tài khoản nhận khi thu thêm.`)}
        <RentalDateTime label="nhận tiền" combinedLabel="Thời điểm nhận tiền *" value={form.collected_at || ''} disabled={disabled} onChange={v => update('collected_at',v)} />
        {hint('Tiền thuê đã thanh toán và tiền cọc được ghi thành phiếu thu riêng vào tài khoản đã chọn. Khi sửa, chỉ phần tăng thêm được ghi phiếu mới; không thu lại số đã nhận.')}
        {text('deposit_note','Tài sản thế chấp / ghi chú cọc',500)}
        {text('notes','Ghi chú nội bộ (không in)',2000)}
      </Card>
      {stagePhotos && <StagedPhotoPicker namespace={photoNamespace} label="Bộ ảnh thuê pin / sạc" disabled={disabled} onBusyChange={setPhotosBusy}/>}
      {!!error && <InlineError message={error} />}
      {pending&&!busy&&<Button secondary label="Đối chiếu hợp đồng pin trong Tài khoản" onPress={()=>{setLeaving(true);prevent();router.push('/(tabs)/account');}} />}
    {!!previewHtml && <BatteryPrintDialog code={record?.code} html={previewHtml} onClose={() => setPreviewHtml('')} />}
    {exit&&<ConfirmEdit title="Rời hợp đồng pin?" message={pending?'Mã gốc vẫn giữ trong Tài khoản để đối chiếu. Không tạo lần lưu mới trước khi kiểm tra.':'Các thay đổi biểu mẫu chưa lưu sẽ bị bỏ.'} confirmLabel="Rời biểu mẫu pin" onCancel={()=>setExit(null)} onConfirm={()=>{const repeat=exit;setExit(null);setLeaving(true);prevent();repeat();}} />}
    </KeyboardFormScrollView></SafeAreaView>;
}
