import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router } from 'expo-router';
import * as Linking from 'expo-linking';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  type RecordingOptions,
} from 'expo-audio';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  Mic,
  PhoneCall,
  ShieldAlert,
  Sparkles,
  Square,
  UsersRound,
} from 'lucide-react-native';
import {
  CALL_QUEUE_TABS,
  DUE_CALL_OUTCOMES,
  HANDLING_STATUSES,
  WINBACK_OUTCOMES,
  WINBACK_RENTAL_TYPES,
  formatOutcomeLabel,
  type CallQueueItem,
  type CallQueueTab,
  type CallVoiceNoteDraft,
  type DueHandlingStatus,
  type WinbackPreviewResult,
  type WinbackRentalType,
} from '../../../shared/call-queue';
import { canWorkCallQueue } from '../../../shared/access-permissions';
import { Button, Card, InfoBanner, InlineError, StateView } from '@/components/ui';
import { haptics } from '@/lib/haptics';
import { useGlobalBranch } from '@/providers/branch';
import { useSession } from '@/providers/session';
import { useWorkspace } from '@/hooks/use-workspace';
import { dateTime, useTheme } from '@/theme';

const VOICE_RECORDING_OPTIONS: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
};

function plusHoursIso(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function tomorrowMorningIso(): string {
  const vn = new Date(Date.now() + 7 * 60 * 60 * 1000 + 24 * 60 * 60 * 1000);
  const yyyy = vn.getUTCFullYear();
  const mm = String(vn.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vn.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T09:00:00+07:00`;
}

function formatDateVi(iso: string | null): string {
  if (!iso) return 'Chưa có';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
}

function formatMoneyVi(amount: number | null): string {
  if (amount == null) return 'Chưa đối chiếu';
  return `${amount.toLocaleString('vi-VN')} đ`;
}

export default function CallQueueScreen() {
  const theme = useTheme();
  const cache = useQueryClient();
  const { api, session } = useSession();
  const workspace = useWorkspace();
  const { selectedStore } = useGlobalBranch(
    session?.user.storeId ? String(session.user.storeId) : 'all',
  );

  const allowed = Boolean(api && session?.user && canWorkCallQueue(session.user));
  const [mode, setMode] = useState<'sale' | 'manage'>('sale');
  const [tab, setTab] = useState<CallQueueTab | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Dial & outcome state keyed to current customer (avoids useEffect setState)
  type CallFormDraft = {
    key: string;
    activeDialId: number | null;
    returnedNotice: boolean;
    outcome: string;
    handlingStatus: DueHandlingStatus;
    promisedDate: string;
    nextCallAt: string | null;
    customerCondition: string;
    note: string;
    aiDraft: CallVoiceNoteDraft | null;
    actionError: string;
    actionNotice: string;
  };
  const [dialBusy, setDialBusy] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [formState, setFormState] = useState<CallFormDraft | null>(null);

  // Voice note recording with expo-audio -> Gemini 3.5 Flash-Lite
  const recorder = useAudioRecorder(VOICE_RECORDING_OPTIONS);
  const [recording, setRecording] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const awaitingReturnRef = useRef(false);

  // Manager create campaign state
  const [campName, setCampName] = useState('');
  const [campRentalType, setCampRentalType] = useState<WinbackRentalType>('traditional');
  const [campMinDays, setCampMinDays] = useState('30');
  const [campPerStaff, setCampPerStaff] = useState('100');
  const [selectedStaffIds, setSelectedStaffIds] = useState<number[]>([]);
  const [preview, setPreview] = useState<WinbackPreviewResult | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [managerError, setManagerError] = useState('');
  const [managerNotice, setManagerNotice] = useState('');

  const queueQuery = useQuery({
    queryKey: ['call-queue', api?.origin, session?.user.id, selectedStore, tab || 'auto'],
    queryFn: ({ signal }) => api!.callQueueWorkspace({ tab, store: selectedStore }, signal),
    enabled: allowed && mode === 'sale',
    retry: false,
  });

  const managerQuery = useQuery({
    queryKey: ['call-queue-manager', api?.origin, session?.user.id, selectedStore],
    queryFn: ({ signal }) => api!.callManagerDashboard({ store: selectedStore }, signal),
    enabled: allowed && mode === 'manage',
    retry: false,
  });

  const data = queueQuery.data;
  const activeTab: CallQueueTab = tab ?? data?.tab ?? 'winback';

  const currentItem: CallQueueItem | null = useMemo(() => {
    if (!data) return null;
    if (selectedId) {
      const found = data.queue.find((item) => item.id === selectedId);
      if (found) return found;
    }
    return data.current ?? data.queue[0] ?? null;
  }, [data, selectedId]);

  const currentKey = currentItem ? `${currentItem.target_kind}:${currentItem.id}` : '';
  const defaultForm: CallFormDraft = useMemo(
    () => ({
      key: currentKey,
      activeDialId: null,
      returnedNotice: false,
      outcome:
        currentItem?.target_kind === 'due'
          ? currentItem.contact_status === 'uncontacted'
            ? 'promised'
            : currentItem.contact_status
          : '',
      handlingStatus: currentItem?.target_kind === 'due' ? currentItem.handling_status : 'branch',
      promisedDate: '',
      nextCallAt: null,
      customerCondition: currentItem?.target_kind === 'due' ? currentItem.customer_condition || '' : '',
      note: '',
      aiDraft: null,
      actionError: '',
      actionNotice: '',
    }),
    [currentKey, currentItem],
  );
  const draft: CallFormDraft = formState && formState.key === currentKey ? formState : defaultForm;
  const patchForm = useCallback(
    (patch: Partial<CallFormDraft>) => {
      setFormState((prev) => ({
        ...(prev && prev.key === currentKey ? prev : defaultForm),
        ...patch,
        key: currentKey,
      }));
    },
    [currentKey, defaultForm],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && awaitingReturnRef.current) {
        awaitingReturnRef.current = false;
        setFormState((prev) => (prev ? { ...prev, returnedNotice: true } : prev));
        haptics.selection();
      }
    });
    return () => sub.remove();
  }, []);

  const reloadSale = useCallback(() => {
    void queueQuery.refetch();
  }, [queueQuery]);

  async function handleDial(item: CallQueueItem) {
    if (!api || dialBusy) return;
    setDialBusy(true);
    patchForm({ actionError: '', actionNotice: '' });
    try {
      const dial = await api.dialCallTarget({
        target_kind: item.target_kind,
        target_id: item.id,
        device_info: `${Platform.OS}-mobile`,
      });
      patchForm({ activeDialId: dial.dial_id });
      awaitingReturnRef.current = true;
      haptics.light();
      // Launch native phone dialer without ever storing raw phone in state or SQLite
      await Linking.openURL(`tel:${dial.phone}`);
    } catch (cause) {
      awaitingReturnRef.current = false;
      haptics.error();
      patchForm({ actionError: (cause as Error).message || 'Không mở được cuộc gọi.' });
    } finally {
      setDialBusy(false);
    }
  }

  async function toggleVoiceNote() {
    if (!api || !currentItem || voiceBusy) return;
    patchForm({ actionError: '' });

    if (recording) {
      setRecording(false);
      setVoiceBusy(true);
      try {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) throw new Error('Không lấy được tệp ghi âm. Vui lòng thử lại.');

        const formData = new FormData();
        if (Platform.OS === 'web') {
          const blob = await (await fetch(uri)).blob();
          formData.append('audio', blob, 'voice-note.webm');
          formData.append('mime_type', blob.type || 'audio/webm');
        } else {
          formData.append('audio', {
            uri,
            name: 'voice-note.m4a',
            type: 'audio/mp4',
          } as unknown as Blob);
          formData.append('mime_type', 'audio/mp4');
        }
        formData.append('target_kind', currentItem.target_kind);
        formData.append('customer_name', currentItem.customer_name);
        formData.append('contract_code', currentItem.contract_code);
        if (currentItem.due_amount != null) {
          formData.append('due_amount', String(currentItem.due_amount));
        }

        const aiResult = await api.callVoiceNote(formData);
        patchForm({
          aiDraft: aiResult,
          outcome: aiResult.outcome_status,
          ...(currentItem.target_kind === 'due'
            ? {
                handlingStatus: aiResult.handling_status,
                ...(aiResult.promised_date ? { promisedDate: aiResult.promised_date } : {}),
                ...(aiResult.customer_condition ? { customerCondition: aiResult.customer_condition } : {}),
              }
            : {}),
          ...(aiResult.next_call_date
            ? { nextCallAt: `${aiResult.next_call_date}T${aiResult.next_call_time || '09:00'}:00+07:00` }
            : {}),
          ...(aiResult.note ? { note: aiResult.note } : {}),
          actionNotice: 'Đã điền sẵn kết quả từ giọng nói. Kiểm tra nhanh rồi bấm Lưu.',
        });
        haptics.success();
      } catch (cause) {
        haptics.error();
        patchForm({ actionError: (cause as Error).message || 'AI chưa xử lý được ghi chú giọng nói.' });
      } finally {
        setVoiceBusy(false);
      }
      return;
    }

    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        patchForm({ actionError: 'Cần cấp quyền Micro để dùng tính năng đọc giọng nói AI điền form.' });
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      haptics.light();
      setRecording(true);
      patchForm({ actionNotice: 'Đang nghe… Đọc ngắn gọn kết quả cuộc gọi rồi bấm Dừng đọc.' });
    } catch (cause) {
      patchForm({ actionError: (cause as Error).message || 'Không khởi động được micro.' });
    }
  }

  async function handleSaveResult() {
    if (!api || !currentItem || saveBusy) return;
    if (!draft.outcome) {
      patchForm({ actionError: 'Chọn kết quả cuộc gọi trước khi lưu.' });
      return;
    }
    setSaveBusy(true);
    patchForm({ actionError: '' });
    try {
      await api.saveCallResult({
        target_kind: currentItem.target_kind,
        target_id: currentItem.id,
        dial_id: draft.activeDialId,
        outcome_status: draft.outcome,
        handling_status: draft.handlingStatus,
        customer_condition: draft.customerCondition,
        promised_date: draft.promisedDate.trim() || null,
        next_call_at: draft.nextCallAt,
        note: draft.note,
        followup_revision: currentItem.followup_revision,
        ai_summary: draft.aiDraft?.summary ?? null,
        ai_suggested_json: draft.aiDraft ? (draft.aiDraft as unknown as Record<string, unknown>) : null,
      });
      haptics.success();
      setSelectedId(null);
      setFormState(null);
      void cache.invalidateQueries({ queryKey: ['call-queue'] });
      void cache.invalidateQueries({ queryKey: ['collection-report'] });
      await queueQuery.refetch();
    } catch (cause) {
      haptics.error();
      patchForm({ actionError: (cause as Error).message || 'Không lưu được kết quả cuộc gọi.' });
    } finally {
      setSaveBusy(false);
    }
  }

  async function handlePreviewWinback() {
    if (!api || previewBusy) return;
    setPreviewBusy(true);
    setManagerError('');
    try {
      const res = await api.previewWinbackCandidates({
        store_id: selectedStore !== 'all' ? Number(selectedStore) : null,
        rental_type: campRentalType,
        min_days_since_return: Number(campMinDays || 30),
      });
      setPreview(res);
    } catch (cause) {
      setManagerError((cause as Error).message);
    } finally {
      setPreviewBusy(false);
    }
  }

  async function handleCreateCampaign() {
    if (!api || createBusy) return;
    if (!campName.trim()) {
      setManagerError('Nhập tên đợt gọi chăm khách cũ.');
      return;
    }
    if (!selectedStaffIds.length) {
      setManagerError('Chọn ít nhất 1 nhân viên sale để giao danh sách.');
      return;
    }
    setCreateBusy(true);
    setManagerError('');
    setManagerNotice('');
    try {
      const res = await api.callManagerAction({
        action: 'create_campaign',
        name: campName.trim(),
        staff_ids: selectedStaffIds,
        per_staff_limit: Number(campPerStaff || 100),
        store_id: selectedStore !== 'all' ? Number(selectedStore) : null,
        rental_type: campRentalType,
        min_days_since_return: Number(campMinDays || 30),
      });
      haptics.success();
      setCampName('');
      setPreview(null);
      setManagerNotice(`Đã chia ${String(res.assigned_count || 0)} khách cũ cho ${selectedStaffIds.length} sale.`);
      await managerQuery.refetch();
      void cache.invalidateQueries({ queryKey: ['call-queue'] });
    } catch (cause) {
      haptics.error();
      setManagerError((cause as Error).message);
    } finally {
      setCreateBusy(false);
    }
  }

  if (!allowed) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
        <Stack.Screen options={{ title: 'Gọi khách hàng' }} />
        <StateView title="Chưa có quyền gọi khách hàng" message="Liên hệ quản trị viên để được cấp quyền gọi khách." />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title: activeTab === 'due' ? 'Call đến hạn' : 'Chăm khách cũ' }} />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            refreshing={mode === 'manage' ? managerQuery.isRefetching : queueQuery.isRefetching}
            onRefresh={() => (mode === 'manage' ? void managerQuery.refetch() : reloadSale())}
            tintColor={theme.primary}
          />
        }
      >
        {/* Hero Header Banner matching prototype identity */}
        <View style={styles.hero}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={styles.heroTitle}>HIMOTO · {activeTab === 'due' ? 'Call đến hạn' : 'Chăm khách cũ'}</Text>
              <Text style={styles.heroSubtitle}>
                {data?.restricted_role
                  ? 'Telesale bảo mật · Chỉ hiện khách được giao'
                  : workspace.data?.stores.find((s) => String(s.id) === selectedStore)?.name || 'Toàn hệ thống'}
              </Text>
            </View>
          </View>
          <View style={styles.heroButtons}>
            <Pressable
              onPress={() => setMode('sale')}
              style={[styles.heroPill, mode === 'sale' && styles.heroPillActive]}
            >
              <PhoneCall size={14} color={mode === 'sale' ? '#B91C1C' : '#FFFFFF'} />
              <Text style={[styles.heroPillText, mode === 'sale' && styles.heroPillTextActive]}>
                Màn hình sale
              </Text>
            </Pressable>
            {data?.can_manage && (
              <Pressable
                onPress={() => setMode('manage')}
                style={[styles.heroPill, mode === 'manage' && styles.heroPillActive]}
              >
                <UsersRound size={14} color={mode === 'manage' ? '#B91C1C' : '#FFFFFF'} />
                <Text style={[styles.heroPillText, mode === 'manage' && styles.heroPillTextActive]}>
                  Màn hình quản lý
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        {mode === 'sale' ? (
          <>
            {/* Tab Switcher: Chăm khách cũ | Call đến hạn */}
            {data && data.available_tabs.length > 1 && (
              <View style={styles.tabRow}>
                {data.available_tabs.map((itemTab) => {
                  const selected = activeTab === itemTab;
                  return (
                    <Pressable
                      key={itemTab}
                      onPress={() => {
                        haptics.selection();
                        setTab(itemTab);
                        setSelectedId(null);
                      }}
                      style={[
                        styles.tabChip,
                        {
                          backgroundColor: selected ? '#FEF2F2' : theme.surface,
                          borderColor: selected ? '#DC2626' : theme.border,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          fontWeight: '700',
                          fontSize: 14,
                          color: selected ? '#B91C1C' : theme.text,
                        }}
                      >
                        {CALL_QUEUE_TABS[itemTab]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            )}

            {(queueQuery.isPending && !data) || (queueQuery.isFetching && !!tab && data?.tab !== tab) ? (
              <StateView title={`Đang tải danh sách ${CALL_QUEUE_TABS[activeTab]}`} loading />
            ) : queueQuery.isError ? (
              <StateView
                title="Chưa tải được danh sách gọi"
                message={queueQuery.error.message}
                retry={reloadSale}
              />
            ) : data ? (
              <>
                {/* 4 KPI Cards (2x2 Grid) */}
                <View style={styles.kpiGrid}>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: theme.text }]}>{data.stats.assigned}</Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>
                      {activeTab === 'due' ? 'HĐ đến hạn' : 'Khách được giao'}
                    </Text>
                  </View>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: theme.text }]}>{data.stats.pending}</Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>Chưa gọi</Text>
                  </View>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: theme.text }]}>{data.stats.called_today}</Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>Đã gọi hôm nay</Text>
                  </View>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: '#15803D' }]}>{data.stats.positive}</Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>
                      {activeTab === 'due' ? 'Đã hẹn đóng' : 'Đồng ý'}
                    </Text>
                  </View>
                </View>

                {/* Focus Customer Card */}
                {!currentItem ? (
                  <Card style={{ gap: 8 }}>
                    <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>
                      Hết khách cần gọi trong danh sách này
                    </Text>
                    <Text style={{ color: theme.muted, fontSize: 14, lineHeight: 20 }}>
                      {activeTab === 'winback'
                        ? 'Liên hệ quản lý để chia thêm khách cũ, hoặc chuyển sang tab Call đến hạn.'
                        : 'Không còn hợp đồng đến hạn/quá hạn nào đang chờ gọi.'}
                    </Text>
                  </Card>
                ) : (
                  <Card style={{ gap: 12, borderColor: '#FCA5A5', borderWidth: 1.5 }}>
                    <View style={styles.rowBetween}>
                      <View style={{ flex: 1, gap: 3 }}>
                        <Text style={{ color: theme.text, fontSize: 20, fontWeight: '800' }}>
                          {currentItem.customer_name}
                        </Text>
                        <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 19 }}>
                          {currentItem.target_kind === 'due'
                            ? `${currentItem.contract_code}${currentItem.vehicle_plate ? ` · ${currentItem.vehicle_plate}` : ''}${currentItem.overdue_days > 0 ? ` · Quá hạn ${currentItem.overdue_days} ngày` : ' · Đến hạn'}\nCần đóng: ${formatMoneyVi(currentItem.due_amount)}`
                            : `${currentItem.rental_type_label}${currentItem.last_rental_at ? ` · lần thuê gần nhất ${formatDateVi(currentItem.last_rental_at)}` : ''}${currentItem.store_name ? ` · ${currentItem.store_name}` : ''}`}
                        </Text>
                      </View>
                      <View style={styles.statusPill}>
                        <Text style={styles.statusPillText}>{formatOutcomeLabel(currentItem.queue_status)}</Text>
                      </View>
                    </View>

                    {currentItem.next_call_at && (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <CalendarClock size={15} color="#B45309" />
                        <Text style={{ color: '#B45309', fontSize: 13, fontWeight: '700' }}>
                          Hẹn gọi lại: {dateTime(currentItem.next_call_at)}
                        </Text>
                      </View>
                    )}

                    {currentItem.locked_by_other && (
                      <InfoBanner tone="warning" message={`Hợp đồng đang do ${currentItem.locked_by_name} gọi.`} />
                    )}

                    {/* Masked Phone Display */}
                    <Text style={[styles.maskedPhone, { color: theme.text }]}>{currentItem.phone_masked}</Text>

                    {!!currentItem.last_note && (
                      <View style={{ backgroundColor: theme.background, padding: 10, borderRadius: 10 }}>
                        <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: '700' }}>Ghi chú gần nhất</Text>
                        <Text style={{ color: theme.text, fontSize: 13.5, marginTop: 2 }}>{currentItem.last_note}</Text>
                      </View>
                    )}

                    {/* Primary Dial + AI Voice Note Buttons */}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                      <Pressable
                        disabled={dialBusy || currentItem.locked_by_other}
                        onPress={() => void handleDial(currentItem)}
                        style={({ pressed }) => [
                          styles.dialButton,
                          (dialBusy || currentItem.locked_by_other) && { opacity: 0.55 },
                          pressed && { opacity: 0.85 },
                        ]}
                      >
                        {dialBusy ? (
                          <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                          <PhoneCall size={18} color="#FFFFFF" />
                        )}
                        <Text style={styles.dialButtonText}>{dialBusy ? 'Đang mở…' : 'Gọi khách'}</Text>
                      </Pressable>

                      <Pressable
                        disabled={voiceBusy}
                        onPress={() => void toggleVoiceNote()}
                        style={({ pressed }) => [
                          styles.voiceButton,
                          recording && styles.voiceButtonRecording,
                          pressed && { opacity: 0.85 },
                        ]}
                      >
                        {voiceBusy ? (
                          <ActivityIndicator size="small" color="#1D4ED8" />
                        ) : recording ? (
                          <Square size={16} color="#FFFFFF" />
                        ) : (
                          <Mic size={17} color="#1D4ED8" />
                        )}
                        <Text style={[styles.voiceButtonText, recording && { color: '#FFFFFF' }]}>
                          {voiceBusy ? 'AI đang đọc…' : recording ? 'Dừng đọc' : 'Đọc AI điền form'}
                        </Text>
                      </Pressable>

                      {currentItem.target_kind === 'due' && currentItem.order_id && (
                        <Pressable
                          onPress={() =>
                            router.push({
                              pathname: '/contract/[id]',
                              params: { id: String(currentItem.order_id) },
                            })
                          }
                          style={[styles.secondaryBtn, { borderColor: theme.border, backgroundColor: theme.background }]}
                        >
                          <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>Xem HĐ</Text>
                        </Pressable>
                      )}
                    </View>

                    {draft.returnedNotice && (
                      <InfoBanner
                        tone="info"
                        message="Đã quay lại từ cuộc gọi — chọn kết quả bên dưới hoặc bấm 'Đọc AI điền form' cho nhanh."
                      />
                    )}
                    {!!draft.actionError && <InlineError message={draft.actionError} />}
                    {!!draft.actionNotice && <InfoBanner tone="success" message={draft.actionNotice} />}
                    {!!draft.aiDraft?.summary && (
                      <View style={styles.aiSummaryBox}>
                        <Sparkles size={16} color="#1D4ED8" />
                        <Text style={{ color: '#1E40AF', fontSize: 13.5, flex: 1, lineHeight: 19 }}>
                          <Text style={{ fontWeight: '800' }}>AI tóm tắt: </Text>
                          {draft.aiDraft.summary}
                        </Text>
                      </View>
                    )}

                    {/* 1-Tap Outcome Selector */}
                    <View style={{ gap: 8, paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.border }}>
                      <Text style={{ color: theme.text, fontSize: 14, fontWeight: '800' }}>Kết quả cuộc gọi</Text>
                      <View style={styles.chipWrap}>
                        {Object.entries(
                          currentItem.target_kind === 'due' ? DUE_CALL_OUTCOMES : WINBACK_OUTCOMES,
                        ).map(([key, label]) => {
                          const selected = draft.outcome === key;
                          return (
                            <Pressable
                              key={key}
                              onPress={() => {
                                haptics.selection();
                                patchForm({
                                  outcome: key,
                                  ...(key === 'callback' && !draft.nextCallAt ? { nextCallAt: plusHoursIso(2) } : {}),
                                });
                              }}
                              style={[
                                styles.outcomeChip,
                                {
                                  backgroundColor: selected ? '#C8102E' : theme.background,
                                  borderColor: selected ? '#C8102E' : theme.border,
                                },
                              ]}
                            >
                              <Text
                                style={{
                                  color: selected ? '#FFFFFF' : theme.text,
                                  fontSize: 13,
                                  fontWeight: '700',
                                }}
                              >
                                {label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>

                    {/* Due Handling + Promised Date */}
                    {currentItem.target_kind === 'due' && (
                      <View style={{ gap: 8 }}>
                        <Text style={{ color: theme.text, fontSize: 13, fontWeight: '700' }}>Hướng xử lý</Text>
                        <View style={styles.chipWrap}>
                          {Object.entries(HANDLING_STATUSES).map(([key, label]) => {
                            const selected = draft.handlingStatus === key;
                            return (
                              <Pressable
                                key={key}
                                onPress={() => patchForm({ handlingStatus: key as DueHandlingStatus })}
                                style={[
                                  styles.outcomeChip,
                                  {
                                    backgroundColor: selected ? '#0F172A' : theme.background,
                                    borderColor: selected ? '#0F172A' : theme.border,
                                  },
                                ]}
                              >
                                <Text
                                  style={{
                                    color: selected ? '#FFFFFF' : theme.text,
                                    fontSize: 12.5,
                                    fontWeight: '700',
                                  }}
                                >
                                  {label}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                        <TextInput
                          value={draft.promisedDate}
                          onChangeText={(value) => patchForm({ promisedDate: value })}
                          placeholder="Ngày hẹn thanh toán (YYYY-MM-DD, VD: 2026-12-05)"
                          placeholderTextColor={theme.muted}
                          style={[
                            styles.input,
                            { color: theme.text, borderColor: theme.border, backgroundColor: theme.background },
                          ]}
                        />
                        <TextInput
                          value={draft.customerCondition}
                          onChangeText={(value) => patchForm({ customerCondition: value })}
                          placeholder="Tình trạng khách (tối đa 300 ký tự)"
                          placeholderTextColor={theme.muted}
                          maxLength={300}
                          style={[
                            styles.input,
                            { color: theme.text, borderColor: theme.border, backgroundColor: theme.background },
                          ]}
                        />
                      </View>
                    )}

                    {/* Quick Callback Schedule Pills */}
                    <View style={{ gap: 6 }}>
                      <Text style={{ color: theme.text, fontSize: 13, fontWeight: '700' }}>
                        Hẹn gọi lại{draft.nextCallAt ? `: ${dateTime(draft.nextCallAt)}` : ' (tùy chọn)'}
                      </Text>
                      <View style={styles.chipWrap}>
                        <Pressable
                          onPress={() => patchForm({ nextCallAt: plusHoursIso(2) })}
                          style={[styles.outcomeChip, { borderColor: theme.border, backgroundColor: theme.background }]}
                        >
                          <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>+2 giờ</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => patchForm({ nextCallAt: tomorrowMorningIso() })}
                          style={[styles.outcomeChip, { borderColor: theme.border, backgroundColor: theme.background }]}
                        >
                          <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>9h ngày mai</Text>
                        </Pressable>
                        {draft.nextCallAt && (
                          <Pressable
                            onPress={() => patchForm({ nextCallAt: null })}
                            style={[styles.outcomeChip, { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2' }]}
                          >
                            <Text style={{ color: '#B91C1C', fontSize: 12.5, fontWeight: '700' }}>Xóa hẹn</Text>
                          </Pressable>
                        )}
                      </View>
                    </View>

                    {/* Note Input */}
                    <TextInput
                      value={draft.note}
                      onChangeText={(value) => patchForm({ note: value })}
                      multiline
                      maxLength={2000}
                      placeholder="Ghi chú nội dung cuộc gọi (hoặc bấm Đọc AI điền form)…"
                      placeholderTextColor={theme.muted}
                      style={[
                        styles.textarea,
                        { color: theme.text, borderColor: theme.border, backgroundColor: theme.background },
                      ]}
                    />

                    <Button
                      label="Lưu kết quả & Qua khách tiếp"
                      loading={saveBusy}
                      disabled={!draft.outcome || saveBusy}
                      onPress={() => void handleSaveResult()}
                    />
                  </Card>
                )}

                {/* Upcoming Queue List (Top 30) */}
                <View style={{ gap: 10 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>
                    Cần gọi tiếp ({data.queue.length}
                    {data.total_in_queue > data.queue.length ? ` / ${data.total_in_queue}` : ''})
                  </Text>
                  {data.queue.map((item) => {
                    const isCurrent = currentItem?.id === item.id;
                    return (
                      <Pressable
                        key={item.id}
                        onPress={() => {
                          haptics.selection();
                          setSelectedId(item.id);
                        }}
                        style={[
                          styles.queueItem,
                          {
                            backgroundColor: isCurrent ? '#FFF5F5' : theme.surface,
                            borderColor: isCurrent ? '#C8102E' : theme.border,
                            opacity: item.locked_by_other ? 0.65 : 1,
                          },
                        ]}
                      >
                        <View style={styles.rowBetween}>
                          <Text style={{ color: theme.text, fontSize: 15.5, fontWeight: '800', flex: 1 }}>
                            {item.customer_name}
                          </Text>
                          <Text style={{ color: isCurrent ? '#B91C1C' : theme.muted, fontSize: 12.5, fontWeight: '700' }}>
                            {item.locked_by_other
                              ? `${item.locked_by_name} đang gọi`
                              : formatOutcomeLabel(item.queue_status)}
                          </Text>
                        </View>
                        <Text style={{ color: theme.muted, fontSize: 13.5, marginTop: 4 }}>
                          {item.phone_masked}
                          {item.target_kind === 'due'
                            ? ` · ${item.contract_code}${item.overdue_days > 0 ? ` · Quá hạn ${item.overdue_days} ngày` : ' · Đến hạn'}`
                            : ` · ${item.rental_type_label}`}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </>
            ) : null}
          </>
        ) : (
          /* Manager Mode on Mobile */
          <>
            {managerQuery.isPending && !managerQuery.data ? (
              <StateView title="Đang tải màn hình quản lý" loading />
            ) : managerQuery.isError ? (
              <StateView
                title="Không tải được dữ liệu quản lý"
                message={managerQuery.error.message}
                retry={() => void managerQuery.refetch()}
              />
            ) : managerQuery.data ? (
              <>
                {!!managerError && <InlineError message={managerError} />}
                {!!managerNotice && <InfoBanner tone="success" message={managerNotice} />}

                {managerQuery.data.audit_alerts.length > 0 && (
                  <Card style={{ gap: 8, backgroundColor: '#FFFBEB', borderColor: '#FCD34D', borderWidth: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <ShieldAlert size={18} color="#B45309" />
                      <Text style={{ color: '#92400E', fontWeight: '800', fontSize: 15 }}>
                        Cảnh báo mở số bất thường ({managerQuery.data.audit_alerts.length})
                      </Text>
                    </View>
                    {managerQuery.data.audit_alerts.map((alert) => (
                      <Text key={alert.staff_id} style={{ color: '#92400E', fontSize: 13.5 }}>
                        • {alert.staff_name}: {alert.reason}
                      </Text>
                    ))}
                  </Card>
                )}

                <Card style={{ gap: 12 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>
                    Tạo đợt Chăm khách cũ & Chia Sale
                  </Text>
                  <TextInput
                    value={campName}
                    onChangeText={setCampName}
                    placeholder="Tên đợt gọi (VD: Chăm khách cũ tháng 12)"
                    placeholderTextColor={theme.muted}
                    style={[
                      styles.input,
                      { color: theme.text, borderColor: theme.border, backgroundColor: theme.background },
                    ]}
                  />
                  <View style={styles.chipWrap}>
                    {Object.entries(WINBACK_RENTAL_TYPES).map(([k, label]) => (
                      <Pressable
                        key={k}
                        onPress={() => setCampRentalType(k as WinbackRentalType)}
                        style={[
                          styles.outcomeChip,
                          {
                            backgroundColor: campRentalType === k ? '#C8102E' : theme.background,
                            borderColor: campRentalType === k ? '#C8102E' : theme.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            color: campRentalType === k ? '#FFFFFF' : theme.text,
                            fontSize: 12.5,
                            fontWeight: '700',
                          }}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: '700' }}>Trả xe tối thiểu (ngày)</Text>
                      <TextInput
                        value={campMinDays}
                        onChangeText={setCampMinDays}
                        keyboardType="number-pad"
                        style={[
                          styles.input,
                          { color: theme.text, borderColor: theme.border, backgroundColor: theme.background },
                        ]}
                      />
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: theme.muted, fontSize: 12.5, fontWeight: '700' }}>Số khách / 1 sale</Text>
                      <TextInput
                        value={campPerStaff}
                        onChangeText={setCampPerStaff}
                        keyboardType="number-pad"
                        style={[
                          styles.input,
                          { color: theme.text, borderColor: theme.border, backgroundColor: theme.background },
                        ]}
                      />
                    </View>
                  </View>

                  <Button
                    secondary
                    size="sm"
                    loading={previewBusy}
                    label="Kiểm tra nguồn khách phù hợp"
                    onPress={() => void handlePreviewWinback()}
                  />

                  {preview && (
                    <Text style={{ color: theme.text, fontSize: 13.5 }}>
                      Có <Text style={{ fontWeight: '800' }}>{preview.eligible_count}</Text> khách cũ sạch sẵn sàng chia.
                    </Text>
                  )}

                  <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
                    Chọn Sale nhận danh sách ({selectedStaffIds.length})
                  </Text>
                  <View style={styles.chipWrap}>
                    {managerQuery.data.staff_options.slice(0, 24).map((s) => {
                      const picked = selectedStaffIds.includes(s.id);
                      return (
                        <Pressable
                          key={s.id}
                          onPress={() =>
                            setSelectedStaffIds((prev) =>
                              picked ? prev.filter((id) => id !== s.id) : [...prev, s.id],
                            )
                          }
                          style={[
                            styles.outcomeChip,
                            {
                              backgroundColor: picked ? '#C8102E' : theme.background,
                              borderColor: picked ? '#C8102E' : theme.border,
                            },
                          ]}
                        >
                          <Text style={{ color: picked ? '#FFFFFF' : theme.text, fontSize: 12.5, fontWeight: '700' }}>
                            {s.name}
                            {s.access_role === 'telesale_queue' ? ' ★' : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <Button
                    label="Tạo đợt gọi & Chia danh sách"
                    loading={createBusy}
                    onPress={() => void handleCreateCampaign()}
                  />
                </Card>

                <Card style={{ gap: 10 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>Tiến độ theo Sale</Text>
                  {managerQuery.data.staff_stats.length === 0 ? (
                    <Text style={{ color: theme.muted, fontSize: 14 }}>Chưa có dữ liệu gọi khách.</Text>
                  ) : (
                    managerQuery.data.staff_stats.map((s) => (
                      <View
                        key={s.staff_id}
                        style={{
                          paddingVertical: 10,
                          borderBottomWidth: 1,
                          borderBottomColor: theme.border,
                          gap: 3,
                        }}
                      >
                        <View style={styles.rowBetween}>
                          <Text style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>{s.staff_name}</Text>
                          <Text style={{ color: '#15803D', fontSize: 13, fontWeight: '700' }}>
                            Đồng ý: {s.agreed}
                          </Text>
                        </View>
                        <Text style={{ color: theme.muted, fontSize: 13 }}>
                          Giao {s.assigned} · Còn {s.pending} · Hôm nay gọi {s.called_today} · Mở số {s.dials_today}
                        </Text>
                      </View>
                    ))
                  )}
                </Card>

                <Card style={{ gap: 10 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>Nhật ký cuộc gọi gần nhất</Text>
                  {managerQuery.data.recent_logs.slice(0, 15).map((log) => (
                    <View
                      key={log.id}
                      style={{
                        paddingVertical: 8,
                        borderBottomWidth: 1,
                        borderBottomColor: theme.border,
                        gap: 2,
                      }}
                    >
                      <View style={styles.rowBetween}>
                        <Text style={{ color: theme.text, fontWeight: '700', fontSize: 14 }}>
                          {log.customer_name} · {log.phone_masked}
                        </Text>
                        <Text style={{ color: theme.muted, fontSize: 12 }}>{dateTime(log.dialed_at)}</Text>
                      </View>
                      <Text style={{ color: theme.muted, fontSize: 13 }}>
                        {log.staff_name} · {log.outcome_status ? formatOutcomeLabel(log.outcome_status) : 'Chưa note'}
                      </Text>
                      {!!log.ai_summary && (
                        <Text style={{ color: '#1D4ED8', fontSize: 13 }}>AI: {log.ai_summary}</Text>
                      )}
                      {!!log.staff_note && (
                        <Text style={{ color: theme.text, fontSize: 13 }}>{log.staff_note}</Text>
                      )}
                    </View>
                  ))}
                </Card>
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: 16,
    paddingBottom: 40,
    gap: 14,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  hero: {
    backgroundColor: '#C8102E',
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 19,
    fontWeight: '800',
  },
  heroSubtitle: {
    color: 'rgba(255,255,255,0.88)',
    fontSize: 13,
    marginTop: 2,
  },
  heroButtons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  heroPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  heroPillActive: {
    backgroundColor: '#FFFFFF',
    borderColor: '#FFFFFF',
  },
  heroPillText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  heroPillTextActive: {
    color: '#B91C1C',
  },
  tabRow: {
    flexDirection: 'row',
    gap: 8,
  },
  tabChip: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1.5,
  },
  kpiGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  kpiCard: {
    width: '48.2%',
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    gap: 4,
  },
  kpiValue: {
    fontSize: 28,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  kpiLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  statusPill: {
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  statusPillText: {
    color: '#334155',
    fontSize: 12,
    fontWeight: '700',
  },
  maskedPhone: {
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: 1.5,
    fontVariant: ['tabular-nums'],
    paddingVertical: 4,
  },
  dialButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#C8102E',
    paddingHorizontal: 20,
    paddingVertical: 13,
    borderRadius: 12,
    minWidth: 144,
  },
  dialButtonText: {
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '800',
  },
  voiceButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
  },
  voiceButtonRecording: {
    backgroundColor: '#DC2626',
    borderColor: '#DC2626',
  },
  voiceButtonText: {
    color: '#1D4ED8',
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center',
  },
  aiSummaryBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#93C5FD',
    padding: 10,
    borderRadius: 12,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  outcomeChip: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  textarea: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    minHeight: 82,
    textAlignVertical: 'top',
  },
  queueItem: {
    borderRadius: 14,
    borderWidth: 1.5,
    padding: 14,
  },
});
