import { useEffect, useRef, useState } from 'react';
import { Keyboard, Text, View, type ScrollViewInstance } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Check, RotateCcw } from 'lucide-react-native';
import type {
  MobileVehicleTransferAction,
  MobileTransferStore,
} from '../../../shared/mobile-vehicle-transfers';
import type { MobileFleetVehicle } from '../../../shared/mobile-fleet-inventory';
import { useSession } from '@/providers/session';
import { useVehicleTransferWrite } from '@/hooks/use-vehicle-transfer-write';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import {
  transferLabels,
  vehicleTransferInput,
  type TransferPending,
} from '@/lib/vehicle-transfer-form';
import { dateTime, statuses, useTheme } from '@/theme';
import { Button, Card, InlineError, SegmentedBar, StateView } from './ui';
import { ChoiceField, FormField } from './form-fields';
import { ConfirmEdit } from './editor-sheet';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { VehicleSearchPicker } from './vehicle-search-picker';

export function VehicleTransferEditor({
  id,
  eventId,
  initialStore = '',
}: {
  id: string | null;
  eventId?: string;
  initialStore?: string;
}) {
  const { api, session } = useSession();
  const validId = id === null || /^[1-9]\d{0,14}$/.test(id);
  if (!api || !session || !validId || !session.user.permissions.includes('vehicles.read')) {
    return (
      <StateView
        title="Không mở được điều chuyển"
        message="Kiểm tra xe và quyền xem đội xe."
      />
    );
  }
  return (
    <TransferShell
      key={[
        api.origin,
        session.token,
        session.user.storeId,
        session.user.allStores,
        id ?? 'pick',
        eventId ?? '',
      ].join('|')}
      fixedId={id}
      eventId={eventId}
      initialStore={initialStore}
    />
  );
}

function TransferShell({
  fixedId,
  eventId,
  initialStore,
}: {
  fixedId: string | null;
  eventId?: string;
  initialStore: string;
}) {
  const [picked, setPicked] = useState<MobileFleetVehicle | null>(null);
  const [note, setNote] = useState('');
  const activeId = fixedId ?? (picked ? String(picked.id) : null);

  if (!activeId) {
    return (
      <EmptyTransferForm
        initialStore={initialStore}
        note={note}
        onChangeNote={setNote}
        onPick={(vehicle) => setPicked(vehicle)}
      />
    );
  }

  return (
    <ActiveTransferForm
      key={activeId}
      id={activeId}
      fixed={Boolean(fixedId)}
      initialSummary={picked}
      eventId={eventId}
      initialStore={initialStore}
      note={note}
      onChangeNote={setNote}
      onChangeVehicle={(vehicle) => setPicked(vehicle)}
    />
  );
}

function EmptyTransferForm({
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
  const theme = useTheme();
  const [openedAt] = useState(() => new Date().toISOString());
  const [error, setError] = useState('');

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: 'Chuyển xe' }} />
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
                  label="Chuyển xe"
                  disabled
                  onPress={() => setError('Chọn xe cần thao tác.')}
                />
              </View>
            </View>
          </View>
        }
      >
        <View style={{ gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>
            Chuyển xe
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13 }}>Chọn xe cần thao tác</Text>
        </View>
        {!!error && <InlineError message={error} />}
        <Card style={{ gap: 14 }}>
          <VehicleSearchPicker
            label="Xe *"
            value=""
            selectedLabel=""
            initialStore={initialStore}
            onSelect={onPick}
          />
          <Text style={{ color: theme.muted, fontSize: 12.5 }}>
            Có thể chọn xe ở mọi cơ sở để điều chuyển.
          </Text>
          <FormField label="Cơ sở hiện tại" value="" editable={false} />
          <ChoiceField label="Chuyển đến cơ sở *" value="" choices={[]} disabled onChange={() => {}} />
          <Text style={{ color: theme.muted, fontSize: 12.5, lineHeight: 18 }}>
            Xe đang Lưu kho: sau khi lưu sẽ sang Chờ luân chuyển tại cơ sở đích và đổi luôn chủ sở hữu; khi xe đến nơi bấm Nhận xe. Xe không ở Lưu kho (đang thuê, bảo dưỡng…): đổi kho và chủ sở hữu ngay, giữ nguyên trạng thái.
          </Text>
          <FormField label="Ngày giờ" value={dateTime(openedAt)} editable={false} />
          <FormField label="Người nhập" value={session?.user.name || '—'} editable={false} />
          <FormField label="Ghi chú" value={note} onChangeText={onChangeNote} maxLength={500} multiline />
        </Card>
      </KeyboardFormScrollView>
    </SafeAreaView>
  );
}

