import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TRANSFER_NOTICE_STATUS_LABELS } from '../../../shared/mobile-notifications';
import { useScreenActive } from '@/hooks/use-screen-active';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { ApiError } from '@/lib/api';
import { useSession } from '@/providers/session';
import { dateTime, useTheme } from '@/theme';
import { Button, Card, KeyValueRow, SkeletonList, StateView, StatusBadge } from './ui';

const badge = { pending: 'in_transit', received: 'confirmed', rejected: 'cancelled', cancelled: 'cancelled', closed: 'completed' };

export function VehicleTransferNotice({ id, eventId, notificationId }: { id: string; eventId?: string; notificationId?: string }) {
  const { api, session } = useSession();
  const theme = useTheme();
  const active = useScreenActive();
  const validId = (value?: string) => /^[1-9]\d{0,14}$/.test(value ?? '');
  const params: Record<string, string> | null = eventId && validId(eventId) ? { eventId }
    : notificationId && validId(notificationId) ? { notificationId } : null;
  const query = useQuery({
    queryKey: ['notifications', 'transfer', session?.user.id, session?.user.storeId, session?.user.allStores, id, params],
    queryFn: ({ signal }) => api!.transferNotice(id, new URLSearchParams(params!), signal),
    enabled: !!api && active && validId(id) && !!params,
    staleTime: 0,
  });
  const pullRefresh = usePullToRefresh(() => query.refetch());
  const openList = () => router.push({ pathname: '/notification-list/[kind]', params: { kind: 'transfer' } });
  if (!api || !validId(id) || !params) return <View style={{ padding: 16, gap: 12 }}>
    <StateView title="Thiếu thông tin lượt điều chuyển" message="Mở danh sách để kiểm tra xe đang chờ nhận."/>
    <Button secondary label="Xem xe chờ nhận" onPress={openList}/>
  </View>;

  const unavailable = query.error instanceof ApiError && [403, 404].includes(query.error.status);
  const data = query.data;
  return <SafeAreaView edges={['left','right','bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <ScrollView contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 760, width: '100%', alignSelf: 'center' }}
      refreshControl={<RefreshControl {...pullRefresh} tintColor={theme.primary}/>}>
      {query.isPending ? <SkeletonList count={1} lines={4}/> : query.isError ? <>
        <StateView title="Chưa mở được lượt điều chuyển" message={query.error.message}
          retry={unavailable ? undefined : () => { void query.refetch(); }}/>
        <Button secondary label="Xem xe chờ nhận" onPress={openList}/>
      </> : data && <Card style={{ gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Text accessibilityRole="header" style={{ flexGrow: 1, color: theme.text, fontSize: 20, fontWeight: '800' }}>{data.label}</Text>
          <StatusBadge status={badge[data.status]} label={TRANSFER_NOTICE_STATUS_LABELS[data.status]}/>
        </View>
        <KeyValueRow label="Mã điều chuyển" value={`DC-${data.eventId}`}/>
        <KeyValueRow label="Cơ sở chuyển đi" value={data.fromStore || '—'}/>
        <KeyValueRow label="Cơ sở nhận" value={data.toStore || '—'}/>
        <KeyValueRow label="Giờ chuyển" value={dateTime(data.dispatchedAt)}/>
        {data.resolvedAt && <KeyValueRow label="Giờ xử lý" value={dateTime(data.resolvedAt)}/>}
        {data.canReceive && <Button label="Xử lý nhận xe" disabled={query.isFetching} onPress={() => router.push({
          pathname: '/vehicle-transfer-editor/[id]', params: { id, eventId: String(data.eventId) },
        })}/>}
      </Card>}
    </ScrollView>
  </SafeAreaView>;
}
