import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { Text, View } from 'react-native';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { selectRecordMediaPhoto, type RecordMediaPhoto } from '@/lib/record-media-photo';
import { supportFormData } from '@/lib/support-form-data';
import { dutyToday } from '../../../shared/mobile-duty-roster';
import { EXPLANATION_KIND_LABELS, EXPLANATION_MAX_PHOTOS, EXPLANATION_MAX_UPLOAD_BYTES, EXPLANATION_STATUS_LABELS, explanationNeedsPhoto, type ExplanationKind, type ExplanationSummary } from '../../../shared/attendance-explanations';
import { DateField } from './date-field';
import { EditorSheet } from './editor-sheet';
import { ChoiceField, FormField } from './form-fields';
import { Button, Card, InlineError } from './ui';

export function AttendanceExplanations() {
  const { api, session } = useSession();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState('');
  const [rejecting, setRejecting] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const query = useQuery({
    queryKey: ['attendance-explanations', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, session?.user.permissions],
    queryFn: ({ signal }) => api!.attendanceExplanations(signal),
    enabled: open && !!api && !!session,
  });
  async function decide(item: ExplanationSummary, decision: 'approve' | 'reject' | 'cancel') {
    if (!api || running.current) return;
    running.current = true; setBusy(true); setError('');
    try {
      await api.decideAttendanceExplanation({ id: item.id, decision, note: decision === 'reject' ? note.trim() : undefined });
      setRejecting(''); setNote('');
      await query.refetch();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không xử lý được giải trình.'); }
    finally { running.current = false; setBusy(false); }
  }
  const options = query.data;
  return <Card style={{ gap: 8, padding: 14 }}>
    <Button label="Giải trình chấm công" secondary onPress={() => setOpen(value => !value)} />
    {open && <>
      {query.isPending && <Text style={{ color: theme.muted }}>Đang tải giải trình…</Text>}
      {query.isError && <><InlineError message={query.error.message} /><Button label="Tải lại" secondary onPress={() => void query.refetch()} /></>}
      {error && <InlineError message={error} />}
      {options && <>
        <Button label="Gửi giải trình mới" disabled={!options.home_store_id || busy} onPress={() => setCreating(true)} />
        {!options.explanations.length && <Text style={{ color: theme.muted }}>Chưa có giải trình nào.</Text>}
        {options.explanations.filter(row => row.status === 'pending').concat(options.explanations.filter(row => row.status !== 'pending').slice(0, 20)).map(item =>
          <Card key={item.id} style={{ gap: 8, padding: 12 }}>
            <Text style={{ color: theme.text, fontWeight: '700' }}>{item.staff_name} · {item.work_date.split('-').reverse().join('/')}</Text>
            <Text style={{ color: theme.text }}>{EXPLANATION_KIND_LABELS[item.kind]} · {item.store_name} · {EXPLANATION_STATUS_LABELS[item.status]}</Text>
            <Text style={{ color: theme.text }}>{item.reason}</Text>
            {item.decision_note && <Text style={{ color: theme.muted }}>{item.decision_note}</Text>}
            {item.photo_count > 0 && <Button size="sm" secondary label={expanded === item.id ? 'Ẩn ảnh' : `Xem ${item.photo_count} ảnh`} onPress={() => setExpanded(expanded === item.id ? '' : item.id)} />}
            {expanded === item.id && Array.from({ length: item.photo_count }, (_, index) =>
              <Image key={index} source={api?.attendanceExplanationPhoto(item.id, index + 1)} cachePolicy="none" contentFit="contain"
                accessibilityLabel={`Ảnh giải trình ${index + 1}`} style={{ width: '100%', aspectRatio: 4 / 3 }} />)}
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
        {creating && api && <NewExplanation stores={options.stores.filter(store => store.id !== options.home_store_id)} reasons={options.reasons}
          save={api.createAttendanceExplanation} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); void query.refetch(); }} />}
      </>}
    </>}
  </Card>;
}