function ActiveTransferForm({
  id,
  fixed,
  initialSummary,
  eventId,
  initialStore,
  note,
  onChangeNote,
  onChangeVehicle,
}: {
  id: string;
  fixed: boolean;
  initialSummary: MobileFleetVehicle | null;
  eventId?: string;
  initialStore: string;
  note: string;
  onChangeNote: (value: string) => void;
  onChangeVehicle: (vehicle: MobileFleetVehicle) => void;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const reduced = useReducedMotion();
  const scroll = useRef<ScrollViewInstance>(null);

  const [openedAt] = useState(() => new Date().toISOString());
  const [selectedAction, setSelectedAction] = useState<MobileVehicleTransferAction | null>(
    eventId ? 'receive' : null,
  );
  const [destinationId, setDestinationId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [resolving, setResolving] = useState<TransferPending | null>(null);

  const alive = useRef(true);
  const running = useRef(false);
  const abort = useRef<AbortController | null>(null);

  const write = useVehicleTransferWrite(id, Boolean(destinationId) || Boolean(note.trim()));

  const query = useQuery({
    queryKey: [
      'vehicle-transfer-preparation',
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      id,
    ],
    queryFn: ({ signal }) => api!.vehicleTransferPreparation(id, signal),
    enabled: write.checked && !write.pending.length,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const data = query.data;
  const vehicle = data?.vehicle;
  const currentStatus = vehicle?.status ?? initialSummary?.status ?? '';

  const availableActions = (data?.actions ?? []).filter(
    (gate) => !eventId || gate.action === 'receive' || gate.action === 'reject',
  );
  const defaultAction: MobileVehicleTransferAction = (() => {
    if (eventId) {
      const receiveGate = availableActions.find((g) => g.action === 'receive' && g.available);
      if (receiveGate) return 'receive';
      const firstAvail = availableActions.find((g) => g.available);
      return firstAvail?.action ?? 'receive';
    }
    if (currentStatus === 'in_transit') {
      const transit = availableActions.find(
        (g) => g.action !== 'transfer' && g.available,
      );
      if (transit) return transit.action;
    }
    return 'transfer';
  })();
  const action: MobileVehicleTransferAction = selectedAction ?? defaultAction;
  const activeGate = data?.actions.find((g) => g.action === action);

  const destinationsQuery = useQuery({
    queryKey: [
      'transfer-destinations-all',
      session?.user.id,
      session?.user.storeId,
      session?.user.allStores,
      id,
      vehicle?.revision,
    ],
    queryFn: async ({ signal }) => {
      const all: MobileTransferStore[] = [];
      for (let page = 1; page <= 6; page++) {
        const res = await api!.transferDestinations(id, vehicle!.revision, '', page, signal);
        all.push(...res.rows);
        if (!res.hasMore) break;
      }
      return all;
    },
    enabled:
      write.checked &&
      !write.pending.length &&
      action === 'transfer' &&
      Boolean(vehicle?.revision),
    staleTime: 30_000,
  });

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
    };
  }, []);

  const locked = submitting || write.busy || !write.checked || write.pending.length > 0;
  const destinationList = destinationsQuery.data ?? [];
  const chosenDestination =
    destinationList.find((row) => String(row.id) === destinationId) ?? null;

  const matchingNotice =
    !eventId ||
    (Boolean(data?.transfer) && String(data?.transfer?.id) === eventId && Boolean(data?.transfer?.receivable));

  const submitBlockReason =
    !matchingNotice
      ? 'Lượt điều chuyển này không còn chờ nhận. Quay lại phiếu để xem trạng thái hiện tại.'
      : activeGate && !activeGate.available
        ? activeGate.blockedReason || 'Thao tác không còn khả dụng.'
        : null;

  const vehicleDisplay = vehicle
    ? `${vehicle.license || `#${id}`} — ${vehicle.name || ''}`.replace(/ — $/, '')
    : initialSummary
      ? `${initialSummary.license || `#${id}`} — ${initialSummary.name || ''}`.replace(/ — $/, '')
      : `Xe #${id}`;
  const currentStoreName = vehicle?.storeName ?? initialSummary?.storeName ?? '';
  const hasLinkedRental =
    currentStatus === 'using' ||
    (initialSummary ? !initialSummary.available && currentStatus === 'ready' : false);

  async function handleSubmit() {
    if (!api || !data || locked || running.current) return;
    setError('');
    Keyboard.dismiss();
    if (submitBlockReason) {
      setError(submitBlockReason);
      return;
    }
    if (action === 'transfer' && !chosenDestination) {
      setError('Chọn cơ sở chuyển đến.');
      return;
    }
    try {
      const body = vehicleTransferInput(data, action, chosenDestination, note);
      running.current = true;
      setSubmitting(true);
      abort.current = new AbortController();
      const review = await api.vehicleTransferPreview(id, body, abort.current.signal);
      if (!alive.current) return;
      await write.submit({ ...body, review_snapshot: review.snapshot });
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

  const title = transferLabels[action];
  const submitLabel =
    action === 'receive'
      ? 'Xác nhận đã nhận xe'
      : action === 'reject'
        ? 'Xác nhận từ chối điều chuyển'
        : action === 'cancel'
          ? 'Xác nhận huỷ điều chuyển'
          : 'Chuyển xe';

  const transitModeChoices = availableActions
    .filter((g) => g.action !== 'transfer' && g.available)
    .map((g) => ({ value: g.action, label: transferLabels[g.action] }));

  const overlays = (
    <>
      {write.exit && (
        <ConfirmEdit
          title={write.busy ? 'Đang ghi thao tác kho' : 'Rời bước điều chuyển?'}
          busy={write.busy}
          message={
            write.busy
              ? 'Chờ máy chủ xác nhận kết quả.'
              : 'Nội dung chưa gửi sẽ mất. Mã đã gửi vẫn được giữ để đối chiếu.'
          }
          confirmLabel="Rời bước điều chuyển"
          onCancel={write.dismissExit}
          onConfirm={write.leave}
        />
      )}
      {resolving && (
        <ConfirmEdit
          title="Đối chiếu thao tác kho?"
          message="Nếu đã ghi, mở phiếu gốc. Nếu chưa ghi, máy chủ khóa mã cũ và chặn yêu cầu đến muộn."
          confirmLabel="Đối chiếu với máy chủ"
          onCancel={() => setResolving(null)}
          onConfirm={() => {
            const entry = resolving;
            setResolving(null);
            void write.resolve(entry);
          }}
        />
      )}
    </>
  );

  if (write.pending.length) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
        <Stack.Screen options={{ title }} />
        <KeyboardFormScrollView contentContainerStyle={{ padding: 16, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}>
          <Card style={{ gap: 14 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 19, fontWeight: '800' }}>
              Thao tác kho đang chờ đối chiếu
            </Text>
            <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 21 }}>
              Đối chiếu các mã của xe này trước thao tác mới. Nội dung đang nhập được giữ trong màn hình.
            </Text>
            {!!write.error && <InlineError message={write.error} />}
            {write.pending.map((entry) => (
              <Card key={entry.key} style={{ gap: 10 }}>
                <Text style={{ color: theme.text, fontSize: 16, fontWeight: '700' }}>
                  {transferLabels[entry.action]}
                </Text>
                <Button
                  label={`Đối chiếu ${transferLabels[entry.action].toLowerCase()}`}
                  loading={write.busy}
                  onPress={() => setResolving(entry)}
                />
                <Button
                  label={`Mở phiếu ${transferLabels[entry.action].toLowerCase()}`}
                  secondary
                  disabled={write.busy}
                  onPress={() => write.openReceipt(entry.action)}
                />
              </Card>
            ))}
          </Card>
        </KeyboardFormScrollView>
        {overlays}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title }} />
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
              <Text style={{ color: submitBlockReason ? theme.danger : theme.muted, fontSize: 12, lineHeight: 17 }}>
                {submitBlockReason || 'Ngày giờ và người nhập được ghi tự động khi lưu.'}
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
                    void query.refetch();
                    void destinationsQuery.refetch();
                  }}
                />
                <Button
                  size="sm"
                  secondary
                  label={action === 'cancel' ? 'Quay lại' : 'Hủy'}
                  disabled={locked}
                  onPress={() => router.back()}
                />
                <Button
                  size="sm"
                  equalWidth
                  danger={action === 'reject' || action === 'cancel'}
                  icon={<Check size={15} color={theme.primaryText} />}
                  label={submitLabel}
                  loading={submitting || write.busy}
                  disabled={
                    locked ||
                    query.isPending ||
                    query.isError ||
                    Boolean(submitBlockReason) ||
                    (action === 'transfer' && !destinationId)
                  }
                  onPress={() => {
                    void handleSubmit();
                  }}
                />
              </View>
            </View>
          </View>
        }
      >
        <View style={{ gap: 2 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>
            {title}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 13 }}>{vehicleDisplay}</Text>
        </View>

        {!write.checked && (
          <Button
            size="sm"
            secondary
            label="Kiểm tra thao tác trên thiết bị"
            loading={write.checking}
            onPress={() => {
              void write.checkPending();
            }}
          />
        )}
        {!!(error || write.error) && <InlineError message={error || write.error} />}
        {query.isError && <InlineError message={(query.error as Error).message} />}
        {!!write.notice && (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.text, fontSize: 13.5, lineHeight: 20 }}>
            {write.notice}
          </Text>
        )}

        {transitModeChoices.length > 1 && (
          <SegmentedBar
            value={action}
            options={transitModeChoices}
            onChange={(val) => {
              setSelectedAction(val as MobileVehicleTransferAction);
              setError('');
            }}
          />
        )}

        <Card style={{ gap: 14 }}>
          <VehicleSearchPicker
            label="Xe *"
            value={id}
            selectedLabel={vehicleDisplay}
            disabled={locked || fixed}
            initialStore={initialStore}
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
            {action === 'transfer' && (
              <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                Có thể chọn xe ở mọi cơ sở để điều chuyển.
              </Text>
            )}
            {submitBlockReason && <InlineError message={submitBlockReason} />}
            {hasLinkedRental && (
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

          {action === 'receive' || action === 'reject' || action === 'cancel' ? (
            <>
              {!!data?.transfer && (
                <View style={{ padding: 10, borderRadius: 10, backgroundColor: theme.tint, borderWidth: 1, borderColor: theme.primary }}>
                  <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '700' }}>
                    Tuyến điều chuyển: {data.transfer.fromStoreName || 'Chưa rõ CS đi'} → {data.transfer.toStoreName || currentStoreName || 'Chưa rõ CS đến'}
                  </Text>
                </View>
              )}
              <FormField
                label="Cơ sở chuyển đi"
                value={data?.transfer?.fromStoreName || ''}
                editable={false}
              />
              <FormField
                label="Cơ sở nhận xe"
                value={data?.transfer?.toStoreName || currentStoreName}
                editable={false}
              />
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                {action === 'cancel'
                  ? `Xác nhận huỷ lượt chuyển xe ${vehicle?.license || ''}? Xe sẽ về Lưu kho tại ${data?.transfer?.fromStoreName || 'cơ sở chuyển đi'}. Chỉ người tạo lệnh được huỷ khi bên nhận chưa xác nhận. Lệnh gốc và lịch sử huỷ được giữ lại.`
                  : action === 'reject'
                    ? 'Từ chối khi cơ sở đích không nhận xe. Xe về Lưu kho tại cơ sở chuyển đi và lần điều chuyển được đóng. Có thể thêm lý do từ chối bên dưới.'
                    : 'Chỉ xác nhận khi xe đã đến cơ sở nhận. Xe chuyển từ Chờ luân chuyển sang Lưu kho; sau đó có thể chọn nhiều ảnh nhận xe. Ngày giờ và người nhận được lưu trong Lịch sử.'}
              </Text>
            </>
          ) : (
            <>
              <FormField label="Cơ sở hiện tại" value={currentStoreName} editable={false} />
              <ChoiceField
                label="Chuyển đến cơ sở *"
                value={destinationId}
                choices={destinationList.map((store) => ({
                  value: String(store.id),
                  label: store.name,
                }))}
                searchable
                disabled={locked || destinationsQuery.isPending}
                onChange={(val) => {
                  setDestinationId(val);
                  setError('');
                }}
              />
              {destinationsQuery.isError && (
                <InlineError message={(destinationsQuery.error as Error).message} />
              )}
              <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                {currentStatus === 'ready'
                  ? 'Xe đang Lưu kho: sau khi lưu sẽ sang Chờ luân chuyển tại cơ sở đích và đổi luôn chủ sở hữu; khi xe đến nơi bấm Nhận xe. Có thể đính ảnh chuyển xe.'
                  : 'Xe không ở Lưu kho (đang thuê, bảo dưỡng…): đổi kho và chủ sở hữu ngay, giữ nguyên trạng thái. Hợp đồng mở không chặn điều chuyển.'}
              </Text>
            </>
          )}

          <FormField label="Ngày giờ" value={dateTime(openedAt)} editable={false} />
          <FormField label="Người nhập" value={session?.user.name || '—'} editable={false} />
          <FormField
            label="Ghi chú"
            value={note}
            onChangeText={onChangeNote}
            maxLength={500}
            multiline
            editable={!locked}
          />
        </Card>
      </KeyboardFormScrollView>
      {overlays}
    </SafeAreaView>
  );
}
