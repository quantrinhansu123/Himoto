import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { CloudCheck, CloudOff, RefreshCw } from 'lucide-react-native';
import type { MobileWriteResolution } from '../../../shared/mobile-write-recovery';
import { Button, Card, InfoBanner, InlineError, KeyValueRow, StatusBadge } from '@/components/ui';
import { ConfirmEdit } from '@/components/editor-sheet';
import { useOffline } from '@/hooks/use-offline';
import { useSession } from '@/providers/session';
import { openOfflineStore } from '@/lib/offline-native';
import { offlineOperationLabel } from '@/lib/offline-policy';
import { syncOffline } from '@/lib/offline-sync';
import type { OfflineWrite } from '@/lib/offline-store';
import { pendingWrites } from '@/lib/pending-writes';
import { findDraftWorkRequest } from '@/lib/draft-work-links';
import { draftWorkDestination } from '@/lib/draft-work-access';
import { settleContractWorkIntent } from '@/lib/contract-work-intent';
import { dateTime, useTheme } from '@/theme';

type CommittedItem = {
  key: string;
  operation: string;
  receiptId: number;
};

export default function OfflineSyncScreen() {
  const theme = useTheme(), state = useOffline(), { api, session, restore } = useSession();
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [resolvingKey, setResolvingKey] = useState('');
  const [confirmTarget, setConfirmTarget] = useState<'all' | OfflineWrite | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [committedItems, setCommittedItems] = useState<CommittedItem[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const writeScope = useMemo(
    () =>
      api && session
        ? {
            origin: api.origin,
            userId: session.user.id,
            storeId: session.user.allStores ? null : session.user.storeId,
            allStores: session.user.allStores,
          }
        : null,
    [api, session],
  );

  const conflictRows = state.rows.filter(row => row.state === 'conflict');
  const queuedCount = state.rows.filter(row => row.state === 'queued' || row.state === 'sending').length;

  async function sync() {
    if (!api || busy || !!resolvingKey) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await restore(true);
      const store = await openOfflineStore();
      await store.retryNow(state.scope);
      if (queuedCount > 0) {
        const ok = await syncOffline(api.origin);
        if (!alive.current) return;
        if (!ok) {
          setError('Chưa đồng bộ xong các thao tác đang chờ. Kiểm tra mạng hoặc đối chiếu các mục bị từ chối bên dưới.');
        } else {
          setNotice('Đã đồng bộ xong các thao tác đang chờ.');
        }
      } else if (conflictRows.length > 0) {
        setNotice(`Đã kiểm tra kết nối. Còn ${conflictRows.length} mục cần đối chiếu với máy chủ — bấm «Đối chiếu toàn bộ» bên dưới để xử lý an toàn.`);
      } else {
        setNotice('Đã kiểm tra kết nối máy chủ. Không có thao tác chờ đồng bộ.');
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function clearPendingLedger(operation: string, key: string) {
    if (!writeScope) return;
    const linked = await findDraftWorkRequest(writeScope, operation, key).catch(() => null);
    if (linked) {
      await settleContractWorkIntent(linked.store, linked.head.work.id, writeScope, { type: 'cancelled', key }, pendingWrites).catch(() => {});
    } else {
      await pendingWrites.complete(writeScope, operation, key).catch(() => {});
    }
  }

  async function resolveSingleRow(row: OfflineWrite): Promise<MobileWriteResolution> {
    if (!api || !session) throw new Error('Phiên làm việc không sẵn sàng.');
    const result = await api.resolveWrite(row.key, row.operation);
    const store = await openOfflineStore();
    await store.resolvedForActor(api.origin, session.user.id, row.key).catch(() => {});
    if (result.status === 'cancelled') {
      await clearPendingLedger(row.operation, row.key);
    } else if (result.status === 'committed') {
      if (!row.operation.startsWith('payment.record:')) {
        await pendingWrites.complete(writeScope!, row.operation, row.key).catch(() => {});
      }
      if (alive.current) {
        setCommittedItems(prev => (
          prev.some(item => item.key === row.key)
            ? prev
            : [...prev, { key: row.key, operation: row.operation, receiptId: result.receipt.id }]
        ));
      }
      for (const queryKey of [['record'], ['catalogue'], ['overview'], ['draft-edit'], ['contract-preparation']]) {
        void cache.invalidateQueries({ queryKey });
      }
    }
    return result;
  }

  async function executeResolve(target: 'all' | OfflineWrite) {
    if (!api || !session || busy || !!resolvingKey) return;
    const list = target === 'all' ? conflictRows : [target];
    if (!list.length) return;
    setConfirmTarget(null);
    setResolvingKey(target === 'all' ? '__all__' : target.key);
    setError('');
    setNotice('');
    let cleared = 0;
    let committed = 0;
    try {
      for (const row of list) {
        if (!alive.current) return;
        const result = await resolveSingleRow(row);
        if (result.status === 'cancelled') cleared++;
        else if (result.status === 'committed') committed++;
      }
      if (!alive.current) return;
      if (committed > 0 && cleared > 0) {
        setNotice(`Đã đối chiếu xong: ${committed} thao tác đã được máy chủ ghi nhận (mở bên dưới để kiểm tra) và ${cleared} thao tác chưa từng ghi đã được dọn khỏi hàng đợi.`);
      } else if (committed > 0) {
        setNotice(`Đã đối chiếu: ${committed} thao tác đã được máy chủ ghi thành công. Mở hồ sơ bên dưới để kiểm tra.`);
      } else if (cleared > 0) {
        setNotice(`Đã đối chiếu với máy chủ: xác nhận ${cleared} mục chưa từng ghi dữ liệu và đã dọn sạch hàng đợi. Bạn có thể tiếp tục lưu hồ sơ mới.`);
      }
    } catch (cause) {
      if (alive.current) {
        const prefix = cleared + committed > 0 ? `Đã xử lý ${cleared + committed}/${list.length} mục. ` : '';
        setError(`${prefix}${(cause as Error).message}`);
      }
    } finally {
      if (alive.current) setResolvingKey('');
    }
  }

  async function openCommitted(item: CommittedItem) {
    if (writeScope) {
      const linked = await findDraftWorkRequest(writeScope, item.operation, item.key).catch(() => null);
      if (linked) {
        router.push({
          pathname: draftWorkDestination(session?.user.permissions ?? [], linked.head.work, writeScope) === 'media' ? '/draft-work-media/[id]' : '/draft-work/[id]',
          params: { id: linked.head.work.id },
        });
        return;
      }
    }
    const id = String(item.receiptId);
    if (item.operation.startsWith('customer.')) router.push({ pathname: '/record/[kind]/[id]', params: { kind: 'customers', id } });
    else if (item.operation.startsWith('payment.record:')) router.push({ pathname: '/payment/[id]', params: { id } });
    else if (item.operation.startsWith('payment.renewal:')) router.push({ pathname: '/renewal-payment/[id]', params: { id } });
    else if (item.operation.startsWith('renewal.record:')) router.push({ pathname: '/renewal/[id]', params: { id } });
    else if (item.operation.startsWith('return.record:')) router.push({ pathname: '/return/[id]', params: { id } });
    else if (item.operation.startsWith('return.swap:')) router.push({ pathname: '/swap/[id]', params: { id } });
    else router.push({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id } });
  }

  const Icon = state.connected ? CloudCheck : CloudOff;
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}><ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
    <Card style={{ gap: 10, padding: 14 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
          <Icon size={22} color={state.connected ? theme.success : theme.warning} accessible={false}/>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '800', flex: 1 }}>{state.connected ? 'Kết nối và đồng bộ' : 'Đang làm việc offline'}</Text>
        </View>
        <StatusBadge status={state.connected ? 'active' : 'warning'} label={state.connected ? 'Trực tuyến' : 'Offline'} />
      </View>
      <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>Có thể tra cứu hồ sơ đã tải và tiếp tục bản đang soạn. Dữ liệu tra cứu giữ tối đa 24 giờ.</Text>
      <KeyValueRow label="Hàng đợi đồng bộ" value={`${state.pending} chờ xác nhận · ${state.conflicts} cần đối chiếu`} emphasize />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button size="sm" equalWidth label={state.connected ? 'Đồng bộ ngay' : 'Kiểm tra kết nối lại'} loading={busy || state.syncing} disabled={!!resolvingKey} onPress={() => { void sync(); }}/>
        <Button size="sm" equalWidth secondary label="Mở Tài khoản" disabled={busy || !!resolvingKey} onPress={() => router.dismissTo('/(tabs)/account')}/>
      </View>
      {conflictRows.length > 0 && (
        <Button
          size="sm"
          label={`Đối chiếu toàn bộ ${conflictRows.length} mục cần xử lý`}
          loading={resolvingKey === '__all__'}
          disabled={busy || (!!resolvingKey && resolvingKey !== '__all__')}
          onPress={() => setConfirmTarget('all')}
        />
      )}
    </Card>
    {!!notice && <InfoBanner tone="success" title="Kết quả đồng bộ & đối chiếu" message={notice} />}
    {!!(error || state.error) && <InlineError message={error || state.error}/>}
    {committedItems.map(item => (
      <Card key={item.key} style={{ gap: 8, padding: 14, borderColor: theme.success }}>
        <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: '800' }}>{offlineOperationLabel(item.operation)} · Đã ghi trên máy chủ</Text>
        <KeyValueRow label="Mã đối chiếu" value={item.key} selectable />
        <Button size="sm" label="Mở hồ sơ đã lưu" onPress={() => { void openCommitted(item); }} />
      </Card>
    ))}
    {state.rows.length === 0 && committedItems.length === 0 && <Card><Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>Không có thao tác trong hàng đợi của phiên làm việc này.</Text></Card>}
    {state.rows.map(row => <Card key={row.key} style={{ gap: 6, padding: 14 }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flex: 1 }}>
          <RefreshCw size={17} color={row.state === 'conflict' ? theme.warning : row.state === 'committed' ? theme.success : theme.muted} accessible={false}/>
          <Text style={{ flex: 1, color: theme.text, fontSize: 15.5, fontWeight: '800' }}>{offlineOperationLabel(row.operation)}</Text>
        </View>
        <StatusBadge status={row.state === 'committed' ? 'completed' : row.state === 'conflict' ? 'warning' : 'pending'} label={row.state === 'committed' ? 'Đã xác nhận' : row.state === 'conflict' ? 'Cần đối chiếu' : 'Chờ đồng bộ'} />
      </View>
      <KeyValueRow label="Lưu lúc" value={dateTime(new Date(row.created_at).toISOString())} />
      <KeyValueRow label="Mã đối chiếu" value={row.key} selectable />
      {!!row.error && <InlineError message={row.error} />}
      {row.scope !== state.scope && <Text style={{ color: theme.warning, fontSize: 13, lineHeight: 19 }}>Thao tác được tạo với cơ sở hoặc quyền truy cập khác. Đối chiếu trực tiếp với máy chủ để kiểm tra kết quả gốc.</Text>}
      {row.state === 'conflict' && (
        <Button
          size="sm"
          secondary
          label="Đối chiếu với máy chủ"
          loading={resolvingKey === row.key}
          disabled={busy || (!!resolvingKey && resolvingKey !== row.key)}
          onPress={() => setConfirmTarget(row)}
        />
      )}
      {row.state === 'committed' && <Button size="sm" secondary label="Ẩn thông báo đã đồng bộ" onPress={() => { void openOfflineStore().then(store => store.remove(row.scope, row.key)).catch(cause => setError((cause as Error).message)); }}/>}
    </Card>)}
    <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 19 }}>App tự đồng bộ khi có mạng và khi mở lại. Ảnh đang soạn được giữ trên máy; mở bản gốc để hoàn tất hồ sơ ảnh.</Text>
    {confirmTarget && (
      <ConfirmEdit
        title={confirmTarget === 'all' ? `Đối chiếu toàn bộ ${conflictRows.length} mục?` : 'Đối chiếu thao tác với máy chủ?'}
        message={confirmTarget === 'all'
          ? 'Hệ thống sẽ kiểm tra từng mã trên máy chủ: mục nào chưa từng ghi sẽ được khóa mã cũ và dọn khỏi hàng đợi; mục nào đã ghi thành công sẽ giữ nguyên kết quả để bạn mở kiểm tra. Không bao giờ xóa hồ sơ hay tiền đã ghi.'
          : `${offlineOperationLabel(confirmTarget.operation)}: nếu máy chủ đã ghi sẽ trả lại đúng hồ sơ đã lưu; nếu chưa từng ghi sẽ khóa mã cũ và gỡ khỏi hàng đợi. Không ảnh hưởng hồ sơ hoặc khoản tiền đã ghi.`}
        confirmLabel="Đối chiếu với máy chủ"
        onCancel={() => setConfirmTarget(null)}
        onConfirm={() => { void executeResolve(confirmTarget); }}
      />
    )}
  </ScrollView></SafeAreaView>;
}
