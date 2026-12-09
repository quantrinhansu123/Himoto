import { useEffect, useRef, useState } from 'react';
import { Keyboard, Text, View, type ScrollViewInstance } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Check, RotateCcw } from 'lucide-react-native';
import {
  VEHICLE_INVENTORY_STATUSES,
  type MobileInventoryStatusInput,
} from '../../../shared/mobile-vehicle-status';
import type { MobileFleetVehicle } from '../../../shared/mobile-fleet-inventory';
import { useSession } from '@/providers/session';
import { useWorkspace } from '@/hooks/use-workspace';
import { useVehicleStatusWrite } from '@/hooks/use-vehicle-status-write';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { dateTime, statuses, useTheme } from '@/theme';
import { Button, Card, InlineError, StateView } from './ui';
import { ChoiceField, FormField } from './form-fields';
import { ConfirmEdit } from './editor-sheet';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { VehicleSearchPicker } from './vehicle-search-picker';

export function VehicleStatusEditor({
  id,
  initialStore = '',
}: {
  id: string | null;
  initialStore?: string;
}) {
  const { api, session } = useSession();
  const validId = id === null || /^[1-9]\d{0,14}$/.test(id);
  if (!api || !session || !validId || !session.user.permissions.includes('vehicles.write')) {
    return (
      <StateView
        title="Không thể đổi trạng thái xe"
        message="Kiểm tra xe và quyền thao tác đội xe."
      />
    );
  }
  return (
    <StatusShell
      key={[
        api.origin,
        session.token,
        session.user.storeId,
        session.user.allStores,
        id ?? 'pick',
      ].join('|')}
      fixedId={id}
      initialStore={initialStore}
    />
  );
}

function StatusShell({
  fixedId,
  initialStore,
}: {
  fixedId: string | null;
  initialStore: string;
}) {
  const [picked, setPicked] = useState<MobileFleetVehicle | null>(null);
  const [note, setNote] = useState('');
  const activeId = fixedId ?? (picked ? String(picked.id) : null);

  if (!activeId) {
    return <EmptyStatusForm initialStore={initialStore} note={note} onChangeNote={setNote} onPick={setPicked} />;
  }
  return (
    <ActiveStatusForm
      key={activeId}
      id={activeId}
      fixed={Boolean(fixedId)}
      initialSummary={picked}
      initialStore={initialStore}
      note={note}
      onChangeNote={setNote}
      onChangeVehicle={setPicked}
    />
  );
}

function EmptyStatusForm({
  initialStore,
  note,
  onChangeNote,
  onPick,
}: {
  initialStore: string;
  note: string;
  onChangeNote: (value: string) => void;
  onPick: (vehicle: MobileFleetVehicle) => void;
}) {
  const { session } = useSession();
  const workspace = useWorkspace();
  const theme = useTheme();
  const [openedAt] = useState(() => new Date().toISOString());
  const homeStoreName = workspace.data?.stores.find((s) => s.id === session?.user.storeId)?.name ?? '';
  const isOwnershipStore = homeStoreName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().includes('thue so huu');
  const restrictStore = session && !session.user.allStores && session.user.storeId && !isOwnershipStore ? String(session.user.storeId) : '';

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: 'Đổi trạng thái' }} />
      <KeyboardFormScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: 16,
          gap: 14,
          maxWidth: 760,
          width: '100%',
          alignSelf: 'center',
        }}
        footer={
          <View
            style={{
              padding: 14,
              gap: 8,
              borderTopWidth: 1,
              borderTopColor: theme.border,
              backgroundColor: theme.surface,
            }}
          >
            <View style={{ maxWidth: 724, width: '100%', alignSelf: 'center', gap: 8 }}>
              <Text style={{ color: theme.muted, fontSize: 12 }}>
                Ngày giờ và người nhập được ghi tự động khi lưu.
              </Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Button size="sm" equalWidth secondary label="Hủy" onPress={() => router.back()} />
                <Button
                  size="sm"
                  equalWidth
                  icon={<Check size={15} color={theme.primaryText} />}
                  label="Đổi trạng thái"
                  disabled
                  onPress={() => { }}
                />
              </View>
            </View>
          </View>
        }
      >
        <View style={{ gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>
            Đổi trạng thái
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13 }}>Chọn xe cần thao tác</Text>
        </View>
        <Card style={{ gap: 14 }}>
          <VehicleSearchPicker
            label="Xe *"
            value=""
            selectedLabel=""
            initialStore={initialStore}
            restrictStore={restrictStore}
            onSelect={onPick}
          />
          <ChoiceField
            label="Trạng thái *"
            value=""
            choices={VEHICLE_INVENTORY_STATUSES.map((r) => ({ value: r.value, label: r.label }))}
            disabled
            onChange={() => { }}
          />
          <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
            Đổi trạng thái độc lập trong Danh sách xe, kể cả Nợ xấu → Lưu kho. Không cần nhập khách hàng, không tạo hợp đồng nháp, không trả xe hoặc xóa công nợ. Cơ sở và hợp đồng hiện có được giữ nguyên.
          </Text>
          <FormField label="Ngày giờ" value={dateTime(openedAt)} editable={false} />
          <FormField label="Người nhập" value={session?.user.name || '—'} editable={false} />
          <FormField label="Ghi chú" value={note} onChangeText={onChangeNote} maxLength={500} multiline />
        </Card>
      </KeyboardFormScrollView>
    </SafeAreaView>
  );
}

