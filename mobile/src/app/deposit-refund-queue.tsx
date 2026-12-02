import { useRef, useState } from 'react';
import { Keyboard, RefreshControl, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, usePreventRemove } from 'expo-router';
import type { DepositRefundDecision, DepositRefundRequest } from '../../../shared/deposit-refunds';
import { DepositRefundRequestCard } from '@/components/deposit-refund-request-card';
import { ConfirmEdit } from '@/components/editor-sheet';
import { FormField } from '@/components/form-fields';
import { KeyboardFormScrollView } from '@/components/keyboard-form-scroll-view';
import { Button, Card, InlineError, KeyValueRow, PaginationBar, SkeletonList, StateView, StatusBadge } from '@/components/ui';
import { useSession } from '@/providers/session';
import { money, useTheme } from '@/theme';

function Queue() {
  const { api, session } = useSession();
  const cache = useQueryClient(), theme = useTheme();
  const [page, setPage] = useState(1), [selected, setSelected] = useState<DepositRefundRequest>();
  const [note, setNote] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<DepositRefundDecision>(), [saved, setSaved] = useState<DepositRefundRequest>();
  const running = useRef(false);
  const query = useQuery({
    queryKey: ['deposit-refund-queue', api!.origin, session!.user.id, session!.user.storeId, session!.user.allStores, page],
    queryFn: ({ signal }) => api!.depositRefundQueue(page, signal), retry: false, enabled: !selected,
  });
  usePreventRemove(busy, () => {});
  const text = { color: theme.text, lineHeight: 24 };
  const muted = { color: theme.muted, lineHeight: 22 };

  function review(action: DepositRefundDecision) {
    Keyboard.dismiss();
    if (action === 'reject' && !note.trim()) {
      setError('Nhập lý do bỏ yêu cầu để nhân viên đối chiếu.');
      return;
    }
    setError('');
    setDecision(action);
  }

  function finish(row: DepositRefundRequest) {
    setSaved(row);
    setSelected(undefined);
    setPage(1);
    for (const key of ['deposit-refund', 'deposit-refund-queue', 'return-correction-profile', 'record', 'catalogue', 'finance', 'cashbook', 'cashbook-accounts', 'contract-history', 'telegram']) {
      void cache.invalidateQueries({ queryKey: [key] });
    }
  }

  async function submit() {
    if (!selected || !decision || running.current) return;
    running.current = true;
    setBusy(true);
    setDecision(undefined);
    setError('');
    try {
      finish(await api!.decideDepositRefund(selected.id, decision, note.trim()));
    } catch (cause) {
      const current = await api!.depositRefundRequest(selected.id).catch(() => null);
      if (current && current.status !== 'pending') finish(current);
      else setError((cause as Error).message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  const refresh = () => {
    if (!selected) void query.refetch();
  };
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
    <KeyboardFormScrollView contentContainerStyle={{ padding: 20, gap: 16, paddingBottom: 40, width: '100%', maxWidth: 760, alignSelf: 'center' }}
      refreshControl={selected ? undefined : <RefreshControl refreshing={query.isRefetching} onRefresh={refresh} tintColor={theme.primary} />}>
      {selected ? <>
        <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 22, fontWeight: '800' }}>Yêu cầu hoàn cọc cũ · {selected.code}</Text>
        <DepositRefundRequestCard key={selected.id} row={selected} showPhoto />
        {!!selected.replaces_id && <Text style={muted}>Khi ghi phiếu, hệ thống hủy hiệu lực phiếu #{selected.replaces_id} và ghi phiếu thay thế.</Text>}
        <FormField label="Ghi chú hoặc lý do bỏ yêu cầu" value={note} multiline maxLength={500}
          editable={!busy} onChangeText={value => { setNote(value); setError(''); }} />
        {!!error && <InlineError message={error} />}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button equalWidth secondary danger label="Bỏ yêu cầu" disabled={busy} onPress={() => review('reject')} />
          <Button equalWidth label="Ghi phiếu chi" loading={busy} onPress={() => review('approve')} />
        </View>
        <Button secondary label="Về danh sách yêu cầu cũ" disabled={busy} onPress={() => { setSelected(undefined); setError(''); }} />
      </> : <>
        {!!saved && <Card style={{ gap: 10 }}>
          <Text style={text} accessibilityLiveRegion="polite">{saved.transaction_id
            ? `Đã ghi phiếu chi #${saved.transaction_id} cho HĐ ${saved.code}.`
            : `Đã bỏ yêu cầu hoàn cọc HĐ ${saved.code}.`}</Text>
          {!!saved.transaction_id && session!.user.permissions.includes('contracts.return') &&
            <Button secondary label="Xem trước Telegram trả xe" onPress={() => router.push({
              pathname: '/contract-telegram/[id]', params: { id: String(saved.order_id), eventKind: 'return', returnItemId: String(saved.item_id) },
            })} />}
        </Card>}
        {query.isPending && <SkeletonList count={4} lines={3} />}
        {query.isError && <StateView title="Chưa tải được danh sách" message={query.error.message} retry={refresh} />}
        {!query.isFetching && query.data?.rows.length === 0 && <StateView title="Không còn yêu cầu cũ chưa xử lý" />}
        {query.data?.rows.map(row => <Card key={row.id} style={{ gap: 8, padding: 13 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 15 }}>HĐ {row.code}</Text>
            <StatusBadge status="pending" label="Chưa ghi phiếu" />
          </View>
          <View style={{ gap: 2 }}>
            <KeyValueRow label="Số tiền hoàn cọc" strong value={money(row.amount)} />
            <KeyValueRow label="Cơ sở / Người đề xuất" value={`${row.store} · ${row.actor}`} />
            {!!row.review_reason && <KeyValueRow label="Lý do" value={row.review_reason} />}
          </View>
          <Button size="sm" secondary label="Xem yêu cầu" disabled={query.isFetching} onPress={() => {
            setNote(''); setError(''); setSaved(undefined); setSelected(row);
          }} />
        </Card>)}
        {query.data && (page > 1 || query.data.has_more) && (
          <PaginationBar page={page} hasNext={query.data.has_more} disabled={query.isFetching} onChange={setPage} />
        )}
      </>}
    </KeyboardFormScrollView>
    {selected && decision && <ConfirmEdit title={decision === 'approve' ? 'Ghi phiếu chi?' : 'Bỏ yêu cầu hoàn cọc cũ?'}
      message={`HĐ ${selected.code} · ${money(selected.amount)}\n${selected.account_label}${note.trim() ? `\n${note.trim()}` : ''}`}
      confirmLabel={decision === 'approve' ? 'Xác nhận ghi phiếu' : 'Xác nhận bỏ yêu cầu'} onCancel={() => setDecision(undefined)}
      onConfirm={() => { void submit(); }} />}
  </SafeAreaView>;
}

export default function Route() {
  const { api, session } = useSession();
  if (!api || !session || !session.user.permissions.includes('finance.write')) {
    return <StateView title="Không có quyền xem yêu cầu hoàn cọc cũ" />;
  }
  return <Queue key={`${api.origin}:${session.user.id}:${session.user.storeId}:${session.user.allStores}`} />;
}
