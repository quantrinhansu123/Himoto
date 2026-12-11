import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ScrollView,Text,View} from 'react-native';
import {router,Stack,useFocusEffect,usePreventRemove} from 'expo-router';
import {useQueryClient} from '@tanstack/react-query';
import {SafeAreaView} from 'react-native-safe-area-context';
import type {MobileSwapReceipt} from '../../../shared/mobile-swaps';
import {useSession} from '@/providers/session';
import {pendingWrites} from '@/lib/pending-writes';
import {useTheme} from '@/theme';
import {Button,Card,InlineError,StateView} from './ui';
import {ConfirmEdit} from './editor-sheet';
import {InlineRecordMedia} from './inline-record-media';

export function SwapRecovery({id,receiptKey}:{id:string;receiptKey?:string}) {
  const {api,session}=useSession();
  if(!/^[1-9]\d{0,14}$/.test(id)||!api||!session||!session.user.permissions.includes('contracts.read')||!session.user.permissions.includes('contracts.return')||!session.user.permissions.includes('vehicles.read'))
    return <StateView title="Không thể mở phiếu đổi xe" message="Kiểm tra hợp đồng và quyền xem đội xe, trả/đổi xe của tài khoản."/>;
  return <Recovery key={[api.origin,session.token,session.user.id,session.user.storeId,session.user.allStores,session.user.permissions.join(',')].join('|')} id={id} receiptKey={receiptKey}/>;
}
function Recovery({id,receiptKey}:{id:string;receiptKey?:string}) {
  const {api,session}=useSession(),theme=useTheme(),cache=useQueryClient();
  const scope=useMemo(()=>({origin:api!.origin,userId:session!.user.id,storeId:session!.user.allStores?null:session!.user.storeId,allStores:session!.user.allStores}),[api,session]);
  const operation='return.swap:'+id;
  const [key,setKey]=useState<string|null>(null),[receipt,setReceipt]=useState<MobileSwapReceipt|null>(null);
  const [busy,setBusy]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[confirm,setConfirm]=useState(false);
  const [mediaBusy,setMediaBusy]=useState(false),[mediaPending,setMediaPending]=useState(false);
  const [exit,setExit]=useState<(() => void)|null>(null);
  const allowRemove=usePreventRemove(mediaBusy||mediaPending,({repeat})=>setExit(()=>repeat));
  const alive=useRef(false),running=useRef(false),epoch=useRef(0),loadedKey=useRef<string|null>(receiptKey && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(receiptKey) ? receiptKey : null);
  const load=useCallback(async()=>{
    if(!api||running.current)return;
    running.current=true;const current=++epoch.current;setBusy(true);setError('');
    try{
      const pending=loadedKey.current || await pendingWrites.lookup(scope,operation);
      if(!alive.current||epoch.current!==current)return;
      setKey(pending);setReceipt(null);
      if(pending){
        const result=await api.swapReceipt(pending);
        if(!alive.current||epoch.current!==current)return;
        if(result.receipt&&String(result.receipt.id)!==id)throw Error('Phiếu đổi xe không khớp hợp đồng. Giữ mã để đối chiếu.');
        if(result.receipt){loadedKey.current=pending;await pendingWrites.complete(scope,operation,pending).catch(()=>{});}
        setReceipt(result.receipt);
      }
    }catch(cause){if(alive.current&&epoch.current===current)setError((cause as Error).message);}
    finally{running.current=false;if(alive.current&&epoch.current===current)setBusy(false);}
  },[api,scope,operation,id]);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  useFocusEffect(useCallback(()=>{void load();},[load]));
  async function resolve(){
    if(!api||!key||running.current)return;
    running.current=true;setBusy(true);setConfirm(false);setError('');const current=epoch.current;
    try{
      const result=await api.resolveWrite(key,operation);
      if(!alive.current||epoch.current!==current)return;
      if(result.status==='cancelled'){
        await pendingWrites.complete(scope,operation,key);
        if(!alive.current||epoch.current!==current)return;
        setKey(null);setReceipt(null);setNotice('Đã xác nhận chưa ghi đổi xe và khóa mã cũ. Có thể mở lại hợp đồng để tiếp tục.');
      }else{
        const saved=await api.swapReceipt(key);
        if(!alive.current||epoch.current!==current)return;
        if(!saved.receipt||String(saved.receipt.id)!==id)throw Error('Chưa đọc được phiếu đổi xe gốc. Giữ mã để đối chiếu.');
        loadedKey.current=key;
        await pendingWrites.complete(scope,operation,key).catch(()=>{});
        for(const queryKey of [['record'],['catalogue'],['contract-history'],['contract-photos-tab'],['telegram'],['fleet-inventory']])void cache.invalidateQueries({queryKey});
        if(alive.current)setReceipt(saved.receipt);
      }
    }catch(cause){if(alive.current&&epoch.current===current)setError((cause as Error).message);}
    finally{running.current=false;if(alive.current&&epoch.current===current)setBusy(false);}
  }
  const openContract=()=>{
    if(router.canGoBack())router.back();
    else router.dismissTo({pathname:'/record/[kind]/[id]',params:{kind:'contracts',id}});
  };
  return <SafeAreaView edges={['left','right','bottom']} style={{flex:1,backgroundColor:theme.background}}>
    {receipt && <Stack.Screen options={{title:`Đổi xe · ${receipt.code}`}} />}
    <ScrollView contentContainerStyle={{padding:20,gap:18,maxWidth:760,width:'100%',alignSelf:'center'}}>
      {!!error&&<InlineError message={error}/>}
      {!!notice&&<Text accessibilityLiveRegion="polite" style={{color:theme.text,fontSize:16,lineHeight:25}}>{notice}</Text>}
      {!receipt?<Card style={{gap:14}}>
        <Text accessibilityRole="header" style={{color:theme.text,fontSize:20,fontWeight:'800'}}>{key?'Đổi xe đang chờ đối chiếu':'Đối chiếu đổi xe'}</Text>
        <Text style={{color:theme.muted,fontSize:14,lineHeight:21}}>{key?'Giữ mã đến khi đã kiểm tra phiếu gốc hoặc máy chủ xác nhận chưa ghi.':'Không có yêu cầu đổi xe chờ đối chiếu cho hợp đồng này.'}</Text>
        {key&&<Button label="Đối chiếu đổi xe với máy chủ" loading={busy} onPress={()=>setConfirm(true)}/>}
        <Button label="Tải lại kết quả đổi xe" secondary loading={busy} onPress={()=>{void load();}}/>
        {!key&&<Button label="Mở hợp đồng" secondary disabled={busy} onPress={openContract}/>}
      </Card>:<>
        <Text style={{color:theme.text,fontSize:14,lineHeight:21}}>Đã đổi xe {receipt.from.license || receipt.from.name} → {receipt.to.license || receipt.to.name}. Lưu ảnh rồi bấm Kiểm tra &amp; gửi Telegram để gửi thông tin và ảnh của lượt đổi xe.</Text>
        {!receipt.current && <InlineError message="Hồ sơ có thay đổi sau lần đổi xe này. Kiểm tra dữ liệu hiện tại trước khi thao tác tiếp."/>}
        <View style={{alignItems:'flex-start'}}>
          <Button size="sm" secondary label="Phí thêm" disabled={busy || mediaBusy || mediaPending || !receipt.current}
            onPress={() => router.push({pathname:'/payment/[id]',params:{id,purpose:'extra',fromSwap:'1',swap:String(receipt.swapId)}})} />
        </View>
        <InlineRecordMedia key={receipt.swapId} target={{entity:'contracts',id:Number(id),kind:'swap',referenceId:receipt.swapId}}
          swapTransaction disabled={busy} onBusyChange={setMediaBusy} onPendingChange={setMediaPending} />
        {mediaPending && <Text style={{color:theme.muted}}>Lưu ảnh và video trước khi kiểm tra và gửi Telegram.</Text>}
        <Button label="Kiểm tra & gửi Telegram" disabled={busy || mediaBusy || mediaPending}
          onPress={() => router.push({pathname:'/contract-telegram/[id]',params:{id,event:`vehicle-swap:${id}:${receipt.swapId}`,onlyEvent:'1'}})} />
      </>}
    </ScrollView>
    {receipt && <View style={{padding:12,borderTopWidth:1,borderColor:theme.border,backgroundColor:theme.surface,alignItems:'flex-end'}}>
      <Button size="sm" secondary label="Đóng" disabled={busy || mediaBusy || mediaPending} onPress={openContract} />
    </View>}
    {exit && <ConfirmEdit title="Rời bước đổi xe?" busy={mediaBusy}
      message={mediaBusy ? 'Chờ máy chủ xác nhận kết quả.' : 'Có ảnh/video chưa lưu vào hồ sơ. Đóng sẽ bỏ các tệp chưa lưu.'}
      confirmLabel="Rời bước đổi xe" onCancel={() => setExit(null)} onConfirm={() => { if (!mediaBusy) { setExit(null); allowRemove(); exit(); } }} />}
    {confirm&&<ConfirmEdit title="Đối chiếu đổi xe?" message="Nếu đã ghi, mở đúng phiếu gốc để kiểm tra. Nếu chưa ghi, máy chủ khóa mã cũ để chặn yêu cầu đến muộn."
      confirmLabel="Đối chiếu với máy chủ" onCancel={()=>setConfirm(false)} onConfirm={()=>{void resolve();}}/>}
  </SafeAreaView>;
}
