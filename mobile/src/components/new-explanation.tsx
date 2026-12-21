import { useEffect, useRef, useState } from 'react';
import { uuid } from 'expo';
import { Image } from 'expo-image';
import { Alert, Text, View } from 'react-native';
import { useTheme } from '@/theme';
import type { MobileApi } from '@/lib/api';
import { selectRecordMediaPhotos } from '@/lib/record-media-photo';
import { openExplanationDraft, type ExplanationDraft } from '@/lib/explanation-draft';
import { dutyToday } from '../../../shared/mobile-duty-roster';
import { deliverExplanation } from '../../../shared/explanation-delivery';
import { EXPLANATION_KIND_LABELS, EXPLANATION_MAX_PHOTOS, EXPLANATION_MAX_UPLOAD_BYTES, explanationNeedsPhoto, type ExplanationKind } from '../../../shared/attendance-explanations';
import { DateField } from './date-field';
import { EditorSheet } from './editor-sheet';
import { ChoiceField, FormField } from './form-fields';
import { Button, InlineError } from './ui';

export function NewExplanation({ stores, reasons, scope, api, onClose, onSaved }: {
  stores: { id: number; name: string }[];
  reasons: string[];
  scope: string;
  api: MobileApi;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState<ExplanationDraft>(() => ({
    kind: 'missing_log', date: dutyToday(), store: '', reason: '', photos: [], requestId: '',
  }));
  const { kind, date, store, reason, photos } = draft;
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const current = useRef(draft);
  const storage = useRef<Awaited<ReturnType<typeof openExplanationDraft>> | null>(null);
  const active = useRef<AbortController | null>(null);
  const working = useRef(false);
  const edited = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    openExplanationDraft(scope).then(async db => {
      if (controller.signal.aborted) return;
      storage.current = db;
      const saved = await db.read();
      if (controller.signal.aborted) { if (saved) await db.release(saved.photos); return; }
      if (saved) {
        current.current = saved; setDraft(saved);
        setProgress(saved.requestId ? 'Lần gửi trước chưa được xác nhận. Bấm gửi lại để đối chiếu.' : 'Đã khôi phục bản nháp.');
      }
      setReady(true);
    }).catch(() => {
      if (!controller.signal.aborted) setError('Chưa mở được bản nháp an toàn trên máy. Đóng và mở lại để tránh ghi đè dữ liệu.');
    });
    return () => {
      controller.abort(); clearTimeout(timer.current);
      const db = storage.current;
      if (db && edited.current && !working.current) void db.save(current.current).catch(() => {});
      if (db) void db.release(current.current.photos).catch(() => {});
    };
  }, [scope]);

  function change(patch: Partial<ExplanationDraft>) {
    const next = { ...current.current, ...patch, requestId: '' };
    edited.current = true;
    current.current = next; setDraft(next); setError('');
    if (!working.current) setProgress('Đang lưu nháp…');
    clearTimeout(timer.current);
    const save = () => storage.current?.save(next).then(() => {
      if (current.current === next && !working.current) setProgress('Đã lưu nháp trên máy.');
    }).catch(() => setError('Chưa lưu được bản nháp. Kiểm tra bộ nhớ thiết bị.'));
    if (patch.photos) void save();
    else timer.current = setTimeout(save, 400);
  }
  async function run(action: (db: NonNullable<typeof storage.current>, signal: AbortSignal) => Promise<void>) {
    if (!storage.current || !active.current || working.current) return;
    const signal = active.current.signal;
    working.current = true; setBusy(true); setError(''); setProgress('');
    clearTimeout(timer.current);
    try { await action(storage.current, signal); }
    catch (cause) {
      if (!signal.aborted) {
        setProgress('');
        setError(cause instanceof Error ? cause.message : 'Chưa xử lý được giải trình.');
      }
    } finally {
      working.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  function close() {
    if (working.current) return;
    if (!edited.current) return onClose();
    void run(async db => { await db.save(current.current); edited.current = false; onClose(); });
  }
  function discard() {
    Alert.alert('Xóa bản nháp trên máy?', 'Ảnh gốc trên điện thoại và giải trình đã gửi vẫn được giữ.', [
      { text: 'Giữ lại', style: 'cancel' },
      { text: 'Xóa nháp', style: 'destructive', onPress: () => void run(async db => {
        await db.clear(); edited.current = false; onClose();
      }) },
    ]);
  }
  function addPhotos() {
    void run(async (db, signal) => {
      await db.save(current.current);
      await selectRecordMediaPhotos(false, signal, photo => {
        change({ photos: [...current.current.photos, photo] });
      }, {
        limit: EXPLANATION_MAX_PHOTOS - photos.length,
        budget: Math.floor(EXPLANATION_MAX_UPLOAD_BYTES / EXPLANATION_MAX_PHOTOS),
        preparing: (index, total) => setProgress(`Đang nén ảnh ${index + 1}/${total}…`),
      });
      if (!signal.aborted) {
        await db.save(current.current);
        setProgress('Đã lưu nháp trên máy.');
      }
    });
  }
  function submit() {
    void run(async (db, signal) => {
      const requestId = draft.requestId || uuid.v4().toLowerCase();
      const sending = { ...draft, requestId };
      current.current = sending; setDraft(sending);
      setProgress('Đang lưu nháp…');
      await db.save(sending);
      const receipt = await deliverExplanation(async () => {
        const form = new FormData();
        form.append('request_id', requestId);
        form.append('kind', kind); form.append('work_date', date); form.append('reason', reason.trim());
        if (kind === 'other_store') form.append('store_id', store);
        photos.forEach((photo, i) => form.append('images', {
          uri: photo.uri, type: photo.mimeType, name: `photo-${i + 1}.jpg`,
        } as unknown as Blob));
        return api.createAttendanceExplanation(form, setProgress, signal);
      }, async () => (await api.resolveExplanation(requestId, signal)).result, setProgress, !!draft.requestId, signal);
      edited.current = false;
      let message = `Đã nhận giải trình #${receipt.id} · ${photos.length} ảnh.`;
      try { await db.clear(); } catch { message += ' Bản nháp trên máy chưa xóa được.'; }
      if (!signal.aborted) onSaved(message);
    });
  }
  const size = photos.reduce((sum, photo) => sum + photo.size, 0);
  return <EditorSheet title="Giải trình chấm công" onClose={close}>
    {!ready && !error && <Text style={{ color: theme.muted }}>Đang mở bản nháp…</Text>}
    {ready && <>
      <ChoiceField label="Loại giải trình" value={kind} disabled={busy}
        choices={Object.entries(EXPLANATION_KIND_LABELS).map(([value, label]) => ({ value, label }))} onChange={value => change({ kind: value as ExplanationKind })} />
      <DateField label="Ngày giải trình" value={date} onChange={date => change({ date })} disabled={busy} />
      {kind === 'other_store' && <ChoiceField label="Cơ sở đã chấm công" value={store} disabled={busy} searchable
        choices={stores.map(item => ({ value: String(item.id), label: item.name }))} onChange={store => change({ store })} />}
      {reasons.length > 0 && <ChoiceField label="Dùng lại lý do" value={reasons.includes(reason) ? reason : ''} disabled={busy} searchable
        choices={[{ value: '', label: 'Nhập lý do mới' }, ...reasons.map(value => ({ value, label: value }))]} onChange={reason => change({ reason })} />}
      <FormField label="Lý do" value={reason} onChangeText={reason => change({ reason })} maxLength={1000} multiline editable={!busy} />
      <Text style={{ color: theme.text }}>Ảnh giải trình · {photos.length}/{EXPLANATION_MAX_PHOTOS} · {(size / 1048576).toFixed(2)} / 4 MB</Text>
      {photos.map((photo, index) => <View key={photo.uri} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Image source={photo.uri} cachePolicy="none" accessibilityLabel={`Ảnh ${index + 1}`} style={{ width: 64, height: 64 }} />
        <Button size="sm" secondary label={`Bỏ ảnh ${index + 1}`} disabled={busy} onPress={() => {
          change({ photos: photos.filter(item => item !== photo) });
          void storage.current?.release([photo]).catch(() => {});
        }} />
      </View>)}
      <Button label="Chọn ảnh" secondary disabled={busy || photos.length >= EXPLANATION_MAX_PHOTOS} onPress={addPhotos} />
    </>}
    {!!progress && <Text accessibilityLiveRegion="polite" style={{ color: theme.muted }}>{progress}</Text>}
    {!!error && <InlineError message={error} />}
    {ready && <>
      <Button label={draft.requestId ? 'Kiểm tra và gửi lại' : 'Gửi giải trình'} loading={busy}
        disabled={busy || !reason.trim() || !date || kind === 'other_store' && !store || explanationNeedsPhoto(kind) && !photos.length} onPress={submit} />
      <Button secondary label="Xóa bản nháp" disabled={busy} onPress={discard} />
    </>}
  </EditorSheet>;
}
