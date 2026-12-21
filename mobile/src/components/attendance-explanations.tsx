import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BillPhoto } from './bill-photo';
import { NewExplanation } from './new-explanation';
import { offlineScopeKey } from '@/lib/offline-policy';
import { Text, View } from 'react-native';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { EXPLANATION_KIND_LABELS, EXPLANATION_STATUS_LABELS, type ExplanationSummary } from '../../../shared/attendance-explanations';
import { FormField } from './form-fields';
import { Button, Chip, Card, InlineError } from './ui';

export function AttendanceExplanations() {
  const { api, session } = useSession();
  const theme = useTheme();
  const cache = useQueryClient();
  const [filter, setFilter] = useState('');
  const [pages, setPages] = useState(['']);
  const [notice, setNotice] = useState('');
  const cursor = pages[pages.length - 1];
  function navigate(next: string[], status = filter) {
    setFilter(status); setPages(next); setExpanded(''); setRejecting(''); setNote(''); setError('');
  }
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState('');
  const [rejecting, setRejecting] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const query = useQuery({
    queryKey: ['attendance-explanations', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, session?.user.permissions, filter, cursor],
    queryFn: ({ signal }) => api!.attendanceExplanations(signal, filter, cursor),
    enabled: open && !!api && !!session,
    staleTime: 0,
  });
  async function decide(item: ExplanationSummary, decision: 'approve' | 'reject' | 'cancel') {
    if (!api || running.current) return;
    running.current = true; setBusy(true); setError('');
    try {
      await api.decideAttendanceExplanation({ id: item.id, decision, note: decision === 'reject' ? note.trim() : undefined });
      setNotice(decision === 'approve' ? 'Đã duyệt giải trình.' : decision === 'reject' ? 'Đã từ chối giải trình.' : 'Đã hủy giải trình.');
      setRejecting(''); setNote('');
      await cache.invalidateQueries({ queryKey: ['attendance-explanations'] });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không xử lý được giải trình.'); }
    finally { running.current = false; setBusy(false); }
  }
  const options = query.data;
  return <Card style={{ gap: 8, padding: 14 }}>
    <Button label="Giải trình chấm công" secondary onPress={() => setOpen(value => !value)} />
    {open && <>
      {notice && <Text accessibilityLiveRegion="polite" style={{ color: theme.text }}>{notice}</Text>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {Object.entries({ '': 'Tất cả', ...EXPLANATION_STATUS_LABELS }).map(([value, label]) =>
          <Chip key={value} selected={filter === value} disabled={busy} label={label} onPress={() => navigate([''], value)} />)}
      </View>
      {query.isPending && <Text style={{ color: theme.muted }}>Đang tải giải trình…</Text>}
      {query.isError && <><InlineError message={query.error.message} /><Button label="Tải lại" secondary onPress={() => void query.refetch()} /></>}
      {error && <InlineError message={error} />}
      {api && session && creating && <NewExplanation key={offlineScopeKey({ origin: api.origin, user: session.user })}
        scope={offlineScopeKey({ origin: api.origin, user: session.user })} api={api} stores={options?.stores.filter(store => store.id !== options.home_store_id) ?? []}
        reasons={options?.reasons ?? []} onClose={() => setCreating(false)} onSaved={message => {
          setCreating(false); setNotice(message); navigate([''], '');
          void cache.invalidateQueries({ queryKey: ['attendance-explanations'], refetchType: !filter && !cursor ? 'active' : 'none' });
        }} />}
      {query.isError && !options && <Button label="Mở bản nháp" secondary onPress={() => setCreating(true)} />}
      {options && <>
        <Button label="Soạn hoặc tiếp tục giải trình" disabled={!options.home_store_id || busy} onPress={() => setCreating(true)} />
        {!options.explanations.length && <Text style={{ color: theme.muted }}>Chưa có giải trình nào.</Text>}
        {options.explanations.map(item =>
          <Card key={item.id} style={{ gap: 8, padding: 12 }}>
            <Text style={{ color: theme.text, fontWeight: '700' }}>{item.staff_name} · {item.work_date.split('-').reverse().join('/')}</Text>
            <Text style={{ color: theme.text }}>{EXPLANATION_KIND_LABELS[item.kind]} · {item.store_name} · {EXPLANATION_STATUS_LABELS[item.status]}</Text>
            <Text style={{ color: theme.text }}>{item.reason}</Text>
            {item.decision_note && <Text style={{ color: theme.muted }}>{item.decision_note}</Text>}
            {item.photo_count > 0 && <Button size="sm" secondary label={expanded === item.id ? 'Ẩn ảnh' : `Xem ${item.photo_count} ảnh`} onPress={() => setExpanded(expanded === item.id ? '' : item.id)} />}
            {expanded === item.id && api && Array.from({ length: item.photo_count }, (_, index) =>
              <BillPhoto key={index} source={api.attendanceExplanationPhoto(item.id, index + 1)} context="giải trình"
                label={`Ảnh giải trình ${index + 1}/${item.photo_count}`} caption="Chạm để phóng to" />)}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {item.can_decide && <>
                <Button size="sm" label="Duyệt" disabled={busy} onPress={() => void decide(item, 'approve')} />
                <Button size="sm" secondary label="Từ chối" disabled={busy} onPress={() => { setRejecting(item.id); setNote(''); }} />
              </>}
              {item.can_cancel && <Button size="sm" secondary label="Hủy giải trình" disabled={busy} onPress={() => void decide(item, 'cancel')} />}
            </View>
            {rejecting === item.id && <>
              <FormField label="Lý do từ chối" value={note} maxLength={1000} onChangeText={setNote} editable={!busy} />
              <Button label="Xác nhận từ chối" disabled={busy || !note.trim()} onPress={() => void decide(item, 'reject')} />
            </>}
          </Card>
        )}
        {(cursor || options.next_cursor) ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Button size="sm" equalWidth secondary disabled={busy || !cursor} label="Trang trước" onPress={() => navigate(pages.slice(0,-1))} />
          <Text style={{ color: theme.muted }}>Trang {pages.length}</Text>
          <Button size="sm" equalWidth secondary disabled={busy || !options.next_cursor} label="Trang sau" onPress={() => options.next_cursor && navigate([...pages,options.next_cursor])} />
        </View> : null}
      </>}
    </>}
  </Card>;
}
