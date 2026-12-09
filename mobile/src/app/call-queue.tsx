import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, router } from 'expo-router';
import * as Linking from 'expo-linking';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';
import { uuid } from 'expo';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioPlayer,
  useAudioPlayerStatus,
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
  CALL_RECORDING_TYPES,
  MAX_CALL_RECORDING_BYTES,
  DUE_CALL_OUTCOMES,
  HANDLING_STATUSES,
  WINBACK_OUTCOMES,
  WINBACK_RENTAL_TYPES,
  callRecordingExtension,
  formatOutcomeLabel,
  type CallQueueItem,
  type CallQueueTab,
  type CallVoiceNoteDraft,
  type DueHandlingStatus,
  type WinbackPreviewResult,
  type WinbackRentalType,
} from '../../../shared/call-queue';
import { canManageCallQueue, canWorkCallQueue, canWorkDueCallQueue, isRestrictedCallRole } from '../../../shared/access-permissions';
import { Button, Card, InfoBanner, InlineError, StateView } from '@/components/ui';
import { ChoiceField, FormField } from '@/components/form-fields';
import { DateField } from '@/components/date-field';
import { RentalDateTime } from '@/components/rental-date-time';
import { KeyboardFormScrollView } from '@/components/keyboard-form-scroll-view';
import { ApiError } from '@/lib/api';
import { haptics } from '@/lib/haptics';
import { useGlobalBranch } from '@/providers/branch';
import { useSession } from '@/providers/session';
import { useWorkspace } from '@/hooks/use-workspace';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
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

function isoToVnLocal(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const vn = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${vn.getUTCFullYear()}-${pad(vn.getUTCMonth() + 1)}-${pad(vn.getUTCDate())}T${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}`;
}

function vnLocalToIso(local: string): string | null {
  if (!local) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const d = new Date(`${local}:00+07:00`);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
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

function normalizeNativeUri(uri: string): string {
  if (/^(file|content|https?):\/\//i.test(uri)) return uri;
  return uri.startsWith('/') ? `file://${uri}` : uri;
}

const QueueItemRow = memo(function QueueItemRow({
  item,
  isCurrent,
  disabled,
  surfaceColor,
  borderColor,
  textColor,
  mutedColor,
  onSelect,
}: {
  item: CallQueueItem;
  isCurrent: boolean;
  disabled: boolean;
  surfaceColor: string;
  borderColor: string;
  textColor: string;
  mutedColor: string;
  onSelect: (id: number) => void;
}) {
  return (
    <Pressable
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected: isCurrent }}
      onPress={() => onSelect(item.id)}
      style={({ pressed }) => [
        styles.queueItem,
        {
          backgroundColor: isCurrent ? '#FFF5F5' : surfaceColor,
          borderColor: isCurrent ? '#C8102E' : borderColor,
          opacity: item.locked_by_other ? 0.65 : pressed ? 0.85 : 1,
        },
      ]}
    >
      <View style={styles.rowBetween}>
        <Text style={{ color: textColor, fontSize: 15.5, fontWeight: '800', flex: 1 }}>
          {item.customer_name}
        </Text>
        <Text style={{ color: isCurrent ? '#B91C1C' : mutedColor, fontSize: 12.5, fontWeight: '700' }}>
          {item.locked_by_other
            ? `${item.locked_by_name} đang gọi`
            : formatOutcomeLabel(item.queue_status)}
        </Text>
      </View>
      <Text style={{ color: mutedColor, fontSize: 13.5, marginTop: 4 }}>
        {item.phone_masked}
        {item.target_kind === 'due'
          ? ` · ${item.contract_code}${item.overdue_days > 0 ? ` · Quá hạn ${item.overdue_days} ngày` : ' · Đến hạn'}`
          : ` · ${item.rental_type_label}${item.attempt_count > 0 ? ` · Đã gọi ${item.attempt_count} lần` : ''}`}
      </Text>
    </Pressable>
  );
});

