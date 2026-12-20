import { type ComponentRef, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight } from 'lucide-react-native';
import { NOTIFICATION_KINDS, NOTIFICATION_LABELS, type MobileNotificationKind, type MobileNotificationRow } from '../../../../shared/mobile-notifications';
import { useSession } from '@/providers/session';
import { useScreenActive } from '@/hooks/use-screen-active';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { openNotificationTarget } from '@/lib/notification-routing';
import { useTheme } from '@/theme';
import { ChoiceField } from '@/components/form-fields';
import { Button, Card, InlineError, PaginationBar, SkeletonList, StateView, StatusBadge } from '@/components/ui';

export default function NotificationList() {
  const {kind: raw} = useLocalSearchParams<{kind:string}>(), kind = raw as MobileNotificationKind;
  const {api,session} = useSession(), theme = useTheme(), [page,setPage] = useState(1);
  const [store,setStore] = useState('');
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const active = useScreenActive();
  const valid = NOTIFICATION_KINDS.includes(kind);
  const query = useQuery({queryKey:['notifications',session?.user.id,kind,page,store],
    queryFn:({signal})=>api!.notificationList(kind,page,signal,store),enabled:!!api&&valid&&active,staleTime:0});
  const pullRefresh = usePullToRefresh(() => query.refetch());
  if (!valid) return <StateView title="Không tìm thấy nhóm thông báo"/>;
  const isGps = kind === 'gps_alert';
  const openRow = (row: MobileNotificationRow) => {
    if (isGps) {
      if (row.target === 'attendance') router.push('/attendance-history');
      else router.push({ pathname: '/shift/[id]', params: { id: String(row.target_id ?? Math.floor(row.id / 2)) } });
      return;
    }
    if (kind === 'transfer') {
      if (row.target_id) openNotificationTarget('transfer', { id: String(row.id), eventId: String(row.target_id) });
      else router.push({pathname:'/vehicle-transfer-editor/[id]',params:{id:row.id}});
    }
    else openNotificationTarget('contract', { id: String(row.id) }, kind);
  };
  return <SafeAreaView edges={['left','right','bottom']} style={{flex:1,backgroundColor:theme.background}}><Stack.Screen options={{ title: NOTIFICATION_LABELS[kind] }} /><ScrollView ref={scrollRef} contentContainerStyle={{padding:16,paddingBottom:32,gap:12,maxWidth:760,width:'100%',alignSelf:'center'}} refreshControl={<RefreshControl {...pullRefresh} tintColor={theme.primary}/> }>
    {isGps && <Text style={{color:theme.muted,fontSize:13}}>Sai lệch vị trí vượt phạm vi 200 m sau khi tính sai số GPS, trong 7 ngày gần nhất.</Text>}
    {query.isPending ? <SkeletonList count={4} lines={2}/> : query.error ? <><InlineError message={query.error.message}/><Button secondary label="Thử lại" onPress={()=>{void query.refetch();}}/></> : <>
      {(!!store || (query.data.stores?.length ?? 0) > 1) && <ChoiceField label="Cơ sở" mode="modal" searchable value={store}
        choices={[
          { value: '', label: 'Tất cả cơ sở' },
          ...(query.data.stores ?? []).map(s => ({ value: String(s.id ?? 'unassigned'), label: `${s.name} (${s.count})` })),
        ]}
        onChange={value => { setStore(value); setPage(1); }} />}
      <Text style={{color:theme.muted,fontSize:13}}>{query.data.total} {isGps ? 'cảnh báo' : 'công việc'} · Trang {query.data.page}/{query.data.pages}</Text>
      {query.data.rows.map(row=><Pressable key={row.id} accessibilityRole="button" accessibilityLabel={`Mở ${row.label}`} onPress={()=>openRow(row)}>
        <Card style={{flexDirection:'row',alignItems:'center',gap:12,...(isGps ? {borderColor:theme.danger,borderWidth:1} : {})}}>
          {isGps && <AlertTriangle size={18} color={theme.danger} />}
          <View style={{flex:1,gap:4}}>
            <Text style={{color:theme.text,fontSize:15,fontWeight:'700',lineHeight:21}}>{row.label}</Text>
            {!!row.storeName && !store && <Text style={{color:theme.muted,fontSize:13}}>{row.storeName}</Text>}
            <View style={{flexDirection:'row',alignItems:'center',gap:8}}>
              {isGps && <StatusBadge status="overdue" label={row.target === 'attendance' ? 'Chấm công' : 'Báo cáo ca'} />}
              {kind === 'transfer' && <StatusBadge status="in_transit" label="Chờ nhận xe" />}
              <Text style={{color:theme.primary,fontSize:13,fontWeight:'600'}}>
                {isGps ? (row.target === 'attendance' ? 'Mở lịch sử chấm công' : 'Mở báo cáo ca') : kind === 'transfer' ? 'Xem phiếu' : 'Mở hồ sơ'}
              </Text>
            </View>
          </View>
          <ChevronRight size={18} color={theme.muted} />
        </Card>
      </Pressable>)}
      {!query.data.rows.length && <StateView title={isGps ? 'Không có sai lệch GPS cần xử lý' : 'Không còn công việc cần xử lý'}/>}
      {query.data.pages > 1 && <PaginationBar page={query.data.page} pages={query.data.pages} total={query.data.total} unit={isGps ? 'cảnh báo' : 'mục'} disabled={query.isFetching} onChange={nextPage => { setPage(nextPage); scrollRef.current?.scrollTo({ y: 0, animated: true }); }} />}
    </>}
  </ScrollView></SafeAreaView>;
}
