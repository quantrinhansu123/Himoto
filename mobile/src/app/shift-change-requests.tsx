import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FlatList, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SHIFT_CHANGE_STATUS_LABELS, type ShiftChangeRequest } from '../../../shared/mobile-shift-registration';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { Button, Card, InlineError, StateView, StatusBadge } from '@/components/ui';
import { FormField } from '@/components/form-fields';

const labelDate = (date: string) => date.split('-').reverse().join('/');
const code = (value: string | null) => value || 'Chưa đăng ký';
function Requests() {
  const { api, session } = useSession(), cache = useQueryClient(), theme = useTheme(), running = useRef(false);
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [rejecting, setRejecting] = useState<string | null>(null), [note, setNote] = useState('');
  const query = useQuery({ queryKey: ['shift-change-requests', session!.user.id], queryFn: ({ signal }) => api!.shiftChangeRequests(signal), retry: false });
  async function act(request: ShiftChangeRequest, decision: 'approve' | 'reject' | 'cancel') {
    if (running.current) return;
    running.current = true; setBusy(request.id); setError('');
    try {
      await api!.decideShiftChangeRequest({ id: request.id, decision, note: decision === 'reject' ? note.trim() : null });
      setRejecting(null); setNote('');
      if (decision === 'approve') void cache.invalidateQueries({ queryKey: ['shift-registrations'] });
    } catch (cause) { setError((cause as Error).message); }
    finally { running.current = false; setBusy(''); await query.refetch(); }
  }
  if (query.isPending) return <StateView title="Đang tải yêu cầu đổi ca…" loading />;
  if (query.isError) return <StateView title="Chưa tải được yêu cầu đổi ca" message={query.error.message} retry={() => void query.refetch()} />;
  return <FlatList data={query.data.requests} keyExtractor={item => item.id} contentContainerStyle={{ padding: 20, gap: 12, maxWidth: 760, width: '100%', alignSelf: 'center' }}
    ListHeaderComponent={<View style={{ gap: 8 }}><Text accessibilityRole="header" style={{ color: theme.text, fontSize: 24, fontWeight: '800' }}>Yêu cầu đổi ca</Text>
      <Text style={{ color: theme.muted, lineHeight: 22 }}>{query.data.can_approve ? 'Trưởng phòng giao dịch duyệt yêu cầu của nhân viên cơ sở mình; HCNS duyệt mọi cơ sở. Không thể tự duyệt yêu cầu của chính mình.' : 'Yêu cầu bạn đã gửi khi tuần đăng ký ca đã khóa.'}</Text>{!!error && <InlineError message={error} />}</View>}
    ListEmptyComponent={<StateView title="Chưa có yêu cầu đổi ca" />}
    renderItem={({ item }) => <Card style={{ gap: 8, padding: 13 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}><Text style={{ color: theme.text, fontWeight: '800', flex: 1 }}>{item.staff_name} · {item.store_name}</Text><StatusBadge status={item.status === 'approved' ? 'active' : item.status === 'pending' ? 'pending' : 'warning'} label={SHIFT_CHANGE_STATUS_LABELS[item.status]} /></View>
      <Text style={{ color: theme.text }}>{labelDate(item.work_date)}: {code(item.from_code)} → {code(item.to_code)}</Text>
      <Text style={{ color: theme.muted, lineHeight: 20 }}>Lý do: {item.reason}{'\n'}Gửi bởi {item.requested_by_name || '—'}{item.decided_by_name ? ` · ${SHIFT_CHANGE_STATUS_LABELS[item.status]} bởi ${item.decided_by_name}` : ''}{item.decision_note ? ` · ${item.decision_note}` : ''}</Text>
      {item.can_decide && (rejecting === item.id
        ? <View style={{ gap: 8 }}><FormField label="Lý do từ chối" value={note} onChangeText={setNote} maxLength={1000} editable={!busy} multiline /><Button label="Xác nhận từ chối" danger loading={busy === item.id} disabled={!!busy || !note.trim()} onPress={() => void act(item, 'reject')} /><Button secondary label="Bỏ qua" disabled={!!busy} onPress={() => setRejecting(null)} /></View>
        : <View style={{ gap: 8 }}><Button label="Duyệt" loading={busy === item.id} disabled={!!busy} onPress={() => void act(item, 'approve')} /><Button secondary label="Từ chối" disabled={!!busy} onPress={() => { setRejecting(item.id); setNote(''); }} /></View>)}
      {item.can_cancel && <Button secondary label="Hủy yêu cầu" disabled={!!busy} onPress={() => void act(item, 'cancel')} />}
    </Card>} />;
}
export default function Route() { const { api, session } = useSession(); return <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1 }}>{!api || !session ? <StateView title="Cần đăng nhập" /> : <Requests key={`${api.origin}:${session.token}`} />}</SafeAreaView>; }