function NewExplanation({ stores, reasons, save, onClose, onSaved }: {
  stores: { id: number; name: string }[];
  reasons: string[];
  save: (body: FormData) => Promise<unknown>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const theme = useTheme();
  const [kind, setKind] = useState<ExplanationKind>('missing_log');
  const [date, setDate] = useState(dutyToday);
  const [store, setStore] = useState('');
  const [reason, setReason] = useState('');
  const [photos, setPhotos] = useState<RecordMediaPhoto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const currentPhotos = useRef<RecordMediaPhoto[]>([]);
  const picker = useRef<AbortController | null>(null);
  const saving = useRef(false);
  useEffect(() => () => {
    picker.current?.abort();
    currentPhotos.current.forEach(photo => photo.dispose());
  }, []);
  async function addPhoto() {
    if (picker.current || saving.current || currentPhotos.current.length >= EXPLANATION_MAX_PHOTOS) return;
    const controller = new AbortController();
    picker.current = controller; setBusy(true); setError('');
    try {
      const photo = await selectRecordMediaPhoto(false, controller.signal);
      if (!photo) return;
      if (controller.signal.aborted) { photo.dispose(); return; }
      currentPhotos.current = [...currentPhotos.current, photo];
      setPhotos(currentPhotos.current);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Không chọn được ảnh.');
    } finally {
      picker.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function submit() {
    if (saving.current || picker.current) return;
    saving.current = true; setBusy(true); setError('');
    try {
      const total = photos.reduce((sum, photo) => sum + photo.size, 0);
      if (total > EXPLANATION_MAX_UPLOAD_BYTES) throw new Error('Tổng dung lượng ảnh tối đa 4 MB. Hãy chọn ảnh nhỏ hơn.');
      await save(await supportFormData({ kind, work_date: date, store_id: store, reason: reason.trim() }, undefined, photos));
      onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi được giải trình.'); }
    finally { saving.current = false; setBusy(false); }
  }
  return <EditorSheet title="Giải trình chấm công" onClose={() => { if (!saving.current) onClose(); }}>
    <ChoiceField label="Loại giải trình" value={kind} disabled={busy}
      choices={Object.entries(EXPLANATION_KIND_LABELS).map(([value, label]) => ({ value, label }))} onChange={value => setKind(value as ExplanationKind)} />
    <DateField label="Ngày giải trình" value={date} onChange={setDate} disabled={busy} />
    {kind === 'other_store' && <ChoiceField label="Cơ sở đã chấm công" value={store} disabled={busy} searchable
      choices={stores.map(item => ({ value: String(item.id), label: item.name }))} onChange={setStore} />}
    {reasons.length > 0 && <ChoiceField label="Dùng lại lý do" value={reasons.includes(reason) ? reason : ''} disabled={busy} searchable
      choices={[{ value: '', label: 'Nhập lý do mới' }, ...reasons.map(value => ({ value, label: value }))]} onChange={setReason} />}
    <FormField label="Lý do" value={reason} onChangeText={setReason} maxLength={1000} multiline editable={!busy} />
    <Text style={{ color: theme.text }}>Ảnh giải trình · {photos.length}/{EXPLANATION_MAX_PHOTOS}</Text>
    {photos.map((photo, index) => <View key={photo.uri} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Image source={photo.uri} cachePolicy="none" accessibilityLabel={`Ảnh ${index + 1}`} style={{ width: 64, height: 64 }} />
      <Button size="sm" secondary label={`Bỏ ảnh ${index + 1}`} disabled={busy} onPress={() => {
        photo.dispose();
        currentPhotos.current = currentPhotos.current.filter(item => item !== photo);
        setPhotos(currentPhotos.current);
      }} />
    </View>)}
    <Button label="Thêm ảnh" secondary disabled={busy || photos.length >= EXPLANATION_MAX_PHOTOS} onPress={() => void addPhoto()} />
    {error && <InlineError message={error} />}
    <Button label="Gửi giải trình" loading={busy} disabled={busy || !reason.trim() || !date || kind === 'other_store' && !store || explanationNeedsPhoto(kind) && !photos.length} onPress={() => void submit()} />
  </EditorSheet>;
}
