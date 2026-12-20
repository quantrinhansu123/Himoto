import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import {usePreventRemove} from 'expo-router';
import {uuid} from 'expo';
import {Linking, Platform, Pressable, Text, View} from 'react-native';
import { ArrowUp, Check, ChevronLeft, ChevronRight } from 'lucide-react-native';
import {locateAttendanceSilent} from '@/lib/attendance-capture';
import {haptics} from '@/lib/haptics';
import {ApiError} from '@/lib/api';
import {prepareRecordMediaAsset, type RecordMediaPhoto} from '@/lib/record-media-photo';
import {useSession} from '@/providers/session';
import {useTheme} from '@/theme';
import type {AttendanceLocation} from '../../../shared/mobile-support';
import type {ShiftReport} from '../../../shared/mobile-shift-reports';
import {compareShiftStock, isShiftStockDay, type ShiftStockCapture} from '../../../shared/shift-stock-check';
import {BillPhoto} from './bill-photo';
import {ConfirmEdit} from './editor-sheet';
import {Button, Card, InlineError, KeyValueRow, StatusBadge} from './ui';

type Photo = { photo: RecordMediaPhoto; gps: AttendanceLocation | null };
const noCaptures: ShiftStockCapture[] = [];

export function ShiftStockPhotos({
  report,
  writable,
  onRevealPreview,
  onScrollToList,
  onChanged,
  onStateChange,
}: {
  report: ShiftReport;
  writable: boolean;
  onRevealPreview?: (relativeY: number) => void;
  onScrollToList?: () => void;
  onChanged?: () => void;
  onStateChange?: (state: { hasPhoto: boolean; blocking: boolean }) => void;
}) {
  const { api, session } = useSession(), theme = useTheme(), cache = useQueryClient();
  const currentDay = isShiftStockDay(report.payload.date);
  const canWrite = writable && Platform.OS !== 'web' && report.status === 'draft' &&
    (currentDay || report.stock_captures !== undefined);
  const queryKey = ['shift-stock-photos', session!.user.id, report.id] as const;
  const query = useQuery({ queryKey, queryFn: ({ signal }) => api!.shiftStock(report.id, signal), enabled: canWrite, retry: false });
  const [platePhoto, setPlatePhoto] = useState<Photo | null>(null), [busy, setBusy] = useState<'take' | 'submit' | 'delete' | null>(null);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [openId, setOpenId] = useState<number | null>(null), [remove, setRemove] = useState<ShiftStockCapture | null>(null);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const [showSaved, setShowSaved] = useState(!canWrite);
  const file = useRef<Photo | null>(null), controller = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; revision: number } | null>(null);
  const deleteAttempt = useRef<{ vehicleId: number; key: string; revision: number } | null>(null);
  const previewAnchorY = useRef(0);
  const captures = (canWrite ? query.data?.captures : undefined) ?? report.stock_captures ?? noCaptures;
  const comparison = query.data ? compareShiftStock(query.data.expected, captures) : null;
  const selectedIndex = captures.findIndex(row => row.vehicle.id === openId);
  const selected = selectedIndex >= 0 ? captures[selectedIndex] : undefined;

  function selectVehicle(vehicleId: number, autoScroll = true) {
    haptics.selection();
    setOpenId((current) => {
      const next = current === vehicleId ? null : vehicleId;
      if (next !== null && autoScroll && onRevealPreview) {
        setTimeout(() => onRevealPreview(previewAnchorY.current), 40);
      }
      return next;
    });
  }

  function stepVehicle(delta: -1 | 1) {
    if (selectedIndex < 0 || captures.length < 2) return;
    const nextIndex = (selectedIndex + delta + captures.length) % captures.length;
    haptics.selection();
    setOpenId(captures[nextIndex].vehicle.id);
  }
  const allowLeave = usePreventRemove(!!busy || !!platePhoto, ({ repeat }) => {
    if (!controller.current) setLeave(() => repeat);
  });

  useEffect(() => {
    onStateChange?.({ hasPhoto: !!platePhoto, blocking: !!busy });
  }, [platePhoto, busy, onStateChange]);

  useEffect(() => () => {
    onStateChange?.({ hasPhoto: false, blocking: false });
    controller.current?.abort();
    file.current?.photo.dispose();
  }, [onStateChange]);

  if ((report.payload.report_type ?? 'end_shift') !== 'end_shift' ||
    !canWrite && !report.stock_captures?.length && report.status === 'submitted') return null;

  async function run(action: NonNullable<typeof busy>, task: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setBusy(action);
    setError('');
    setNotice('');
    try {
      await task(active.signal);
    } catch (cause) {
      haptics.error();
      if (!active.signal.aborted) setError((cause as Error).message);
    } finally {
      controller.current = null;
      if (!active.signal.aborted) setBusy(null);
    }
  }

  async function take(signal: AbortSignal) {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw Error('Cần cấp quyền Camera để chụp kiểm kê. Mở Cài đặt nếu đã từ chối quyền.');
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'], cameraType: ImagePicker.CameraType.back, allowsEditing: false, quality: 1, exif: false,
    });
    if (result.canceled || signal.aborted) return;
    const [gps, photo] = await Promise.all([
      locateAttendanceSilent(),
      prepareRecordMediaAsset(result.assets[0], signal),
    ]);
    if (signal.aborted) { photo.dispose(); return; }
    file.current?.photo.dispose();
    file.current = { photo, gps };
    setPlatePhoto(file.current);
    attempt.current = null;
  }

  function refreshReport() {
    void cache.invalidateQueries({ queryKey: ['shifts'] });
    onChanged?.();
    return cache.invalidateQueries({ queryKey: ['shift', session!.user.id, String(report.id)] });
  }

  async function submit(signal: AbortSignal) {
    if (!api || !query.data || !platePhoto) return;
    const bytes = await platePhoto.photo.bytes();
    const request = attempt.current ?? { key: uuid.v4().toLowerCase(), revision: query.data.revision };
    attempt.current = request;
    try {
      const saved = await api.saveShiftStock(report.id, request.revision, request.key, bytes, platePhoto.gps, signal);
      if (signal.aborted) return;
      file.current?.photo.dispose();
      file.current = null;
      setPlatePhoto(null);
      attempt.current = null;
      haptics.success();
      setNotice(`Đã khớp ${saved.capture.vehicle.license} · ${saved.capture.vehicle.name}.`);
      await query.refetch();
      await refreshReport();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        attempt.current = null;
        await query.refetch();
        await refreshReport();
      }
      throw cause;
    }
  }

  async function removeCapture(target: ShiftStockCapture) {
    if (!api || !query.data) return;
    if (!deleteAttempt.current || deleteAttempt.current.vehicleId !== target.vehicle.id) {
      deleteAttempt.current = { vehicleId: target.vehicle.id, key: uuid.v4().toLowerCase(), revision: query.data.revision };
    }
    const currentDelete = deleteAttempt.current;
    try {
      await api.deleteShiftStock(report.id, currentDelete.revision, currentDelete.key, target.vehicle.id);
      deleteAttempt.current = null;
      setOpenId(null);
      await query.refetch();
      await refreshReport();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500) {
        deleteAttempt.current = null;
        await query.refetch();
        await refreshReport();
      }
      throw cause;
    }
  }

  return <Card style={{gap:12}}>
    <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:8}}>
      <Text accessibilityRole="header" style={{color:theme.text,fontSize:18,fontWeight:'800',flex:1}}>Kiểm kê xe bằng ảnh</Text>
      {query.data && comparison && (
        <StatusBadge status={comparison.missing.length===0&&comparison.unexpected.length===0?'matched':'warning'} label={`Khớp ${query.data.expected.length - comparison.missing.length}/${query.data.expected.length} xe`} />
      )}
    </View>
    {canWrite && <>
      <Text style={{color:theme.muted,fontSize:13.5,lineHeight:20}}>Chụp một ảnh cận biển số cho mỗi xe. AI đọc biển số và đối chiếu với danh sách Lưu kho của cơ sở.</Text>
      {!currentDay && <Text style={{color:theme.muted,fontSize:13.5,lineHeight:20}}>Báo cáo ngày {report.payload.date.split('-').reverse().join('/')}. Ảnh bổ sung được ghi theo thời gian chụp và đối chiếu với kho hiện tại.</Text>}
      {query.isPending && <Text accessibilityLiveRegion="polite" style={{color:theme.muted}}>Đang tải danh sách Lưu kho…</Text>}
      {query.isError && <InlineError message={query.error.message} />}
      {query.data && comparison && <>
        <KeyValueRow label="Tiến độ chụp biển số" value={`Đã khớp ${query.data.expected.length - comparison.missing.length}/${query.data.expected.length} xe Lưu kho`} emphasize />
        {!!comparison.missing.length && <Text style={{color:theme.muted,fontSize:13.5,lineHeight:20}}>
          Còn thiếu: {comparison.missing.map(vehicle=>vehicle.license || vehicle.name || `#${vehicle.id}`).join(', ')}
        </Text>}
        {!!comparison.unexpected.length && <InlineError message={`Xe đã chụp lệch danh sách kho: ${comparison.unexpected.map(entry => entry.vehicle.license || entry.plate).join(', ')}.`} />}
      </>}
      <View style={{flexDirection:'row',gap:8}}>
        {query.data && query.data.expected.length > 0 && (
          <Button size="sm" equalWidth secondary label={platePhoto?'Chụp lại ảnh cận biển số':'Chụp ảnh cận biển số'}
            loading={busy==='take'} disabled={!!busy} onPress={()=>void run('take',take)} />
        )}
        <Button size="sm" equalWidth secondary label="Tải lại danh sách Lưu kho" loading={query.isFetching} disabled={!!busy} onPress={()=>{void query.refetch();}} />
      </View>
      {query.data && query.data.expected.length > 0 && <>
        {platePhoto && <BillPhoto source={{uri:platePhoto.photo.uri}} label="Ảnh cận biển số" context="kiểm kê xe" />}
        <Button label="Quét biển số và lưu ảnh" loading={busy==='submit'} disabled={!!busy||!platePhoto}
          onPress={()=>void run('submit', submit)} />
        {platePhoto && <Button size="sm" secondary danger label="Bỏ ảnh đang chụp" disabled={!!busy} onPress={()=>{
          file.current?.photo.dispose();file.current=null;setPlatePhoto(null);attempt.current=null;setError('');
        }} />}
      </>}
      {!!error && <><InlineError message={error} />
        {/quyền Camera|quyền vị trí/.test(error) && <Button secondary label="Mở cài đặt quyền Himoto"
          onPress={() => { void Linking.openSettings().catch(() => setError('Mở Cài đặt trên điện thoại để cấp quyền cho Himoto.')); }} />}
      </>}
      {!!notice && <Text accessibilityLiveRegion="polite" style={{ color: theme.success }}>{notice}</Text>}
    </>}
    {captures.length > 0 ? <Button secondary label={`${showSaved ? 'Ẩn' : 'Xem'} ${captures.length} xe đã chụp`}
      disabled={!!busy} onPress={() => { setShowSaved(value => !value); setOpenId(null); }} />
      : <Text style={{ color: theme.muted }}>Chưa lưu ảnh biển số nào</Text>}
    {showSaved && captures.map((entry, idx) => {
      const isSelected = entry.vehicle.id === openId;
      return (
        <Pressable
          key={entry.vehicle.id}
          accessibilityRole="button"
          accessibilityState={{ selected: isSelected, disabled: !!busy }}
          disabled={!!busy}
          onPress={() => selectVehicle(entry.vehicle.id, true)}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            minHeight: 48,
            paddingHorizontal: 14,
            paddingVertical: 11,
            borderRadius: 12,
            borderWidth: isSelected ? 1.5 : 1,
            borderColor: isSelected ? theme.primary : theme.controlBorder,
            backgroundColor: isSelected ? theme.tint : theme.surface,
            opacity: busy ? 0.52 : pressed ? 0.82 : 1,
          })}
        >
          <Text
            style={{
              flex: 1,
              color: isSelected ? theme.primary : theme.text,
              fontSize: 15,
              fontWeight: isSelected ? '800' : '700',
            }}
          >
            {idx + 1}. {entry.vehicle.license} · {entry.vehicle.name}
          </Text>
          {isSelected ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Check size={15} color={theme.primary} />
              <Text style={{ color: theme.primary, fontSize: 12, fontWeight: '800' }}>Đang xem</Text>
            </View>
          ) : (
            <ChevronRight size={16} color={theme.muted} />
          )}
        </Pressable>
      );
    })}
    <View
      collapsable={false}
      onLayout={(event) => {
        previewAnchorY.current = event.nativeEvent.layout.y;
      }}
      style={{ gap: 10 }}
    >
    {selected && <>
      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: theme.border,
          paddingTop: 12,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <Text style={{ color: theme.text, fontSize: 16, fontWeight: '800', flex: 1 }}>
            {selected.vehicle.license} · {selected.vehicle.name}
          </Text>
          <View
            style={{
              backgroundColor: theme.tint,
              borderRadius: 999,
              paddingHorizontal: 10,
              paddingVertical: 3,
            }}
          >
            <Text style={{ color: theme.primary, fontSize: 12, fontWeight: '800' }}>
              {selectedIndex + 1} / {captures.length}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {captures.length > 1 && (
            <>
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<ChevronLeft size={14} color={theme.text} />}
                label="Xe trước"
                disabled={!!busy}
                onPress={() => stepVehicle(-1)}
              />
              <Button
                size="sm"
                equalWidth
                secondary
                icon={<ChevronRight size={14} color={theme.text} />}
                label="Xe tiếp"
                disabled={!!busy}
                onPress={() => stepVehicle(1)}
              />
            </>
          )}
          {onScrollToList && captures.length > 4 && (
            <Button
              size="sm"
              secondary
              icon={<ArrowUp size={14} color={theme.text} />}
              label="Danh sách"
              disabled={!!busy}
              onPress={onScrollToList}
            />
          )}
        </View>
      </View>
      <Text style={{ color: theme.muted, fontSize: 13 }}>
        {selected.actor_name} · {new Date(selected.captured_at).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}
        {selected.distance_m != null ? ` · Cách cơ sở ${selected.distance_m.toLocaleString('vi-VN')} m` : ''}
      </Text>
      {(selected.gps_alert || selected.vehicle_gps_alert) && (
        <View style={{ backgroundColor: theme.dangerBackground, borderColor: theme.danger, borderWidth: 1, borderRadius: 10, padding: 10, gap: 4 }}>
          <Text style={{ color: theme.danger, fontWeight: '800', fontSize: 13 }}>Cảnh báo GPS (Chỉ quản trị thấy)</Text>
          {selected.gps_alert && <Text style={{ color: theme.danger, fontSize: 13 }}>• Điện thoại: {selected.gps_issue || 'Ngoài phạm vi cơ sở'}</Text>}
          {selected.vehicle_gps_alert && <Text style={{ color: theme.danger, fontSize: 13 }}>• GPS xe: {selected.vehicle_gps_issue || 'Ngoài phạm vi cơ sở'}</Text>}
          {selected.phone_location && <Button size="sm" secondary label="Vị trí chụp trên Google Maps" onPress={() => void Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${selected.phone_location!.latitude},${selected.phone_location!.longitude}`)}`)} />}
          {selected.vehicle_gps_lat != null && selected.vehicle_gps_lng != null && <Button size="sm" secondary label="Vị trí GPS xe trên Google Maps" onPress={() => void Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${selected.vehicle_gps_lat},${selected.vehicle_gps_lng}`)}`)} />}
        </View>
      )}
      <BillPhoto key={`plate-${selected.plate_photo_id}`} source={api!.shiftMediaSource(report.id, selected.plate_photo_id)} label={`Ảnh biển số ${selected.vehicle.license}`} context="kiểm kê xe" />
      {selected.vehicle_photo_id && <BillPhoto key={`vehicle-${selected.vehicle_photo_id}`} source={api!.shiftMediaSource(report.id, selected.vehicle_photo_id)}
        label={`Ảnh toàn xe ${selected.vehicle.license}`} context="kiểm kê xe" />}
      {canWrite && <Button secondary danger label="Bỏ ảnh kiểm kê đã lưu" disabled={!!busy} onPress={() => setRemove(selected)} />}
    </>}
    </View>
    {remove && <ConfirmEdit title="Bỏ ảnh kiểm kê?" message={`Xe ${remove.vehicle.license} sẽ cần được chụp lại nếu còn trong kho.`}
      confirmLabel="Bỏ ảnh kiểm kê" onCancel={() => setRemove(null)} onConfirm={() => { setRemove(null); void run('delete', () => removeCapture(remove)); }} />}
    {leave && <ConfirmEdit title="Rời màn hình kiểm kê?" message="Ảnh biển số đang chụp chưa được lưu vào báo cáo."
      confirmLabel="Bỏ ảnh và rời" onCancel={() => setLeave(null)} onConfirm={() => { allowLeave(); leave(); }} />}
  </Card>;
}