function ActiveStatusForm({
  id,
  fixed,
  initialSummary,
  initialStore,
  note,
  onChangeNote,
  onChangeVehicle,
}: {
  id: string;
  fixed: boolean;
  initialSummary: MobileFleetVehicle | null;
  initialStore: string;
  note: string;
  onChangeNote: (value: string) => void;
  onChangeVehicle: (vehicle: MobileFleetVehicle) => void;
}) {
  const { api, session } = useSession();
  const workspace = useWorkspace();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const scroll = useRef<ScrollViewInstance>(null);
  const homeStoreName = workspace.data?.stores.find((s) => s.id === session?.user.storeId)?.name ?? '';
  const isOwnershipStore = homeStoreName.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().includes('thue so huu');
  const restrictStore = session && !session.user.allStores && session.user.storeId && !isOwnershipStore ? String(session.user.storeId) : '';

  const [openedAt] = useState(() => new Date().toISOString());
  const [customStatus, setCustomStatus] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const alive = useRef(true);
  const running = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const write = useVehicleStatusWrite(id, customStatus !== null || Boolean(note.trim()));
  const query = useQuery({
    queryKey: ['vehicle-status-preparation', api?.origin, id],
    queryFn: ({ signal }) => api!.vehicleStatusPreparation(id, signal),
    enabled: write.checked && !write.pending.length,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, []);

  const data = query.data;
  const vehicle = data?.vehicle;
  const currentStatus = data?.inventory?.status ?? vehicle?.status ?? initialSummary?.status ?? '';
  const status = customStatus ?? (VEHICLE_INVENTORY_STATUSES.some((r) => r.value === currentStatus) ? currentStatus : '');
  const locked = write.busy || submitting || !write.checked || write.pending.length > 0;
  const blockedReason = data?.inventory?.blockedReason ?? null;
  const hasOpenContract = Boolean(data?.inventory?.hasOpenContract);

  const vehicleDisplay = vehicle
    ? `${vehicle.license || `#${id}`} — ${vehicle.name || ''}`.replace(/ — $/, '')
    : initialSummary
      ? `${initialSummary.license || `#${id}`} — ${initialSummary.name || ''}`.replace(/ — $/, '')
      : `Xe #${id}`;
  const currentStoreName = vehicle?.storeName ?? initialSummary?.storeName ?? '';

  async function handleSubmit() {
    if (!api || !data || locked || running.current) return;
    setError('');
    Keyboard.dismiss();
    if (blockedReason) {
      setError(blockedReason);
      return;
    }
    const choice = VEHICLE_INVENTORY_STATUSES.find((row) => row.value === status);
    if (!choice) {
      setError('Chọn trạng thái xe hợp lệ.');
      return;
    }
    if (status === currentStatus) {
      setError(`Xe đang ở trạng thái ${statuses[currentStatus] || currentStatus}.`);
      return;
    }
    const input: MobileInventoryStatusInput = {
      action: 'inventory_status',
      revision: data.vehicle.revision,
      status: choice.value,
      note: note.trim(),
    };
    running.current = true;
    setSubmitting(true);
    abort.current = new AbortController();
    try {
      const review = await api.vehicleStatusPreview(id, input, abort.current.signal);
      if (!alive.current) return;
      await write.submit({ ...review.input, review_snapshot: review.snapshot });
    } catch (cause) {
      if (alive.current) {
        setError((cause as Error).message);
        scroll.current?.scrollTo({ y: 0, animated: !reduced });
      }
    } finally {
      running.current = false;
      if (alive.current) setSubmitting(false);
    }
  }

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: 'Đổi trạng thái' }} />
      <KeyboardFormScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          padding: 16,
          paddingBottom: 24,
          gap: 14,
          maxWidth: 760,
          width: '100%',
          alignSelf: 'center',
        }}
        footer={
          write.pending.length === 0 ? (
            <View
              style={{
                padding: 14,
                gap: 8,
                borderTopWidth: 1,
                borderTopColor: theme.border,
                backgroundColor: theme.surface,
              }}
            >
              <View style={{ maxWidth: 724, width: '100%', alignSelf: 'center', gap: 8 }}>
                <Text style={{ color: blockedReason ? theme.danger : theme.muted, fontSize: 12, lineHeight: 17 }}>
                  {blockedReason || 'Ngày giờ và người nhập được ghi tự động khi lưu.'}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Button
                    size="sm"
                    secondary
                    icon={<RotateCcw size={14} color={theme.text} />}
                    label="Làm mới"
                    disabled={locked || query.isFetching}
                    onPress={() => {
                      setError('');
                      setCustomStatus(null);
                      void query.refetch();
                    }}
                  />
                  <Button
                    size="sm"
                    secondary
                    label="Hủy"
                    disabled={locked}
                    onPress={() => router.back()}
                  />
                  <Button
                    size="sm"
                    equalWidth
                    icon={<Check size={15} color={theme.primaryText} />}
                    label="Đổi trạng thái"
                    loading={submitting || write.busy}
                    disabled={locked || query.isPending || query.isError || Boolean(blockedReason)}
                    onPress={() => {
                      void handleSubmit();
                    }}
                  />
                </View>
              </View>
            </View>
          ) : undefined
        }
      >
        <View style={{ gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>
            Đổi trạng thái
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13 }}>{vehicleDisplay}</Text>
        </View>

        {!!(error || write.error) && <InlineError message={error || write.error} />}
        {query.isError && <InlineError message={(query.error as Error).message} />}

        {write.pending.length > 0 ? (
          <Card style={{ gap: 14 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: '700' }}>
              Thao tác xe đang chờ đối chiếu
            </Text>
            <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
              Kiểm tra kết quả gốc trước khi gửi thêm. Nội dung đang nhập được giữ trong màn hình.
            </Text>
            {write.pending
              .filter((e) => e.operation === `vehicle.status:${id}`)
              .map((e) => (
                <Button
                  key={e.key}
                  label="Mở kết quả đổi trạng thái"
                  disabled={write.busy}
                  onPress={() => write.open(e.key)}
                />
              ))}
            <Button
              label="Vào Tài khoản để đối chiếu"
              secondary
              disabled={write.busy}
              onPress={write.account}
            />
          </Card>
        ) : (
          <Card style={{ gap: 14 }}>
            <VehicleSearchPicker
              label="Xe *"
              value={id}
              selectedLabel={vehicleDisplay}
              disabled={locked || fixed}
              initialStore={initialStore}
              restrictStore={restrictStore}
              onSelect={(next) => {
                if (String(next.id) !== id) onChangeVehicle(next);
              }}
            />
            <View style={{ gap: 4 }}>
              {!!currentStatus && (
                <Text style={{ color: theme.muted, fontSize: 13 }}>
                  Hiện tại: {statuses[currentStatus] || currentStatus} · {currentStoreName || '—'}
                </Text>
              )}
              {blockedReason && <InlineError message={blockedReason} />}
              {!hasOpenContract && ['using', 'rent'].includes(currentStatus) && (
                <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                  Không còn hợp đồng mở. Chọn Lưu kho nếu cần phát hành hợp đồng mới.
                </Text>
              )}
              {hasOpenContract && (
                <View style={{ gap: 6, marginTop: 4 }}>
                  <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
                    Xe còn hợp đồng liên quan. Đổi trạng thái xe không thay đổi hợp đồng hoặc công nợ.
                  </Text>
                  <Button
                    size="sm"
                    secondary
                    label="Xem hợp đồng liên quan"
                    onPress={() => router.push({ pathname: '/vehicle-contracts/[id]', params: { id } })}
                  />
                </View>
              )}
            </View>

            <ChoiceField
              label="Trạng thái *"
              value={status}
              choices={VEHICLE_INVENTORY_STATUSES.map((row) => ({
                ...row,
                label: row.label + (row.value === currentStatus ? ' (hiện tại)' : ''),
              }))}
              onChange={(val) => {
                setCustomStatus(val === currentStatus ? null : val);
                setError('');
              }}
              disabled={locked || Boolean(blockedReason)}
            />
            <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
              Đổi trạng thái độc lập trong Danh sách xe, kể cả Nợ xấu → Lưu kho. Không cần nhập khách hàng, không tạo hợp đồng nháp, không trả xe hoặc xóa công nợ. Cơ sở và hợp đồng hiện có được giữ nguyên.
            </Text>

            <FormField label="Ngày giờ" value={dateTime(openedAt)} editable={false} />
            <FormField label="Người nhập" value={data?.actor.name || session?.user.name || '—'} editable={false} />
            <FormField
              label="Ghi chú"
              value={note}
              onChangeText={onChangeNote}
              maxLength={500}
              multiline
              editable={!locked}
            />
          </Card>
        )}
      </KeyboardFormScrollView>

      {write.exit && (
        <ConfirmEdit
          title="Rời màn đổi trạng thái?"
          busy={write.busy}
          message="Nội dung chưa gửi sẽ mất. Mã đã gửi vẫn giữ để đối chiếu trong Tài khoản."
          confirmLabel="Rời màn đổi trạng thái"
          onCancel={write.dismissExit}
          onConfirm={write.leave}
        />
      )}
    </SafeAreaView>
  );
}