export default function CallQueueScreen() {
  const theme = useTheme();
  const cache = useQueryClient();
  const { api, session } = useSession();
  const workspace = useWorkspace();
  const { selectedStore } = useGlobalBranch(
    session?.user.storeId ? String(session.user.storeId) : 'all',
  );

  const allowed = Boolean(api && session?.user && canWorkCallQueue(session.user));
  const canWorkDue = canWorkDueCallQueue(session?.user);
  const canManage = canManageCallQueue(session?.user);
  const accessScope = useMemo(
    () =>
      JSON.stringify([
        api?.origin,
        session?.user.id,
        session?.user.role,
        session?.user.storeId,
        session?.user.allStores,
        session?.user.allStoresRead,
        session?.user.allContractsRead,
        session?.user.permissions,
      ]),
    [
      api?.origin,
      session?.user.id,
      session?.user.role,
      session?.user.storeId,
      session?.user.allStores,
      session?.user.allStoresRead,
      session?.user.allContractsRead,
      session?.user.permissions,
    ],
  );
  const scrollRef = useRef<ScrollViewInstance>(null);
  const focusCardY = useRef(0);
  const scrollToFocusCard = useCallback(() => {
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, focusCardY.current - 12), animated: true });
    });
  }, []);
  const [requestedMode, setMode] = useState<'sale' | 'manage'>('sale');
  const [tab, setTab] = useState<CallQueueTab | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const requestedTab = tab === 'due' && !canWorkDue ? undefined : tab;

  // Dial & outcome state keyed to current customer (avoids useEffect setState)
  type CallFormDraft = {
    key: string;
    activeDialId: number | null;
    requestId: string | null;
    savedLogId: number | null;
    recordingFile: DocumentPicker.DocumentPickerAsset | null;
    recordingConsent: boolean;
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
  const playback = useAudioPlayer(null);
  const playbackStatus = useAudioPlayerStatus(playback);
  const [recordingTarget, setRecordingTarget] = useState('');
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const awaitingReturnRef = useRef<string|null>(null);
  const activeTargetRef = useRef('');
  const voiceAbortRef = useRef<AbortController|null>(null);

  // Manager create campaign, reclaim & filter state
  const [campName, setCampName] = useState('');
  const [campRentalType, setCampRentalType] = useState<WinbackRentalType>('traditional');
  const [campMinDays, setCampMinDays] = useState('30');
  const [campPerStaff, setCampPerStaff] = useState('100');
  const [campStoreId, setCampStoreId] = useState('');
  const [selectedStaffIds, setSelectedStaffIds] = useState<number[]>([]);
  const [preview, setPreview] = useState<WinbackPreviewResult | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const [reclaimFrom, setReclaimFrom] = useState('');
  const [reclaimTo, setReclaimTo] = useState('');
  const [reclaimBusy, setReclaimBusy] = useState(false);
  const [campaignBusyId, setCampaignBusyId] = useState<number | null>(null);
  const [logStaffFilter, setLogStaffFilter] = useState('');
  const [managerError, setManagerError] = useState('');
  const [managerNotice, setManagerNotice] = useState('');
  const [dueOrder,setDueOrder]=useState('');
  const [dueStaff,setDueStaff]=useState('');
  const [assignBusy,setAssignBusy]=useState(false);
  const [playingId,setPlayingId]=useState<number|null>(null);
  const activePlayingId = playbackStatus.didJustFinish ? null : playingId;

  const queueQuery = useQuery({
    queryKey: ['call-queue', api?.origin, session?.user.id, accessScope, selectedStore, requestedTab ?? 'auto'],
    queryFn: ({ signal }) => api!.callQueueWorkspace({ tab: requestedTab, store: selectedStore }, signal),
    enabled: allowed && (!canManage || requestedMode === 'sale'),
    retry: false,
  });

  const denied = queueQuery.isError && [401,403].includes((queueQuery.error as {status?:number}).status||0);
  const cached = queueQuery.data;
  const data = !denied && (!requestedTab || cached?.tab===requestedTab) ? cached : undefined;
  const effectiveCanManage = data?.can_manage ?? canManage;
  const mode = effectiveCanManage ? requestedMode : 'sale';

  const managerStore = session?.user.allStores ? selectedStore : String(session?.user.storeId ?? 'all');
  const managerQuery = useQuery({
    queryKey: ['call-queue-manager', api?.origin, session?.user.id, accessScope, managerStore, logStaffFilter],
    queryFn: ({ signal }) =>
      api!.callManagerDashboard(
        { store: managerStore, staff_id: logStaffFilter ? Number(logStaffFilter) : undefined },
        signal,
      ),
    enabled: allowed && mode === 'manage',
    retry: false,
  });

  const activeTab: CallQueueTab = data?.tab ?? requestedTab ?? 'winback';
  const availableTabs: readonly CallQueueTab[] =
    data?.available_tabs && data.available_tabs.length > 0
      ? data.available_tabs
      : canWorkDue
        ? (['winback', 'due'] as const)
        : (['winback'] as const);
  const title = mode === 'manage' ? 'Quản lý gọi khách hàng' : activeTab === 'due' ? 'Call đến hạn' : 'Chăm khách cũ';

  const currentItem: CallQueueItem | null = useMemo(() => {
    if (!data) return null;
    if (selectedId) {
      const found = data.queue.find((item) => item.id === selectedId);
      if (found) return found;
    }
    return data.current ?? data.queue[0] ?? null;
  }, [data, selectedId]);

  const currentKey = currentItem ? `${accessScope}:${selectedStore}:${currentItem.target_kind}:${currentItem.id}` : '';
  const recording = Boolean(currentKey && recordingTarget===currentKey);
  useLayoutEffect(() => {
    activeTargetRef.current = currentKey;
    return () => {
      activeTargetRef.current = '';
      voiceAbortRef.current?.abort();
      awaitingReturnRef.current=null;
      if (recorder.isRecording) void recorder.stop().catch(()=>{}).finally(()=>setAudioModeAsync({allowsRecording:false}).catch(()=>{}));
    };
  },[currentKey,recorder]);
  const defaultForm: CallFormDraft = useMemo(
    () => ({
      key: currentKey,
      activeDialId: null,
      requestId: null,
      savedLogId: null,
      recordingFile: null,
      recordingConsent: false,
      returnedNotice: false,
      outcome: '',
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
        const target=awaitingReturnRef.current;
        awaitingReturnRef.current = null;
        setFormState((prev) => (prev?.key===target ? { ...prev, returnedNotice: true } : prev));
        haptics.selection();
      }
    });
    return () => sub.remove();
  }, []);

  const reloadSale = useCallback(() => {
    return queueQuery.refetch();
  }, [queueQuery]);

  async function handleDial(item: CallQueueItem) {
    if (!api || dialBusy || saveBusy || recording || voiceBusy || voiceStarting) return;
    setDialBusy(true);
    patchForm({ actionError: '', actionNotice: '' });
    try {
      const dial = await api.dialCallTarget({
        target_kind: item.target_kind,
        target_id: item.id,
        device_info: `${Platform.OS}-mobile`,
      });
      if (activeTargetRef.current!==currentKey) return;
      patchForm({ activeDialId: dial.dial_id });
      awaitingReturnRef.current = currentKey;
      haptics.light();
      // Launch native phone dialer without ever storing raw phone in state or SQLite
      await Linking.openURL(`tel:${dial.phone}`);
    } catch (cause) {
      awaitingReturnRef.current = null;
      haptics.error();
      if (activeTargetRef.current===currentKey) patchForm({ actionError: (cause as Error).message || 'Không mở được cuộc gọi.' });
    } finally {
      setDialBusy(false);
    }
  }

  const handleSelectQueueItem = useCallback(
    (id: number) => {
      haptics.selection();
      Keyboard.dismiss();
      setSelectedId(id);
      scrollToFocusCard();
    },
    [scrollToFocusCard],
  );

  async function toggleVoiceNote() {
    if (!api || !currentItem || voiceBusy || voiceStarting || dialBusy || saveBusy) return;

    if (recording) {
      const controller = voiceAbortRef.current;
      setRecordingTarget('');
      setVoiceBusy(true);
      patchForm({ actionError: '', actionNotice: 'Đang gửi giọng nói cho AI phân tích…' });
      try {
        await recorder.stop();
        await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
        const rawUri = recorder.uri;
        if (!rawUri) throw new Error('Không lấy được tệp ghi âm. Vui lòng thử lại.');

        let bytes: ArrayBuffer;
        let mimeType = 'audio/mp4';
        if (Platform.OS === 'web') {
          const blob = await (await fetch(rawUri)).blob();
          bytes = await blob.arrayBuffer();
          mimeType = blob.type || 'audio/webm';
        } else {
          const file = new ExpoFile(normalizeNativeUri(rawUri));
          if (!file.exists || file.size <= 0) {
            throw new Error('Đoạn ghi âm quá ngắn hoặc chưa lưu được. Nói rõ 1–2 câu rồi bấm Dừng đọc.');
          }
          const rawBytes = await file.bytes();
          bytes = rawBytes.buffer.slice(rawBytes.byteOffset, rawBytes.byteOffset + rawBytes.byteLength);
        }
        if (!bytes.byteLength) {
          throw new Error('Đoạn ghi âm rỗng. Nói rõ 1–2 câu rồi bấm Dừng đọc.');
        }

        const sendVoice = () =>
          api.callVoiceNote(
            {
              bytes,
              mimeType,
              targetKind: currentItem.target_kind,
              customerName: currentItem.customer_name,
              contractCode: currentItem.contract_code,
              dueAmount: currentItem.due_amount,
            },
            controller?.signal,
          );

        if (controller?.signal.aborted || activeTargetRef.current !== currentKey) return;
        let aiResult: CallVoiceNoteDraft;
        try {
          aiResult = await sendVoice();
        } catch (firstCause) {
          if (
            !(firstCause instanceof ApiError) ||
            firstCause.status !== 0 ||
            firstCause.code !== 'NETWORK' ||
            controller?.signal.aborted
          ) {
            throw firstCause;
          }
          // Android can drop idle keep-alive sockets after audio capture; retry once cleanly.
          await new Promise<void>((resolve) => setTimeout(resolve, 450));
          if (controller?.signal.aborted || activeTargetRef.current !== currentKey) return;
          aiResult = await sendVoice();
        }
        if (controller?.signal.aborted || activeTargetRef.current !== currentKey) return;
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
          actionError: '',
          actionNotice: 'Đã điền sẵn kết quả từ giọng nói. Kiểm tra nhanh rồi bấm Lưu.',
        });
        haptics.success();
      } catch (cause) {
        haptics.error();
        if (!controller?.signal.aborted && activeTargetRef.current === currentKey) {
          patchForm({
            actionNotice: '',
            actionError: (cause as Error).message || 'AI chưa xử lý được ghi chú giọng nói.',
          });
        }
      } finally {
        setVoiceBusy(false);
      }
      return;
    }

    patchForm({ actionError: '', actionNotice: '' });
    const controller=new AbortController();
    voiceAbortRef.current=controller;
    setVoiceStarting(true);
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (controller.signal.aborted || activeTargetRef.current!==currentKey) return;
      if (!perm.granted) {
        patchForm({ actionNotice: '', actionError: 'Cần cấp quyền Micro để dùng tính năng đọc giọng nói AI điền form.' });
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      if (controller.signal.aborted || activeTargetRef.current!==currentKey) {
        await recorder.stop().catch(()=>{});
        await setAudioModeAsync({allowsRecording:false}).catch(()=>{});
        return;
      }
      recorder.record();
      haptics.light();
      setRecordingTarget(currentKey);
      patchForm({ actionError: '', actionNotice: 'Đang nghe… Đọc ngắn gọn kết quả cuộc gọi rồi bấm Dừng đọc.' });
    } catch (cause) {
      await setAudioModeAsync({allowsRecording:false}).catch(()=>{});
      if (!controller.signal.aborted) patchForm({ actionNotice: '', actionError: (cause as Error).message || 'Không khởi động được micro.' });
    } finally {
      setVoiceStarting(false);
    }
  }

  async function handleSaveResult() {
    if (!api || !currentItem || saveBusy || dialBusy || recording || voiceBusy || voiceStarting || currentItem.locked_by_other) return;
    if (!draft.outcome && !draft.savedLogId) {
      patchForm({ actionError: 'Chọn kết quả cuộc gọi trước khi lưu.' });
      return;
    }
    if (draft.recordingFile && !draft.recordingConsent) {
      patchForm({actionError:'Xác nhận khách đã đồng ý ghi âm và lưu bản ghi.'});
      return;
    }
    setSaveBusy(true);
    patchForm({ actionError: '' });
    let savedId=draft.savedLogId;
    try {
      if (!savedId) {
        const requestId=draft.requestId||uuid.v4();
        patchForm({requestId});
        const receipt=await api.saveCallResult({
        target_kind: currentItem.target_kind,
        target_id: currentItem.id,
        dial_id: draft.activeDialId,
        request_id: requestId,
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
        savedId=receipt.log_id;
        if (activeTargetRef.current===currentKey) patchForm({savedLogId:savedId});
      }
      if (draft.recordingFile) {
        const file=draft.recordingFile,extension=callRecordingExtension(file.name);
        if (!extension) throw new Error('Định dạng bản ghi chưa được hỗ trợ.');
        const body=new FormData();
        const nativePart = file.file
          ? file.file
          : ({
              uri: file.uri,
              name: file.name,
              type: CALL_RECORDING_TYPES[extension],
              bytes: async () => new Uint8Array(await new ExpoFile(normalizeNativeUri(file.uri)).arrayBuffer()),
            } as unknown as Blob);
        body.append('audio',nativePart,file.file?file.name:undefined);
        body.append('consent','confirmed');
        try {
          await api.uploadCallRecording(savedId,body);
        } catch (uploadCause) {
          if (Platform.OS === 'web' || !(uploadCause instanceof ApiError) || uploadCause.status !== 0 || uploadCause.code !== 'NETWORK') {
            throw uploadCause;
          }
          const nativeFile = new ExpoFile(normalizeNativeUri(file.uri));
          if (!nativeFile.exists || nativeFile.size <= 0) throw uploadCause;
          const retryForm = new FormData();
          retryForm.append('audio', nativeFile, file.name);
          retryForm.append('consent', 'confirmed');
          const authHeaders = api.supportPhoto('attendance', '1').headers || {};
          const res = await expoFetch(`${api.origin}/api/mobile/v1/call-queue/recording/${savedId}`, {
            method: 'POST',
            body: retryForm,
            headers: { Accept: 'application/json', ...authHeaders },
            credentials: 'omit',
            redirect: 'error',
          });
          if (!res.ok) {
            const errJson = await res.json().catch(() => null);
            throw new ApiError(typeof errJson?.message === 'string' ? errJson.message : 'Không tải lên được bản ghi cuộc gọi.', res.status, 'REQUEST_FAILED');
          }
        }
      }
      haptics.success();
      if (activeTargetRef.current===currentKey) {
        setSelectedId(null);
        setFormState(null);
        scrollToFocusCard();
      }
      void cache.invalidateQueries({ queryKey: ['collection-report'] });
      await cache.invalidateQueries({ queryKey: ['call-queue',api.origin,session?.user.id] });
    } catch (cause) {
      haptics.error();
      if (activeTargetRef.current===currentKey) {
        const message=(cause as Error).message || 'Không lưu được kết quả cuộc gọi.';
        patchForm({actionError:savedId?`Kết quả đã lưu. ${message}`:message});
      }
    } finally {
      setSaveBusy(false);
    }
  }

  async function pickRecording() {
    try {
      const chosen=await DocumentPicker.getDocumentAsync({type:['audio/*','video/3gpp'],copyToCacheDirectory:true});
      if (chosen.canceled || activeTargetRef.current!==currentKey) return;
      const file=chosen.assets[0];
      if (!file || !callRecordingExtension(file.name)||(file.size??0)>MAX_CALL_RECORDING_BYTES)
        throw new Error('Chọn tệp âm thanh hợp lệ, tối đa 4 MB.');
      patchForm({recordingFile:file,recordingConsent:false,actionError:''});
    } catch(error){if (activeTargetRef.current===currentKey) patchForm({actionError:(error as Error).message||'Không mở được tệp âm thanh.'});}
  }

  async function assignDue() {
    if (!api || !dueOrder || assignBusy) return;
    setAssignBusy(true);setManagerError('');setManagerNotice('');
    try {
      await api.callManagerAction({action:'assign_due',order_id:Number(dueOrder),staff_id:dueStaff?Number(dueStaff):null});
      setDueOrder('');setDueStaff('');setManagerNotice('Đã cập nhật người phụ trách hợp đồng.');
      void cache.invalidateQueries({queryKey:['call-queue',api.origin,session?.user.id]});
      await managerQuery.refetch();
    } catch(error){setManagerError((error as Error).message||'Không phân công được hợp đồng.');}
    finally{setAssignBusy(false);}
  }

  async function listenRecording(id:number) {
    if (!api) return;
    if (activePlayingId===id) {playback.pause();setPlayingId(null);return;}
    playback.pause();setManagerError('');
    try {
      const {url}=await api.callRecording(id);
      playback.replace({uri:url});
      playback.play();
      setPlayingId(id);
    } catch(error){setPlayingId(null);setManagerError((error as Error).message||'Không mở được bản ghi.');}
  }

  async function handlePreviewWinback() {
    if (!api || previewBusy) return;
    setPreviewBusy(true);
    setManagerError('');
    try {
      const res = await api.previewWinbackCandidates({
        store_id: campStoreId ? Number(campStoreId) : null,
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
        store_id: campStoreId ? Number(campStoreId) : null,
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

  async function handleReclaim() {
    if (!api || reclaimBusy || !reclaimFrom) return;
    setReclaimBusy(true);
    setManagerError('');
    setManagerNotice('');
    try {
      const res = await api.callManagerAction({
        action: 'reassign',
        from_staff_id: Number(reclaimFrom),
        to_staff_id: reclaimTo ? Number(reclaimTo) : null,
      });
      haptics.success();
      const moved = Number(res.moved || 0);
      setManagerNotice(
        reclaimTo
          ? `Đã chuyển ${moved} khách chưa gọi sang nhân viên mới.`
          : `Đã thu hồi ${moved} khách chưa gọi về nguồn chung.`,
      );
      setReclaimFrom('');
      setReclaimTo('');
      await managerQuery.refetch();
      void cache.invalidateQueries({ queryKey: ['call-queue'] });
    } catch (cause) {
      haptics.error();
      setManagerError((cause as Error).message || 'Không thu hồi/chuyển được khách.');
    } finally {
      setReclaimBusy(false);
    }
  }

  async function handleCampaignStatus(campaignId: number, status: 'active' | 'paused' | 'archived') {
    if (!api || campaignBusyId !== null) return;
    setCampaignBusyId(campaignId);
    setManagerError('');
    setManagerNotice('');
    try {
      await api.callManagerAction({
        action: 'update_campaign_status',
        campaign_id: campaignId,
        status,
      });
      haptics.success();
      setManagerNotice('Đã cập nhật trạng thái đợt gọi.');
      await managerQuery.refetch();
      void cache.invalidateQueries({ queryKey: ['call-queue'] });
    } catch (cause) {
      haptics.error();
      setManagerError((cause as Error).message || 'Không cập nhật được đợt gọi.');
    } finally {
      setCampaignBusyId(null);
    }
  }

  const pullRefresh = usePullToRefresh(async () => {
    if (dialBusy || saveBusy || recording || voiceBusy || voiceStarting) return;
    if (mode === 'manage') await managerQuery.refetch();
    else reloadSale();
  });

  if (!allowed) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
        <Stack.Screen options={{ title: 'Gọi khách hàng' }} />
        <StateView title="Chưa có quyền gọi khách hàng" message="Liên hệ quản trị viên để được cấp quyền gọi khách." />
      </SafeAreaView>
    );
  }

  const actionPending = dialBusy || saveBusy || recording || voiceBusy || voiceStarting;
  const callDetailsLocked = actionPending || Boolean(draft?.savedLogId);
  const selectedDue=managerQuery.data?.due_assignments?.find(row=>String(row.id)===dueOrder);
  return (
    <SafeAreaView edges={['left', 'right', 'bottom']} style={{ flex: 1, backgroundColor: theme.background }}>
      <Stack.Screen options={{ title }} />
      <KeyboardFormScrollView
        ref={scrollRef}
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            {...pullRefresh}
            tintColor={theme.primary}
          />
        }
      >
        {/* Hero Header Banner matching prototype identity */}
        <View style={styles.hero}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={styles.heroTitle}>HIMOTO · {title}</Text>
              <Text style={styles.heroSubtitle}>
                {(data?.restricted_role || isRestrictedCallRole(session?.user))
                  ? 'Telesale bảo mật · Chỉ hiện khách được giao'
                  : workspace.data?.stores.find((s) => String(s.id) === (mode === 'manage' ? managerStore : selectedStore))?.name || 'Toàn hệ thống'}
              </Text>
            </View>
          </View>
          <View style={styles.heroButtons}>
            <Pressable
              disabled={actionPending}
              accessibilityRole="button"
              accessibilityState={{selected: mode === 'sale', disabled: actionPending}}
              onPress={() => {playback.pause();setPlayingId(null);setMode('sale');}}
              style={[styles.heroPill, mode === 'sale' && styles.heroPillActive]}
            >
              <PhoneCall size={14} color={mode === 'sale' ? '#B91C1C' : '#FFFFFF'} />
              <Text style={[styles.heroPillText, mode === 'sale' && styles.heroPillTextActive]}>
                Màn hình sale
              </Text>
            </Pressable>
            {effectiveCanManage && (
              <Pressable
                disabled={actionPending}
                accessibilityRole="button"
                accessibilityState={{selected: mode === 'manage', disabled: actionPending}}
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
            {availableTabs.length > 1 && (
              <View style={styles.tabRow}>
                {availableTabs.map((itemTab) => {
                  const selected = activeTab === itemTab;
                  return (
                    <Pressable
                      key={itemTab}
                      disabled={actionPending}
                      accessibilityRole="tab"
                      accessibilityState={{selected, disabled: actionPending}}
                      onPress={() => {
                        if (itemTab===activeTab) return;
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

            {!data && (queueQuery.isPending || queueQuery.isFetching) ? (
              <StateView title={`Đang tải danh sách ${CALL_QUEUE_TABS[activeTab]}`} loading />
            ) : !data ? (
              <StateView
                title="Chưa tải được danh sách gọi"
                message={queueQuery.error?.message||'Tài khoản không còn quyền mở danh sách này.'}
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
                <View onLayout={(event) => { focusCardY.current = event.nativeEvent.layout.y; }}>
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
                            ? `${currentItem.contract_code}${currentItem.vehicle_plate ? ` · Xe ${currentItem.vehicle_plate}` : ''}${currentItem.store_name ? ` · ${currentItem.store_name}` : ''}\nHạn: ${formatDateVi(currentItem.due_at)}${currentItem.overdue_days > 0 ? ` · Quá hạn ${currentItem.overdue_days} ngày` : ' · Sắp đến hạn'} · Cần đóng: ${formatMoneyVi(currentItem.due_amount)}${currentItem.late_fee != null && currentItem.late_fee > 0 ? ` · Phí trễ: ${formatMoneyVi(currentItem.late_fee)}` : ''}`
                            : `${currentItem.rental_type_label}${currentItem.last_rental_at ? ` · Lần thuê gần nhất ${formatDateVi(currentItem.last_rental_at)}` : ''}${currentItem.store_name ? ` · ${currentItem.store_name}` : ''}${currentItem.campaign_name ? ` · Đợt: ${currentItem.campaign_name}` : ''}`}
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
                        disabled={actionPending || Boolean(draft.savedLogId) || currentItem.locked_by_other}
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
                        disabled={voiceBusy || voiceStarting || dialBusy || saveBusy || Boolean(draft.savedLogId)}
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
                        <>
                          {session?.user.permissions.includes('contracts.read') && (
                            <Pressable
                              onPress={() =>
                                router.push({
                                  pathname: '/record/[kind]/[id]',
                                  params: { kind: 'contracts', id: String(currentItem.order_id) },
                                })
                              }
                              style={[styles.secondaryBtn, { borderColor: theme.border, backgroundColor: theme.background }]}
                            >
                              <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>Xem HĐ</Text>
                            </Pressable>
                          )}
                          {session?.user.permissions.some((p) => p === 'contracts.draft' || p === 'finance.write') && (
                            <Pressable
                              onPress={() =>
                                router.push({
                                  pathname: '/reminder-editor/[id]',
                                  params: { id: String(currentItem.order_id) },
                                })
                              }
                              style={[styles.secondaryBtn, { borderColor: theme.border, backgroundColor: theme.background }]}
                            >
                              <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>Gửi nhắc nợ / QR</Text>
                            </Pressable>
                          )}
                        </>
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
                              disabled={callDetailsLocked}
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
                                disabled={callDetailsLocked}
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
                        <DateField
                          label="Ngày khách hẹn đóng tiền"
                          value={draft.promisedDate}
                          onChange={(value) => patchForm({ promisedDate: value })}
                          disabled={callDetailsLocked}
                        />
                        <FormField
                          label="Tình trạng khách"
                          value={draft.customerCondition}
                          onChangeText={(value) => patchForm({ customerCondition: value })}
                          placeholder="VD: Khách hẹn thứ 6 nhận lương chuyển khoản gia hạn"
                          maxLength={300}
                          editable={!callDetailsLocked}
                        />
                      </View>
                    )}

                    {/* Quick Callback Schedule Pills + Custom Picker */}
                    <View style={{ gap: 8 }}>
                      <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
                        Hẹn gọi lại{draft.nextCallAt ? `: ${dateTime(draft.nextCallAt)}` : ' (tùy chọn)'}
                      </Text>
                      <View style={styles.chipWrap}>
                        <Pressable
                          disabled={callDetailsLocked}
                          onPress={() => patchForm({ nextCallAt: plusHoursIso(2) })}
                          style={[styles.outcomeChip, { borderColor: theme.border, backgroundColor: theme.background, opacity: callDetailsLocked ? 0.5 : 1 }]}
                        >
                          <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>+2 giờ</Text>
                        </Pressable>
                        <Pressable
                          disabled={callDetailsLocked}
                          onPress={() => patchForm({ nextCallAt: tomorrowMorningIso() })}
                          style={[styles.outcomeChip, { borderColor: theme.border, backgroundColor: theme.background, opacity: callDetailsLocked ? 0.5 : 1 }]}
                        >
                          <Text style={{ color: theme.text, fontSize: 12.5, fontWeight: '700' }}>9h ngày mai</Text>
                        </Pressable>
                        {draft.nextCallAt && (
                          <Pressable
                            disabled={callDetailsLocked}
                            onPress={() => patchForm({ nextCallAt: null })}
                            style={[styles.outcomeChip, { borderColor: '#FCA5A5', backgroundColor: '#FEF2F2', opacity: callDetailsLocked ? 0.5 : 1 }]}
                          >
                            <Text style={{ color: '#B91C1C', fontSize: 12.5, fontWeight: '700' }}>Xóa hẹn</Text>
                          </Pressable>
                        )}
                      </View>
                      <RentalDateTime
                        label="hẹn gọi lại"
                        value={isoToVnLocal(draft.nextCallAt)}
                        onChange={(val) => patchForm({ nextCallAt: vnLocalToIso(val) })}
                        disabled={callDetailsLocked}
                      />
                    </View>

                    {/* Note Input */}
                    <FormField
                      label="Ghi chú cuộc gọi"
                      value={draft.note}
                      editable={!callDetailsLocked}
                      onChangeText={(value) => patchForm({ note: value })}
                      multiline
                      maxLength={2000}
                      placeholder="Ghi ngắn nội dung trao đổi hoặc bấm Đọc AI điền form…"
                    />

                    {data.can_attach_recording && <View style={{gap:8}}>
                      <Button secondary disabled={saveBusy} label={draft.recordingFile?.name||'Đính kèm bản ghi cuộc gọi · Tùy chọn'} onPress={()=>void pickRecording()}/>
                      {draft.recordingFile && <View style={{gap:8}}>
                        <Pressable accessibilityRole="checkbox" accessibilityState={{checked:draft.recordingConsent}} disabled={saveBusy}
                          onPress={()=>patchForm({recordingConsent:!draft.recordingConsent})} style={{minHeight:48,justifyContent:'center'}}>
                          <Text style={{color:theme.text}}>{draft.recordingConsent?'☑':'□'} Khách đã đồng ý ghi âm và lưu bản ghi</Text>
                        </Pressable>
                        <Button secondary disabled={saveBusy} label="Bỏ tệp đính kèm" onPress={()=>patchForm({recordingFile:null,recordingConsent:false,actionError:''})}/>
                      </View>}
                    </View>}

                    <Button
                      label={draft.savedLogId ? draft.recordingFile?'Thử lưu bản ghi':'Qua khách tiếp' : 'Lưu kết quả & Qua khách tiếp'}
                      loading={saveBusy}
                      disabled={(!draft.outcome&&!draft.savedLogId) || actionPending || currentItem.locked_by_other || Boolean(draft.recordingFile&&!draft.recordingConsent)}
                      onPress={() => void handleSaveResult()}
                    />
                  </Card>
                )}
                </View>

                {/* Upcoming Queue List (Top 30) */}
                <View style={{ gap: 10 }}>
                  <View style={styles.rowBetween}>
                    <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>
                      Cần gọi tiếp ({data.queue.length}
                      {data.total_in_queue > data.queue.length ? ` / ${data.total_in_queue}` : ''})
                    </Text>
                    {data.stats.callback_due > 0 && (
                      <View style={[styles.statusPill, { backgroundColor: '#FEF3C7' }]}>
                        <Text style={[styles.statusPillText, { color: '#92400E' }]}>
                          {data.stats.callback_due} lịch hẹn tới giờ
                        </Text>
                      </View>
                    )}
                  </View>
                  {data.queue.map((item) => (
                    <QueueItemRow
                      key={item.id}
                      item={item}
                      isCurrent={currentItem?.id === item.id}
                      disabled={actionPending}
                      surfaceColor={theme.surface}
                      borderColor={theme.border}
                      textColor={theme.text}
                      mutedColor={theme.muted}
                      onSelect={handleSelectQueueItem}
                    />
                  ))}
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

                {!!managerQuery.data.due_assignments?.length && <Card style={{gap:12}}>
                  <Text style={{color:theme.text,fontSize:17,fontWeight:'800'}}>Phân công gọi đến hạn</Text>
                  <ChoiceField label="Hợp đồng" value={dueOrder} searchable disabled={assignBusy}
                    choices={[{value:'',label:'Chọn hợp đồng'},...managerQuery.data.due_assignments.map(row=>({
                      value:String(row.id),label:`${row.code} · ${row.customer_name}${row.assigned_staff_name?` · ${row.assigned_staff_name}`:''}`}))]}
                    onChange={value=>{
                      const row=managerQuery.data?.due_assignments?.find(item=>String(item.id)===value);
                      setDueOrder(value);setDueStaff(row?.assigned_staff_id?String(row.assigned_staff_id):'');
                    }}/>
                  <ChoiceField label="Nhân viên" value={dueStaff} searchable disabled={!selectedDue||assignBusy}
                    choices={[{value:'',label:'Chưa phân công'},...managerQuery.data.staff_options.filter(staff=>staff.can_call_due&&
                      (staff.all_stores||staff.store_id===selectedDue?.store_id)).map(staff=>({value:String(staff.id),label:staff.name}))]}
                    onChange={setDueStaff}/>
                  <Button label="Lưu phân công" disabled={!selectedDue||assignBusy} loading={assignBusy} onPress={()=>void assignDue()}/>
                </Card>}

                {managerQuery.data.audit_alerts.length > 0 && (
                  <Card style={{ gap: 8, backgroundColor: '#FFFBEB', borderColor: '#FCD34D', borderWidth: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <ShieldAlert size={18} color="#B45309" />
                      <Text style={{ color: '#92400E', fontWeight: '800', fontSize: 15 }}>
                        Cảnh báo mở số bất thường ({managerQuery.data.audit_alerts.length} tài khoản)
                      </Text>
                    </View>
                    {managerQuery.data.audit_alerts.map((alert) => (
                      <Text key={alert.staff_id} style={{ color: '#92400E', fontSize: 13.5 }}>
                        • {alert.staff_name}: {alert.reason} (hôm nay đã mở {alert.dials_today} lượt)
                      </Text>
                    ))}
                  </Card>
                )}

                {/* 4-KPI Manager Summary Grid */}
                <View style={styles.kpiGrid}>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: theme.text }]}>{managerQuery.data.due_summary.total_due}</Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>HĐ đến hạn / quá hạn</Text>
                  </View>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: theme.text }]}>{managerQuery.data.due_summary.called_today}</Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>HĐ đến hạn đã gọi hôm nay</Text>
                  </View>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: '#15803D' }]}>{managerQuery.data.due_summary.promised}</Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>HĐ đã hẹn thanh toán</Text>
                  </View>
                  <View style={[styles.kpiCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.kpiValue, { color: theme.primary }]}>
                      {managerQuery.data.campaigns.filter((c) => c.status === 'active').length}
                    </Text>
                    <Text style={[styles.kpiLabel, { color: theme.muted }]}>Đợt chăm khách cũ đang chạy</Text>
                  </View>
                </View>

                <Card style={{ gap: 12 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>
                    Tạo đợt Chăm khách cũ & Chia Sale
                  </Text>
                  <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                    Tự động loại khách đang thuê xe, khách Blacklist, nợ xấu và khách đang được sale khác gọi.
                  </Text>
                  <FormField
                    label="Tên đợt gọi"
                    value={campName}
                    onChangeText={setCampName}
                    placeholder="VD: Chăm khách cũ truyền thống tháng 12"
                    editable={!createBusy}
                  />
                  <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '600' }}>Loại hợp đồng cũ</Text>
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
                    <View style={{ flex: 1 }}>
                      <FormField
                        label="Đã trả xe tối thiểu (ngày)"
                        value={campMinDays}
                        onChangeText={(v) => setCampMinDays(v.replace(/\D/g, ''))}
                        keyboardType="number-pad"
                        editable={!createBusy}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <FormField
                        label="Định mức khách / 1 sale"
                        value={campPerStaff}
                        onChangeText={(v) => setCampPerStaff(v.replace(/\D/g, ''))}
                        keyboardType="number-pad"
                        editable={!createBusy}
                      />
                    </View>
                  </View>

                  <View style={styles.chipWrap}>
                    {[30, 90, 180, 365].map((days) => {
                      const active = campMinDays === String(days);
                      return (
                        <Pressable
                          key={days}
                          onPress={() => setCampMinDays(String(days))}
                          style={[
                            styles.outcomeChip,
                            {
                              backgroundColor: active ? '#C8102E' : theme.background,
                              borderColor: active ? '#C8102E' : theme.border,
                            },
                          ]}
                        >
                          <Text style={{ color: active ? '#FFFFFF' : theme.text, fontSize: 12.5, fontWeight: '700' }}>
                            ≥ {days} ngày
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <ChoiceField
                    label="Cơ sở lọc nguồn"
                    value={campStoreId}
                    searchable
                    disabled={createBusy || previewBusy}
                    choices={[
                      { value: '', label: 'Tất cả cơ sở trong phạm vi' },
                      ...(workspace.data?.stores || []).filter(s => session?.user.allStores || s.id === session?.user.storeId)
                        .map((s) => ({ value: String(s.id), label: s.name })),
                    ]}
                    onChange={(v) => {
                      setCampStoreId(v);
                      setPreview(null);
                    }}
                  />

                  <Button
                    secondary
                    size="sm"
                    loading={previewBusy}
                    label="Kiểm tra số khách phù hợp"
                    onPress={() => void handlePreviewWinback()}
                  />

                  {preview && (
                    <View style={{ gap: 6, backgroundColor: theme.background, padding: 10, borderRadius: 10 }}>
                      <Text style={{ color: theme.text, fontSize: 13.5 }}>
                        Có <Text style={{ fontWeight: '800' }}>{preview.eligible_count.toLocaleString('vi-VN')}</Text> khách cũ sạch sẵn sàng chia.
                      </Text>
                      {preview.sample.slice(0, 5).map((sample) => (
                        <Text key={sample.customer_id} style={{ color: theme.muted, fontSize: 12.5 }}>
                          • {sample.customer_name} · {sample.phone_masked}
                          {sample.store_name ? ` · ${sample.store_name}` : ''}
                          {sample.rental_type_label ? ` · ${sample.rental_type_label}` : ''}
                        </Text>
                      ))}
                    </View>
                  )}

                  <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '700' }}>
                    Chọn nhân viên Sale nhận danh sách ({selectedStaffIds.length} đã chọn)
                  </Text>
                  <View style={styles.chipWrap}>
                    {managerQuery.data.staff_options.map((s) => {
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
                            {s.access_role === 'telesale_queue' ? ' ★ Telesale' : s.store_name ? ` · ${s.store_name}` : ''}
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

                {/* Reclaim / Reassign Card */}
                <Card style={{ gap: 12 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>
                    Thu hồi / Chuyển giao khách chưa gọi
                  </Text>
                  <ChoiceField
                    label="Thu hồi từ sale"
                    value={reclaimFrom}
                    searchable
                    disabled={reclaimBusy}
                    choices={[
                      { value: '', label: 'Chọn nhân viên…' },
                      ...managerQuery.data.staff_stats.map((s) => ({
                        value: String(s.staff_id),
                        label: `${s.staff_name} (còn ${s.pending})`,
                      })),
                    ]}
                    onChange={setReclaimFrom}
                  />
                  <ChoiceField
                    label="Chuyển cho sale (trống = trả về nguồn)"
                    value={reclaimTo}
                    searchable
                    disabled={reclaimBusy}
                    choices={[
                      { value: '', label: 'Trả về nguồn chung' },
                      ...managerQuery.data.staff_options.map((s) => ({
                        value: String(s.id),
                        label: s.name,
                      })),
                    ]}
                    onChange={setReclaimTo}
                  />
                  <Button
                    secondary
                    label={reclaimTo ? 'Chuyển giao ngay' : 'Thu hồi về nguồn'}
                    disabled={reclaimBusy || !reclaimFrom}
                    loading={reclaimBusy}
                    onPress={() => void handleReclaim()}
                  />
                </Card>

                {/* Campaign List + Pause / Resume / Archive */}
                <Card style={{ gap: 10 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>Các đợt gọi đã tạo</Text>
                  {managerQuery.data.campaigns.length === 0 ? (
                    <Text style={{ color: theme.muted, fontSize: 14 }}>Chưa có đợt gọi chăm khách cũ nào.</Text>
                  ) : (
                    managerQuery.data.campaigns.map((camp) => {
                      const busyCamp = campaignBusyId === camp.id;
                      return (
                        <View
                          key={camp.id}
                          style={{
                            borderWidth: 1,
                            borderColor: theme.border,
                            borderRadius: 12,
                            padding: 12,
                            gap: 8,
                          }}
                        >
                          <View style={styles.rowBetween}>
                            <Text style={{ color: theme.text, fontSize: 15, fontWeight: '800', flex: 1 }}>
                              {camp.name}
                            </Text>
                            <View
                              style={[
                                styles.statusPill,
                                {
                                  backgroundColor:
                                    camp.status === 'active'
                                      ? '#DCFCE7'
                                      : camp.status === 'paused'
                                        ? '#FEF3C7'
                                        : '#F1F5F9',
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.statusPillText,
                                  {
                                    color:
                                      camp.status === 'active'
                                        ? '#166534'
                                        : camp.status === 'paused'
                                          ? '#92400E'
                                          : '#334155',
                                  },
                                ]}
                              >
                                {camp.status === 'active'
                                  ? 'Đang chạy'
                                  : camp.status === 'paused'
                                    ? 'Tạm dừng'
                                    : 'Đã đóng'}
                              </Text>
                            </View>
                          </View>
                          <Text style={{ color: theme.muted, fontSize: 13 }}>
                            Tổng {camp.total} · Còn {camp.pending} · Đã gọi {camp.called} · Đồng ý {camp.agreed} · Hẹn lại {camp.callback}
                          </Text>
                          {camp.status !== 'archived' && (
                            <View style={{ flexDirection: 'row', gap: 8 }}>
                              {camp.status === 'active' ? (
                                <Button
                                  size="sm"
                                  secondary
                                  equalWidth
                                  loading={busyCamp}
                                  disabled={campaignBusyId !== null}
                                  label="Tạm dừng"
                                  onPress={() => void handleCampaignStatus(camp.id, 'paused')}
                                />
                              ) : camp.status === 'paused' ? (
                                <Button
                                  size="sm"
                                  secondary
                                  equalWidth
                                  loading={busyCamp}
                                  disabled={campaignBusyId !== null}
                                  label="Mở lại"
                                  onPress={() => void handleCampaignStatus(camp.id, 'active')}
                                />
                              ) : null}
                              <Button
                                size="sm"
                                secondary
                                danger
                                equalWidth
                                loading={busyCamp}
                                disabled={campaignBusyId !== null}
                                label="Đóng đợt"
                                onPress={() => void handleCampaignStatus(camp.id, 'archived')}
                              />
                            </View>
                          )}
                        </View>
                      );
                    })
                  )}
                </Card>

                <Card style={{ gap: 10 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>Tiến độ theo từng Sale</Text>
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
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: theme.text, fontSize: 15, fontWeight: '800' }}>{s.staff_name}</Text>
                            <Text style={{ color: theme.muted, fontSize: 12.5 }}>
                              {s.store_name || s.login_name}
                            </Text>
                          </View>
                          <Text style={{ color: '#15803D', fontSize: 13, fontWeight: '700' }}>
                            Đồng ý: {s.agreed}
                          </Text>
                        </View>
                        <Text style={{ color: theme.muted, fontSize: 13 }}>
                          Giao {s.assigned} · Còn {s.pending} · Hôm nay gọi {s.called_today} · Tổng note {s.total_called} · Mở số {s.dials_today}
                        </Text>
                        <Text
                          style={{
                            color: s.unlogged_dials_recent >= 4 ? theme.danger : theme.muted,
                            fontSize: 12.5,
                            fontWeight: s.unlogged_dials_recent >= 4 ? '700' : '400',
                          }}
                        >
                          Mở chưa note (30p): {s.unlogged_dials_recent}
                        </Text>
                      </View>
                    ))
                  )}
                </Card>

                <Card style={{ gap: 10 }}>
                  <Text style={{ color: theme.text, fontSize: 17, fontWeight: '800' }}>Nhật ký cuộc gọi gần nhất</Text>
                  <ChoiceField
                    label="Lọc nhật ký theo sale"
                    value={logStaffFilter}
                    searchable
                    choices={[
                      { value: '', label: 'Tất cả nhân viên' },
                      ...managerQuery.data.staff_options.map((s) => ({
                        value: String(s.id),
                        label: s.name,
                      })),
                    ]}
                    onChange={setLogStaffFilter}
                  />
                  {managerQuery.data.recent_logs.length === 0 ? (
                    <Text style={{ color: theme.muted, fontSize: 14 }}>Chưa có cuộc gọi nào được ghi nhận.</Text>
                  ) : (
                    managerQuery.data.recent_logs.map((log) => (
                      <View
                        key={log.id}
                        style={{
                          paddingVertical: 10,
                          borderBottomWidth: 1,
                          borderBottomColor: theme.border,
                          gap: 4,
                        }}
                      >
                        <View style={styles.rowBetween}>
                          <Text style={{ color: theme.text, fontWeight: '700', fontSize: 14, flex: 1 }}>
                            {log.customer_name} · {log.phone_masked}
                          </Text>
                          <Text style={{ color: theme.muted, fontSize: 12 }}>{dateTime(log.dialed_at)}</Text>
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                          <View
                            style={[
                              styles.statusPill,
                              { backgroundColor: log.target_kind === 'due' ? '#DBEAFE' : '#F1F5F9' },
                            ]}
                          >
                            <Text
                              style={[
                                styles.statusPillText,
                                { color: log.target_kind === 'due' ? '#1E40AF' : '#334155' },
                              ]}
                            >
                              {log.target_kind === 'due' ? `Đến hạn ${log.contract_code}` : 'Chăm khách cũ'}
                            </Text>
                          </View>
                          <Text style={{ color: theme.muted, fontSize: 13 }}>
                            {log.staff_name} · {log.outcome_status ? formatOutcomeLabel(log.outcome_status) : 'Chưa note'}
                          </Text>
                        </View>
                        {!!log.ai_summary && (
                          <Text style={{ color: '#1D4ED8', fontSize: 13 }}>AI: {log.ai_summary}</Text>
                        )}
                        {!!log.staff_note && (
                          <Text style={{ color: theme.text, fontSize: 13 }}>{log.staff_note}</Text>
                        )}
                        {log.has_recording && (
                          <Button
                            size="sm"
                            secondary
                            label={activePlayingId === log.id ? 'Dừng nghe' : 'Nghe bản ghi'}
                            onPress={() => void listenRecording(log.id)}
                          />
                        )}
                      </View>
                    ))
                  )}
                </Card>
              </>
            ) : null}
          </>
        )}
      </KeyboardFormScrollView>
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
