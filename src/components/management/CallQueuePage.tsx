'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  LoaderCircle,
  Mic,
  PhoneCall,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  UsersRound,
} from 'lucide-react';
import {
  CALL_QUEUE_TABS,
  MAX_CALL_RECORDING_BYTES,
  DUE_CALL_OUTCOMES,
  HANDLING_STATUSES,
  WINBACK_OUTCOMES,
  WINBACK_RENTAL_TYPES,
  callRecordingExtension,
  formatOutcomeLabel,
  type CallManagerDashboard,
  type CallQueueItem,
  type CallQueueTab,
  type CallQueueWorkspace,
  type CallVoiceNoteDraft,
  type DueHandlingStatus,
  type WinbackPreviewResult,
  type WinbackRentalType,
} from '../../../shared/call-queue';
import { useManagement } from './ManagementProvider';
import { useReloadAction } from './ReloadButton';
import { formatDateTime } from '@/lib/formatters';
import { canManageCallQueue, canWorkDueCallQueue, isRestrictedCallRole } from '@/lib/management/permissions';

function plusHoursLocal(hours: number): string {
  const target = new Date(Date.now() + hours * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:${pad(target.getMinutes())}`;
}

function tomorrowMorningLocal(): string {
  const target = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T09:00`;
}

function formatMoney(value: number | null): string {
  if (value == null) return 'Chưa đối chiếu';
  return `${value.toLocaleString('vi-VN')} đ`;
}

function formatShortMonth(iso: string | null): string {
  if (!iso) return 'Chưa có';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
}

export function CallQueuePage() {
  const { accessUser, dataset, selectedStore, notify } = useManagement();
  const [mode, setMode] = useState<'sale' | 'manage'>('sale');
  const [tab, setTab] = useState<CallQueueTab | ''>('');
  const [workspaceState, setWorkspace] = useState<{key:string;data:CallQueueWorkspace}|null>(null);
  const workspaceCacheRef = useRef(new Map<string,{data:CallQueueWorkspace;loadedAt:number}>());
  const workspaceScope = JSON.stringify([accessUser?.id,accessUser?.access_role,accessUser?.scope_all,accessUser?.scope_all_read,
    accessUser?.scope_all_contracts_read,accessUser?.store_id,accessUser?.permissions,selectedStore]);
  const workspaceKey = `${workspaceScope}:${tab||'auto'}`;
  const workspace = workspaceState?.key===workspaceKey ? workspaceState.data : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Dial & result form state
  const [dialBusy, setDialBusy] = useState(false);
  const [activeDialId, setActiveDialId] = useState<number | null>(null);
  const [outcome, setOutcome] = useState('');
  const [handlingStatus, setHandlingStatus] = useState<DueHandlingStatus>('branch');
  const [promisedDate, setPromisedDate] = useState('');
  const [nextCallLocal, setNextCallLocal] = useState('');
  const [customerCondition, setCustomerCondition] = useState('');
  const [note, setNote] = useState('');
  const [aiDraft, setAiDraft] = useState<CallVoiceNoteDraft | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [recordingFile,setRecordingFile]=useState<File|null>(null);
  const [recordingConsent,setRecordingConsent]=useState(false);
  const [savedLogId,setSavedLogId]=useState<number|null>(null);
  const requestIdRef=useRef<string|null>(null);
  const [formError, setFormError] = useState('');
  const [formNotice, setFormNotice] = useState('');

  // Voice recording state (Web MediaRecorder -> Gemini 3.5 Flash-Lite)
  const [recording, setRecording] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceStarting, setVoiceStarting] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream|null>(null);
  const voiceAbortRef = useRef<AbortController|null>(null);
  const activeTargetRef = useRef('');

  // Manager dashboard state
  const [managerState, setManagerState] = useState<{scope: string; data: CallManagerDashboard} | null>(null);
  const managerData = managerState?.scope === workspaceScope ? managerState.data : null;
  const [managerLoading, setManagerLoading] = useState(false);
  const [managerError, setManagerError] = useState('');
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
  const [logStaffFilter, setLogStaffFilter] = useState('');
  const [dueOrder,setDueOrder]=useState('');
  const [dueStaff,setDueStaff]=useState('');
  const [assignBusy,setAssignBusy]=useState(false);

  const workspaceAbortRef = useRef<AbortController | null>(null);
  const workspaceReqIdRef = useRef(0);
  const managerAbortRef = useRef<AbortController | null>(null);
  const managerReqIdRef = useRef(0);

  const loadWorkspace = useCallback(
    async (force = false) => {
      workspaceAbortRef.current?.abort();
      const controller = new AbortController();
      workspaceAbortRef.current = controller;
      const reqId = ++workspaceReqIdRef.current;
      setError('');
      const cached = workspaceCacheRef.current.get(workspaceKey);
      if (cached) setWorkspace({key:workspaceKey,data:cached.data});
      if (!force && cached && Date.now()-cached.loadedAt<20_000) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (tab) params.set('tab', tab);
        if (selectedStore && selectedStore !== 'all') params.set('store', selectedStore);
        const res = await fetch(`/api/auth/call-queue?${params.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || body?.status !== 'success') {
          if (reqId===workspaceReqIdRef.current && [401,403].includes(res.status)) {
            workspaceCacheRef.current.clear();
            setWorkspace(null);
          }
          throw new Error(body?.message || 'Không tải được hàng đợi gọi khách.');
        }
        if (reqId !== workspaceReqIdRef.current) return;
        const data = body.data as CallQueueWorkspace;
        if (tab && data.tab!==tab) throw new Error('Tài khoản không còn quyền mở danh sách này.');
        const saved = {data,loadedAt:Date.now()};
        const entries = workspaceCacheRef.current;
        entries.set(workspaceKey,saved);
        entries.set(`${workspaceScope}:${data.tab}`,saved);
        while (entries.size>12) entries.delete(entries.keys().next().value!);
        setWorkspace({key:workspaceKey,data});
        setSelectedId((prev) => {
          if (prev && data.queue.some((item) => item.id === prev)) return prev;
          return data.current?.id ?? data.queue[0]?.id ?? null;
        });
      } catch (cause) {
        if ((cause as Error)?.name === 'AbortError' || reqId !== workspaceReqIdRef.current) return;
        setError(cause instanceof Error ? cause.message : 'Không tải được hàng đợi gọi.');
      } finally {
        if (reqId === workspaceReqIdRef.current) setLoading(false);
      }
    },
    [selectedStore, tab, workspaceKey, workspaceScope],
  );

  const loadManager = useCallback(async () => {
    managerAbortRef.current?.abort();
    const controller = new AbortController();
    managerAbortRef.current = controller;
    const reqId = ++managerReqIdRef.current;
    setManagerLoading(true);
    setManagerError('');
    try {
      const params = new URLSearchParams();
      if (selectedStore && selectedStore !== 'all') params.set('store', selectedStore);
      if (logStaffFilter) params.set('staff_id', logStaffFilter);
      const res = await fetch(`/api/auth/call-queue/manage?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.status !== 'success') {
        if (reqId === managerReqIdRef.current && [401, 403].includes(res.status)) setManagerState(null);
        throw new Error(body?.message || 'Không tải được màn hình quản lý gọi khách.');
      }
      if (reqId !== managerReqIdRef.current) return;
      setManagerState({scope: workspaceScope, data: body.data as CallManagerDashboard});
    } catch (cause) {
      if ((cause as Error)?.name === 'AbortError' || reqId !== managerReqIdRef.current) return;
      setManagerError(cause instanceof Error ? cause.message : 'Không tải được dữ liệu quản lý.');
    } finally {
      if (reqId === managerReqIdRef.current) setManagerLoading(false);
    }
  }, [selectedStore, logStaffFilter, workspaceScope]);

  useEffect(() => {
    return () => {
      workspaceAbortRef.current?.abort();
      managerAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  useEffect(() => {
    if (mode === 'manage') void loadManager();
  }, [mode, loadManager]);

  useReloadAction(
    useCallback(() => {
      if (mode === 'manage') void loadManager();
      else void loadWorkspace(true);
    }, [mode, loadManager, loadWorkspace]),
  );

  const currentItem: CallQueueItem | null = useMemo(() => {
    if (!workspace) return null;
    if (selectedId) {
      const found = workspace.queue.find((item) => item.id === selectedId);
      if (found) return found;
    }
    return workspace.current ?? workspace.queue[0] ?? null;
  }, [workspace, selectedId]);

  const lastResetKeyRef = useRef('');
  const currentKey = currentItem ? `${workspaceScope}:${currentItem.target_kind}:${currentItem.id}` : '';
  useLayoutEffect(() => {
    activeTargetRef.current = currentKey;
    return () => {
      activeTargetRef.current = '';
      voiceAbortRef.current?.abort();
      const recorder = recorderRef.current;
      if (recorder && recorder.state!=='inactive') {
        recorder.onstop = null;
        recorder.stop();
      }
      streamRef.current?.getTracks().forEach(track=>track.stop());
    };
  },[currentKey]);

  // Reset form only when focus customer changes
  useEffect(() => {
    if (!currentItem) {
      lastResetKeyRef.current = '';
      return;
    }
    if (lastResetKeyRef.current === currentKey) return;
    lastResetKeyRef.current = currentKey;
    setRecording(false);
    setRecordingFile(null);
    setRecordingConsent(false);
    setSavedLogId(null);
    requestIdRef.current=null;
    setActiveDialId(null);
    setAiDraft(null);
    setFormError('');
    setFormNotice('');
    setPromisedDate('');
    setNextCallLocal('');
    setNote('');
    if (currentItem.target_kind === 'due') {
      setOutcome('');
      setHandlingStatus(currentItem.handling_status);
      setCustomerCondition(currentItem.customer_condition || '');
    } else {
      setOutcome('');
      setHandlingStatus('branch');
      setCustomerCondition('');
    }
  }, [currentKey,currentItem]);

  async function handleDial(item: CallQueueItem) {
    if (dialBusy || saveBusy || recording || voiceStarting || voiceBusy) return;
    const dialTarget = currentKey;
    setDialBusy(true);
    setFormError('');
    setFormNotice('');
    try {
      const res = await fetch('/api/auth/call-queue/dial', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_kind: item.target_kind, target_id: item.id }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.status !== 'success') {
        throw new Error(body?.message || 'Không mở được cuộc gọi.');
      }
      const dial = body.data as { dial_id: number; phone: string; remaining_burst: number };
      if (activeTargetRef.current!==dialTarget) return;
      setActiveDialId(dial.dial_id);
      setFormNotice('Đã ghi nhận lượt gọi. Sau khi nói chuyện xong hãy chọn kết quả hoặc bấm micro để AI điền nhanh.');
      // Launch phone dialer without keeping raw phone in React state
      window.location.href = `tel:${dial.phone}`;
    } catch (cause) {
      if (activeTargetRef.current===dialTarget) setFormError(cause instanceof Error ? cause.message : 'Không mở được cuộc gọi.');
    } finally {
      setDialBusy(false);
    }
  }

  async function toggleVoiceRecording() {
    if (!currentItem || voiceBusy || voiceStarting || dialBusy || saveBusy) return;
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    setFormError('');
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setFormError('Trình duyệt này chưa hỗ trợ ghi âm. Bạn có thể bấm nút micro trên bàn phím hoặc nhập tay.');
      return;
    }
    const voiceTarget = currentKey;
    const controller = new AbortController();
    voiceAbortRef.current = controller;
    let stream:MediaStream|undefined;
    setVoiceStarting(true);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (controller.signal.aborted || activeTargetRef.current!==voiceTarget) {stream.getTracks().forEach(track=>track.stop());return;}
      const recordingStream = stream;
      streamRef.current = recordingStream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const chunks:Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = async () => {
        recordingStream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (!blob.size || controller.signal.aborted || activeTargetRef.current!==voiceTarget) return;
        setVoiceBusy(true);
        try {
          const fd = new FormData();
          fd.append('audio', blob, 'voice-note.webm');
          fd.append('target_kind', currentItem.target_kind);
          fd.append('customer_name', currentItem.customer_name);
          fd.append('contract_code', currentItem.contract_code);
          if (currentItem.due_amount != null) fd.append('due_amount', String(currentItem.due_amount));
          const res = await fetch('/api/auth/call-queue/voice-note', { method: 'POST', body: fd, signal:controller.signal });
          const body = await res.json().catch(() => null);
          if (!res.ok || body?.status !== 'success') {
            throw new Error(body?.message || 'AI chưa đọc được ghi chú giọng nói.');
          }
          const draft = body.data as CallVoiceNoteDraft;
          if (controller.signal.aborted || activeTargetRef.current!==voiceTarget) return;
          setAiDraft(draft);
          setOutcome(draft.outcome_status);
          if (currentItem.target_kind === 'due') {
            setHandlingStatus(draft.handling_status);
            if (draft.promised_date) setPromisedDate(draft.promised_date);
            if (draft.customer_condition) setCustomerCondition(draft.customer_condition);
          }
          if (draft.next_call_date) {
            setNextCallLocal(`${draft.next_call_date}T${draft.next_call_time || '09:00'}`);
          }
          if (draft.note) setNote(draft.note);
          setFormNotice('Đã điền sẵn kết quả từ giọng nói. Kiểm tra nhanh rồi bấm Lưu.');
        } catch (cause) {
          if (!controller.signal.aborted && activeTargetRef.current===voiceTarget) setFormError(cause instanceof Error ? cause.message : 'Không xử lý được ghi chú giọng nói.');
        } finally {
          setVoiceBusy(false);
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      stream?.getTracks().forEach(track=>track.stop());
      if (!controller.signal.aborted) setFormError('Không mở được micro. Kiểm tra quyền micro hoặc nhập tay.');
    } finally {
      setVoiceStarting(false);
    }
  }

  async function handleSaveResult() {
    if (!currentItem || currentItem.locked_by_other || saveBusy || dialBusy || recording || voiceStarting || voiceBusy) return;
    if (!outcome && !savedLogId) {
      setFormError('Chọn kết quả cuộc gọi trước khi lưu.');
      return;
    }
    if (recordingFile && !recordingConsent) {
      setFormError('Xác nhận khách đã đồng ý ghi âm và lưu bản ghi.');
      return;
    }
    setSaveBusy(true);
    setFormError('');
    let savedId=savedLogId;
    try {
      if (!savedId) {
        requestIdRef.current??=crypto.randomUUID();
        const nextCallIso = nextCallLocal ? new Date(`${nextCallLocal}:00+07:00`).toISOString() : null;
        const res = await fetch('/api/auth/call-queue/result', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_kind: currentItem.target_kind,
          target_id: currentItem.id,
          dial_id: activeDialId,
          request_id: requestIdRef.current,
          outcome_status: outcome,
          handling_status: handlingStatus,
          customer_condition: customerCondition,
          promised_date: promisedDate || null,
          next_call_at: nextCallIso,
          note,
          followup_revision: currentItem.followup_revision,
          ai_summary: aiDraft?.summary ?? null,
          ai_suggested_json: aiDraft ? (aiDraft as unknown as Record<string, unknown>) : null,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.status !== 'success' || !Number.isSafeInteger(body.data?.log_id)) {
        throw new Error(body?.message || 'Không lưu được kết quả cuộc gọi.');
      }
        savedId=Number(body.data.log_id);
        if (activeTargetRef.current===currentKey) setSavedLogId(savedId);
      }
      if (recordingFile) {
        const fileData=new FormData();
        fileData.append('audio',recordingFile);
        fileData.append('consent','confirmed');
        const response=await fetch(`/api/auth/call-queue/recording/${savedId}`,{method:'POST',body:fileData});
        const body=await response.json().catch(()=>null);
        if (!response.ok || body?.status!=='success') throw new Error(body?.message||'Không tải được bản ghi.');
      }
      notify('Đã lưu kết quả cuộc gọi và chuyển sang khách tiếp theo.');
      workspaceCacheRef.current.clear();
      if (activeTargetRef.current===currentKey) {
        lastResetKeyRef.current='';
        setSelectedId(null);
        setActiveDialId(null);
        setOutcome('');
        setNote('');
        setAiDraft(null);
        setFormNotice('');
        setPromisedDate('');
        setNextCallLocal('');
        setRecordingFile(null);
        setRecordingConsent(false);
        setSavedLogId(null);
        requestIdRef.current=null;
        await loadWorkspace(true);
      }
    } catch (cause) {
      if (activeTargetRef.current===currentKey) {
        const message=cause instanceof Error?cause.message:'Không lưu được kết quả.';
        setFormError(savedId?`Kết quả đã lưu. ${message}`:message);
      }
    } finally {
      setSaveBusy(false);
    }
  }

  async function handleAssignDue() {
    if (!dueOrder || assignBusy) return;
    setAssignBusy(true);
    setManagerError('');
    try {
      const response=await fetch('/api/auth/call-queue/manage',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'assign_due',order_id:Number(dueOrder),staff_id:dueStaff?Number(dueStaff):null})});
      const body=await response.json().catch(()=>null);
      if (!response.ok || body?.status!=='success') throw new Error(body?.message||'Không phân công được hợp đồng.');
      setDueOrder('');
      setDueStaff('');
      workspaceCacheRef.current.clear();
      notify('Đã cập nhật người phụ trách hợp đồng.');
      await loadManager();
    } catch(error) {setManagerError(error instanceof Error?error.message:'Không phân công được hợp đồng.');}
    finally {setAssignBusy(false);}
  }

  async function handlePreviewWinback() {
    setPreviewBusy(true);
    setManagerError('');
    try {
      const res = await fetch('/api/auth/call-queue/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'preview_winback',
          store_id: campStoreId ? Number(campStoreId) : null,
          rental_type: campRentalType,
          min_days_since_return: Number(campMinDays || 30),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.status !== 'success') throw new Error(body?.message || 'Không lọc được khách cũ.');
      setPreview(body.data as WinbackPreviewResult);
    } catch (cause) {
      setManagerError(cause instanceof Error ? cause.message : 'Không lọc được danh sách khách cũ.');
    } finally {
      setPreviewBusy(false);
    }
  }

  async function handleCreateCampaign() {
    if (createBusy) return;
    if (!campName.trim()) {
      setManagerError('Nhập tên đợt gọi (VD: Chăm khách cũ tháng 12).');
      return;
    }
    if (!selectedStaffIds.length) {
      setManagerError('Chọn ít nhất 1 nhân viên sale để chia danh sách.');
      return;
    }
    setCreateBusy(true);
    setManagerError('');
    try {
      const res = await fetch('/api/auth/call-queue/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_campaign',
          name: campName.trim(),
          staff_ids: selectedStaffIds,
          per_staff_limit: Number(campPerStaff || 100),
          store_id: campStoreId ? Number(campStoreId) : null,
          rental_type: campRentalType,
          min_days_since_return: Number(campMinDays || 30),
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.status !== 'success') throw new Error(body?.message || 'Không tạo được đợt gọi.');
      notify(`Đã tạo đợt gọi và chia ${body.data.assigned_count} khách cho ${selectedStaffIds.length} sale.`);
      setCampName('');
      setPreview(null);
      await loadManager();
      workspaceCacheRef.current.clear();
      if (tab==='winback') await loadWorkspace(true);
      else setTab('winback');
    } catch (cause) {
      setManagerError(cause instanceof Error ? cause.message : 'Không tạo được đợt gọi.');
    } finally {
      setCreateBusy(false);
    }
  }

  async function handleReclaim() {
    if (reclaimBusy || !reclaimFrom) return;
    setReclaimBusy(true);
    setManagerError('');
    try {
      const res = await fetch('/api/auth/call-queue/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'reassign',
          from_staff_id: Number(reclaimFrom),
          to_staff_id: reclaimTo ? Number(reclaimTo) : null,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.status !== 'success') throw new Error(body?.message || 'Không thu hồi/chuyển được khách.');
      notify(
        reclaimTo
          ? `Đã chuyển ${body.data.moved} khách chưa gọi sang nhân viên mới.`
          : `Đã thu hồi ${body.data.moved} khách chưa gọi về nguồn chung.`,
      );
      await loadManager();
    } catch (cause) {
      setManagerError(cause instanceof Error ? cause.message : 'Không thu hồi được.');
    } finally {
      setReclaimBusy(false);
    }
  }

  async function handleCampaignStatus(campaignId: number, status: 'active' | 'paused' | 'archived') {
    try {
      const res = await fetch('/api/auth/call-queue/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'update_campaign_status', campaign_id: campaignId, status }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.status !== 'success') throw new Error(body?.message || 'Không cập nhật được đợt gọi.');
      notify('Đã cập nhật trạng thái đợt gọi.');
      await loadManager();
    } catch (cause) {
      setManagerError(cause instanceof Error ? cause.message : 'Lỗi cập nhật đợt gọi.');
    }
  }

  const activeTab: CallQueueTab = (tab || workspace?.tab || 'winback') as CallQueueTab;
  const isTabTransitioning = !workspace && !error;
  const isBusyTop = mode === 'manage' ? managerLoading : loading;
  const actionPending = dialBusy || saveBusy || recording || voiceBusy || voiceStarting;
  const scopedWorkspace = workspaceState?.key.startsWith(`${workspaceScope}:`) ? workspaceState.data : null;
  const availableTabs = scopedWorkspace?.available_tabs ?? (canWorkDueCallQueue(accessUser) ? ['winback','due'] as const : ['winback'] as const);
  const selectedDue=managerData?.due_assignments?.find(row=>String(row.id)===dueOrder);

  return (
    <section className="cq-page">
      <div className="cq-hero">
        <div>
          <h1>
            HIMOTO ·{' '}
            {mode === 'manage'
              ? 'Quản lý gọi khách hàng'
              : activeTab === 'due'
                ? 'Call đến hạn & Công nợ'
                : 'Chăm khách cũ'}
          </h1>
          {(workspace?.restricted_role || isRestrictedCallRole(accessUser)) && (
            <p>Chế độ Telesale bảo mật — chỉ hiển thị khách được giao, số ẩn chống xuất data tổng.</p>
          )}
        </div>
        <div className="cq-mode-pills">
          <button
            type="button"
            className={`cq-pill ${mode === 'sale' ? 'is-active' : ''}`}
            disabled={actionPending}
            onClick={() => {if (mode === 'manage') { setMode('sale'); void loadWorkspace(); }}}
          >
            <PhoneCall size={15} /> Màn hình Sale
          </button>
          {(scopedWorkspace?.can_manage || canManageCallQueue(accessUser)) && (
            <button
              type="button"
              className={`cq-pill ${mode === 'manage' ? 'is-active' : ''}`}
              disabled={actionPending}
              onClick={() => setMode('manage')}
            >
              <UsersRound size={15} /> Màn hình Quản lý
            </button>
          )}
          <button
            type="button"
            className="cq-pill"
            disabled={isBusyTop || actionPending}
            onClick={() => (mode === 'manage' ? void loadManager() : void loadWorkspace(true))}
          >
            <RefreshCw size={15} className={isBusyTop ? 'cq-spin' : undefined} />{' '}
            {isBusyTop ? 'Đang tải…' : 'Làm mới'}
          </button>
        </div>
      </div>

      {mode === 'sale' ? (
        <>
          {availableTabs.length > 1 && (
            <div className="cq-tabs" role="tablist" aria-label="Loại danh sách gọi">
              {availableTabs.map((itemTab) => {
                const isSelected = activeTab === itemTab;
                const spinningHere = isSelected && isTabTransitioning;
                return (
                  <button
                    key={itemTab}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    disabled={actionPending}
                    className={`cq-tab-btn ${isSelected ? 'is-active' : ''}`}
                    onClick={() => {
                      if (itemTab === activeTab) return;
                      setTab(itemTab);
                      setSelectedId(null);
                    }}
                  >
                    {spinningHere && <LoaderCircle size={15} className="cq-spin" />}
                    {CALL_QUEUE_TABS[itemTab]}
                  </button>
                );
              })}
            </div>
          )}

          {error && (
            <div className="cq-banner is-error" role="alert">
              <AlertTriangle size={18} /> <span>{error}</span> <button type="button" onClick={()=>void loadWorkspace(true)}>Thử lại</button>
            </div>
          )}

          {isTabTransitioning ? (
            <div className="cq-loading-card" role="status" aria-live="polite">
              <LoaderCircle size={32} className="cq-spin" />
              <span>Đang tải danh sách {CALL_QUEUE_TABS[activeTab]}…</span>
            </div>
          ) : workspace ? (
            <>
              {workspace && (
                <div className="cq-stats-grid">
                  <div className="cq-stat-card">
                    <strong>{workspace.stats.assigned}</strong>
                    <span>{activeTab === 'due' ? 'HĐ đến hạn / quá hạn' : 'Khách được giao'}</span>
                  </div>
                  <div className="cq-stat-card">
                    <strong>{workspace.stats.pending}</strong>
                    <span>Chưa gọi</span>
                  </div>
                  <div className="cq-stat-card">
                    <strong>{workspace.stats.called_today}</strong>
                    <span>Đã gọi hôm nay</span>
                  </div>
                  <div className="cq-stat-card">
                    <strong>{workspace.stats.positive}</strong>
                    <span>{activeTab === 'due' ? 'Đã hẹn đóng' : 'Đồng ý thuê lại'}</span>
                  </div>
                </div>
              )}

              {!currentItem ? (
                <div className="cq-card">
                  <h2 style={{ margin: 0, fontSize: 18 }}>Chưa có khách cần gọi trong danh sách này</h2>
                  <p className="cq-meta">
                    {activeTab === 'winback'
                      ? 'Liên hệ quản lý để chia thêm khách cũ vào tài khoản của bạn, hoặc chuyển sang tab Call đến hạn.'
                      : 'Tuyệt vời! Hiện không còn hợp đồng đến hạn/quá hạn nào cần gọi.'}
                  </p>
                </div>
              ) : (
                <div className="cq-sale-grid">
                  <div className="cq-card cq-focus-card">
                    <div className="cq-focus-head">
                      <div>
                        <h2 className="cq-focus-title">{currentItem.customer_name}</h2>
                        <p className="cq-meta">
                          {currentItem.target_kind === 'due' ? (
                            <>
                              <strong>{currentItem.contract_code}</strong>
                              {currentItem.vehicle_plate ? ` · Xe ${currentItem.vehicle_plate}` : ''}
                              {currentItem.store_name ? ` · ${currentItem.store_name}` : ''}
                              <br />
                              Hạn: <strong>{formatShortMonth(currentItem.due_at)}</strong>
                              {currentItem.overdue_days > 0 ? ` · Quá hạn ${currentItem.overdue_days} ngày` : ' · Sắp đến hạn'}
                              {' · '}Cần đóng: <strong>{formatMoney(currentItem.due_amount)}</strong>
                              {currentItem.late_fee != null && currentItem.late_fee > 0
                                ? ` · Phí trễ: ${formatMoney(currentItem.late_fee)}`
                                : ''}
                            </>
                          ) : (
                            <>
                              {currentItem.rental_type_label}
                              {currentItem.last_rental_at ? ` · Lần thuê gần nhất ${formatShortMonth(currentItem.last_rental_at)}` : ''}
                              {currentItem.store_name ? ` · ${currentItem.store_name}` : ''}
                              {currentItem.campaign_name ? ` · Đợt: ${currentItem.campaign_name}` : ''}
                            </>
                          )}
                        </p>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {currentItem.next_call_at && (
                          <span className="cq-badge is-warning">
                            <CalendarClock size={13} /> Hẹn {formatDateTime(currentItem.next_call_at)}
                          </span>
                        )}
                        {currentItem.locked_by_other && (
                          <span className="cq-badge is-danger">Đang do {currentItem.locked_by_name} gọi</span>
                        )}
                        <span className="cq-badge">{formatOutcomeLabel(currentItem.queue_status)}</span>
                      </div>
                    </div>

                    <div className="cq-masked-phone" aria-label="Số điện thoại đã ẩn">
                      {currentItem.phone_masked}
                    </div>

                    {currentItem.last_note && (
                      <p className="cq-meta" style={{ background: '#f8fafc', padding: '8px 10px', borderRadius: 10 }}>
                        <strong>Ghi chú trước đó:</strong> {currentItem.last_note}
                      </p>
                    )}

                    <div className="cq-call-actions" style={{ marginTop: 12 }}>
                      <button
                        type="button"
                        className="cq-dial-btn"
                        disabled={actionPending || Boolean(savedLogId) || currentItem.locked_by_other}
                        onClick={() => void handleDial(currentItem)}
                      >
                        {dialBusy ? <LoaderCircle size={18} className="cq-spin" /> : <PhoneCall size={18} />}
                        {dialBusy ? 'Đang mở số…' : 'Gọi khách'}
                      </button>

                      <button
                        type="button"
                        className={`cq-voice-btn ${recording ? 'is-recording' : ''}`}
                        disabled={voiceBusy || voiceStarting || dialBusy || saveBusy || Boolean(savedLogId)}
                        onClick={() => void toggleVoiceRecording()}
                      >
                        {voiceBusy ? (
                          <LoaderCircle size={17} className="cq-spin" />
                        ) : recording ? (
                          <Square size={16} />
                        ) : (
                          <Mic size={17} />
                        )}
                        {voiceBusy ? 'AI đang đọc…' : recording ? 'Dừng đọc' : 'Đọc giọng nói · AI điền form'}
                      </button>

                      {currentItem.target_kind === 'due' && (
                        <>
                          <Link href="/contracts/due" className="mg-button">
                            Mở HĐ đến hạn
                          </Link>
                          <Link href="/debt-reminders" className="mg-button">
                            Gửi nhắc nợ / QR
                          </Link>
                        </>
                      )}
                    </div>

                {formError && (
                  <div className="cq-banner is-error" style={{ marginTop: 12 }} role="alert">
                    <AlertTriangle size={17} /> <span>{formError}</span>
                  </div>
                )}
                {formNotice && (
                  <div className="cq-banner is-success" style={{ marginTop: 12 }} role="status">
                    <CheckCircle2 size={17} /> <span>{formNotice}</span>
                  </div>
                )}
                {aiDraft?.summary && (
                  <div className="cq-banner is-ai" style={{ marginTop: 10 }}>
                    <Sparkles size={17} />
                    <span>
                      <strong>Tóm tắt nhanh:</strong> {aiDraft.summary}
                    </span>
                  </div>
                )}

                <hr style={{ border: 0, borderTop: '1px solid #e2e8f0', margin: '16px 0' }} />

                <div>
                  <strong style={{ fontSize: 14, color: '#0f172a' }}>Kết quả cuộc gọi</strong>
                  <div className="cq-outcome-grid">
                    {Object.entries(currentItem.target_kind === 'due' ? DUE_CALL_OUTCOMES : WINBACK_OUTCOMES).map(
                      ([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          className={`cq-chip ${outcome === key ? 'is-selected' : ''}`}
                          onClick={() => {
                            setOutcome(key);
                            if (key === 'callback' && !nextCallLocal) setNextCallLocal(plusHoursLocal(2));
                          }}
                        >
                          {label}
                        </button>
                      ),
                    )}
                  </div>
                </div>

                {currentItem.target_kind === 'due' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                    <div className="cq-field">
                      <label htmlFor="cq-handling">Hướng xử lý</label>
                      <select
                        id="cq-handling"
                        value={handlingStatus}
                        onChange={(e) => setHandlingStatus(e.target.value as DueHandlingStatus)}
                      >
                        {Object.entries(HANDLING_STATUSES).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="cq-field">
                      <label htmlFor="cq-promised-date">Ngày khách hẹn đóng tiền</label>
                      <input
                        id="cq-promised-date"
                        type="date"
                        value={promisedDate}
                        onChange={(e) => setPromisedDate(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {currentItem.target_kind === 'due' && (
                  <div className="cq-field">
                    <label htmlFor="cq-condition">Tình trạng khách</label>
                    <input
                      id="cq-condition"
                      value={customerCondition}
                      maxLength={300}
                      placeholder="VD: Khách hẹn thứ 6 nhận lương chuyển khoản gia hạn"
                      onChange={(e) => setCustomerCondition(e.target.value)}
                    />
                  </div>
                )}

                <div className="cq-field">
                  <div className="cq-row-between">
                    <label htmlFor="cq-next-call">Hẹn gọi lại (tùy chọn)</label>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="cq-chip" onClick={() => setNextCallLocal(plusHoursLocal(2))}>
                        +2 giờ
                      </button>
                      <button type="button" className="cq-chip" onClick={() => setNextCallLocal(tomorrowMorningLocal())}>
                        9h ngày mai
                      </button>
                      {nextCallLocal && (
                        <button type="button" className="cq-chip" onClick={() => setNextCallLocal('')}>
                          Xóa hẹn
                        </button>
                      )}
                    </div>
                  </div>
                  <input
                    id="cq-next-call"
                    type="datetime-local"
                    value={nextCallLocal}
                    onChange={(e) => setNextCallLocal(e.target.value)}
                  />
                </div>

                <div className="cq-field">
                  <label htmlFor="cq-note">Ghi chú cuộc gọi</label>
                  <textarea
                    id="cq-note"
                    rows={3}
                    maxLength={2000}
                    placeholder="Ghi ngắn nội dung trao đổi hoặc bấm nút Đọc giọng nói để AI tự điền…"
                    value={note}
                    disabled={Boolean(savedLogId) || voiceBusy || saveBusy}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </div>

                {workspace?.can_attach_recording && <div className="cq-field">
                  <label htmlFor="cq-recording">Đính kèm bản ghi cuộc gọi · Tùy chọn</label>
                  <input key={currentKey} id="cq-recording" type="file" accept="audio/*,.m4a,.mp3,.wav,.ogg,.aac,.amr,.3gp"
                    disabled={saveBusy} onChange={event=>{
                      const file=event.target.files?.[0]||null;
                      setRecordingConsent(false);
                      setFormError('');
                      if (file && (!callRecordingExtension(file.name)||file.size>MAX_CALL_RECORDING_BYTES)) {
                        event.target.value='';
                        setRecordingFile(null);
                        setFormError('Chọn tệp âm thanh hợp lệ, tối đa 4 MB.');
                      } else setRecordingFile(file);
                    }}/>
                  {recordingFile && <label><input type="checkbox" checked={recordingConsent} disabled={saveBusy}
                    onChange={event=>setRecordingConsent(event.target.checked)}/> Khách đã đồng ý ghi âm và lưu bản ghi</label>}
                  {recordingFile && <button type="button" disabled={saveBusy} onClick={()=>{
                    const input=document.getElementById('cq-recording') as HTMLInputElement|null;
                    if(input)input.value='';
                    setRecordingFile(null);setRecordingConsent(false);setFormError('');
                  }}>Bỏ tệp đính kèm</button>}
                </div>}

                <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                  <button
                    type="button"
                    className="cq-dial-btn"
                    style={{ background: '#0f172a', boxShadow: 'none' }}
                    disabled={actionPending || (!outcome&&!savedLogId) || currentItem.locked_by_other || Boolean(recordingFile&&!recordingConsent)}
                    onClick={() => void handleSaveResult()}
                  >
                    {saveBusy ? 'Đang lưu…' : savedLogId ? recordingFile?'Thử lưu bản ghi':'Qua khách tiếp' : 'Lưu kết quả & Qua khách tiếp'}
                  </button>
                </div>
              </div>

              <div className="cq-card">
                <div className="cq-row-between">
                  <h2 style={{ margin: 0, fontSize: 16 }}>
                    Cần gọi tiếp ({workspace?.queue.length || 0}
                    {workspace && workspace.total_in_queue > workspace.queue.length ? ` / ${workspace.total_in_queue}` : ''})
                  </h2>
                  {workspace && workspace.stats.callback_due > 0 && (
                    <span className="cq-badge is-warning">{workspace.stats.callback_due} lịch hẹn tới giờ</span>
                  )}
                </div>
                <div className="cq-queue-list">
                  {workspace?.queue.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`cq-queue-item ${currentItem.id === item.id ? 'is-selected' : ''} ${item.locked_by_other ? 'is-locked' : ''}`}
                      onClick={() => setSelectedId(item.id)}
                      disabled={actionPending}
                    >
                      <div className="cq-row-between">
                        <strong style={{ fontSize: 14.5, color: '#0f172a' }}>{item.customer_name}</strong>
                        <span
                          className={`cq-badge ${
                            item.locked_by_other
                              ? 'is-danger'
                              : item.queue_status === 'callback'
                                ? 'is-warning'
                                : item.queue_status === 'agreed'
                                  ? 'is-success'
                                  : ''
                          }`}
                        >
                          {item.locked_by_other
                            ? `${item.locked_by_name} đang gọi`
                            : formatOutcomeLabel(item.queue_status)}
                        </span>
                      </div>
                      <div style={{ fontSize: 13, color: '#475569' }}>
                        <code>{item.phone_masked}</code>
                        {item.target_kind === 'due'
                          ? ` · ${item.contract_code}${item.overdue_days > 0 ? ` · Quá hạn ${item.overdue_days}d` : ' · Đến hạn'}`
                          : ` · ${item.rental_type_label}${item.attempt_count > 0 ? ` · Đã gọi ${item.attempt_count} lần` : ''}`}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
            </>
          ) : null}
        </>
      ) : (
        /* Manager View */
        <>
          {managerError && (
            <div className="cq-banner is-error" role="alert">
              <AlertTriangle size={18} /> <span>{managerError}</span>
            </div>
          )}

          {managerLoading && !managerData ? (
            <div className="cq-loading-card" role="status" aria-live="polite">
              <LoaderCircle size={32} className="cq-spin" />
              <span>Đang tải màn hình quản lý gọi khách…</span>
            </div>
          ) : (
            <>

          {!!managerData?.due_assignments?.length && <div className="cq-card">
            <h2>Phân công gọi đến hạn</h2>
            <div className="cq-fields">
              <label className="cq-field">Hợp đồng<select value={dueOrder} disabled={assignBusy} onChange={event=>{
                const selected=managerData.due_assignments?.find(row=>String(row.id)===event.target.value);
                setDueOrder(event.target.value);setDueStaff(selected?.assigned_staff_id ? String(selected.assigned_staff_id) : '');
              }}><option value="">Chọn hợp đồng</option>{managerData.due_assignments.map(row=>
                <option key={row.id} value={row.id}>{row.code} · {row.customer_name}{row.assigned_staff_name?` · ${row.assigned_staff_name}`:''}</option>)}</select></label>
              <label className="cq-field">Nhân viên<select value={dueStaff} disabled={!selectedDue||assignBusy} onChange={event=>setDueStaff(event.target.value)}>
                <option value="">Chưa phân công</option>{managerData.staff_options.filter(staff=>staff.can_call_due &&
                  (staff.all_stores||staff.store_id===selectedDue?.store_id)).map(staff=><option key={staff.id} value={staff.id}>{staff.name}</option>)}</select></label>
            </div>
            <button type="button" className="cq-dial-btn" disabled={!dueOrder||assignBusy} onClick={()=>void handleAssignDue()}>{assignBusy?'Đang lưu…':'Lưu phân công'}</button>
          </div>}

          {managerData && managerData.audit_alerts.length > 0 && (
            <div className="cq-banner is-warn" role="alert">
              <ShieldAlert size={20} />
              <div>
                <strong>Cảnh báo mở số bất thường ({managerData.audit_alerts.length} tài khoản):</strong>
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                  {managerData.audit_alerts.map((alert) => (
                    <li key={alert.staff_id}>
                      <strong>{alert.staff_name}</strong>: {alert.reason} (hôm nay đã mở {alert.dials_today} lượt)
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {managerData && (
            <div className="cq-stats-grid">
              <div className="cq-stat-card">
                <strong>{managerData.due_summary.total_due}</strong>
                <span>HĐ đến hạn / quá hạn</span>
              </div>
              <div className="cq-stat-card">
                <strong>{managerData.due_summary.called_today}</strong>
                <span>HĐ đến hạn đã gọi hôm nay</span>
              </div>
              <div className="cq-stat-card">
                <strong>{managerData.due_summary.promised}</strong>
                <span>HĐ đã hẹn thanh toán</span>
              </div>
              <div className="cq-stat-card">
                <strong>{managerData.campaigns.filter((c) => c.status === 'active').length}</strong>
                <span>Đợt chăm khách cũ đang chạy</span>
              </div>
            </div>
          )}

          <div className="cq-manager-grid">
            <div className="cq-card">
              <h2 style={{ margin: '0 0 8px', fontSize: 17 }}>Tạo đợt Chăm khách cũ & Chia Sale</h2>
              <p className="cq-meta">
                Tự động loại khách đang thuê xe, khách Blacklist, nợ xấu và khách đang được sale khác gọi.
              </p>

              <div className="cq-field">
                <label htmlFor="cq-camp-name">Tên đợt gọi</label>
                <input
                  id="cq-camp-name"
                  placeholder="VD: Chăm khách cũ truyền thống tháng 12"
                  value={campName}
                  onChange={(e) => setCampName(e.target.value)}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                <div className="cq-field">
                  <label htmlFor="cq-camp-type">Loại hợp đồng cũ</label>
                  <select
                    id="cq-camp-type"
                    value={campRentalType}
                    onChange={(e) => setCampRentalType(e.target.value as WinbackRentalType)}
                  >
                    {Object.entries(WINBACK_RENTAL_TYPES).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="cq-field">
                  <label htmlFor="cq-camp-days">Đã trả xe tối thiểu (ngày)</label>
                  <input
                    id="cq-camp-days"
                    type="number"
                    min={0}
                    max={3650}
                    value={campMinDays}
                    onChange={(e) => setCampMinDays(e.target.value)}
                  />
                </div>
              </div>

              <div className="cq-outcome-grid" style={{ marginTop: 8 }}>
                {[30, 90, 180, 365].map((days) => (
                  <button
                    key={days}
                    type="button"
                    className={`cq-chip ${campMinDays === String(days) ? 'is-selected' : ''}`}
                    onClick={() => setCampMinDays(String(days))}
                  >
                    &ge; {days} ngày
                  </button>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                <div className="cq-field">
                  <label htmlFor="cq-camp-store">Cơ sở lọc nguồn</label>
                  <select id="cq-camp-store" value={campStoreId} onChange={(e) => setCampStoreId(e.target.value)}>
                    <option value="">Tất cả cơ sở trong phạm vi</option>
                    {dataset?.stores.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="cq-field">
                  <label htmlFor="cq-camp-limit">Định mức khách / 1 sale</label>
                  <input
                    id="cq-camp-limit"
                    type="number"
                    min={1}
                    max={500}
                    value={campPerStaff}
                    onChange={(e) => setCampPerStaff(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="mg-button"
                  disabled={previewBusy}
                  onClick={() => void handlePreviewWinback()}
                >
                  {previewBusy ? 'Đang lọc nguồn khách…' : 'Kiểm tra số khách phù hợp'}
                </button>
                {preview && (
                  <p className="cq-meta" style={{ marginTop: 8 }}>
                    Có <strong>{preview.eligible_count.toLocaleString('vi-VN')}</strong> khách cũ sạch sẵn sàng chia
                    {preview.sample.length > 0 && ` (VD: ${preview.sample.slice(0, 3).map((s) => `${s.customer_name} ${s.phone_masked}`).join(', ')})`}.
                  </p>
                )}
              </div>

              <div className="cq-field">
                <label>Chọn nhân viên Sale nhận danh sách ({selectedStaffIds.length} đã chọn)</label>
                <div className="cq-staff-checklist">
                  {managerData?.staff_options.map((s) => {
                    const checked = selectedStaffIds.includes(s.id);
                    return (
                      <label key={s.id} className={`cq-staff-check ${checked ? 'is-checked' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedStaffIds((prev) =>
                              e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id),
                            )
                          }
                        />
                        <span>
                          <strong>{s.name}</strong>
                          <br />
                          <small style={{ color: '#64748b' }}>
                            {s.access_role === 'telesale_queue' ? 'Telesale (Khóa data tổng)' : s.store_name || s.login_name}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="cq-dial-btn"
                  disabled={createBusy}
                  onClick={() => void handleCreateCampaign()}
                >
                  {createBusy ? 'Đang tạo & chia danh sách…' : 'Tạo đợt gọi & Chia danh sách'}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="cq-card">
                <h2 style={{ margin: '0 0 8px', fontSize: 17 }}>Thu hồi / Chuyển giao khách chưa gọi</h2>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
                  <div className="cq-field">
                    <label htmlFor="cq-reclaim-from">Thu hồi từ sale</label>
                    <select id="cq-reclaim-from" value={reclaimFrom} onChange={(e) => setReclaimFrom(e.target.value)}>
                      <option value="">Chọn nhân viên…</option>
                      {managerData?.staff_stats.map((s) => (
                        <option key={s.staff_id} value={String(s.staff_id)}>
                          {s.staff_name} (còn {s.pending})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="cq-field">
                    <label htmlFor="cq-reclaim-to">Chuyển cho sale (trống = trả về nguồn)</label>
                    <select id="cq-reclaim-to" value={reclaimTo} onChange={(e) => setReclaimTo(e.target.value)}>
                      <option value="">Trả về nguồn chung</option>
                      {managerData?.staff_options.map((s) => (
                        <option key={s.id} value={String(s.id)}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div style={{ marginTop: 12 }}>
                  <button
                    type="button"
                    className="mg-button"
                    disabled={reclaimBusy || !reclaimFrom}
                    onClick={() => void handleReclaim()}
                  >
                    {reclaimBusy ? 'Đang xử lý…' : reclaimTo ? 'Chuyển giao ngay' : 'Thu hồi về nguồn'}
                  </button>
                </div>
              </div>

              <div className="cq-card">
                <h2 style={{ margin: '0 0 10px', fontSize: 17 }}>Các đợt gọi đã tạo</h2>
                {managerLoading && !managerData ? (
                  <p>Đang tải…</p>
                ) : !managerData?.campaigns.length ? (
                  <p className="cq-meta">Chưa có đợt gọi chăm khách cũ nào.</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {managerData.campaigns.map((camp) => (
                      <div key={camp.id} style={{ border: '1px solid #e2e8f0', borderRadius: 12, padding: 12 }}>
                        <div className="cq-row-between">
                          <strong>{camp.name}</strong>
                          <span className={`cq-badge ${camp.status === 'active' ? 'is-success' : 'is-warning'}`}>
                            {camp.status === 'active' ? 'Đang chạy' : camp.status === 'paused' ? 'Tạm dừng' : 'Đã đóng'}
                          </span>
                        </div>
                        <p className="cq-meta">
                          Tổng {camp.total} · Còn {camp.pending} · Đã gọi {camp.called} · Đồng ý{' '}
                          <strong>{camp.agreed}</strong> · Hẹn lại {camp.callback}
                        </p>
                        <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                          {camp.status === 'active' ? (
                            <button
                              type="button"
                              className="mg-button"
                              onClick={() => void handleCampaignStatus(camp.id, 'paused')}
                            >
                              Tạm dừng
                            </button>
                          ) : camp.status === 'paused' ? (
                            <button
                              type="button"
                              className="mg-button"
                              onClick={() => void handleCampaignStatus(camp.id, 'active')}
                            >
                              Mở lại
                            </button>
                          ) : null}
                          {camp.status !== 'archived' && (
                            <button
                              type="button"
                              className="mg-button"
                              onClick={() => void handleCampaignStatus(camp.id, 'archived')}
                            >
                              Đóng đợt
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="cq-card">
            <h2 style={{ margin: '0 0 10px', fontSize: 17 }}>Tiến độ theo từng Sale</h2>
            <div className="mg-table-scroll">
              <table className="mg-table">
                <thead>
                  <tr>
                    <th>Nhân viên</th>
                    <th>Được giao</th>
                    <th>Còn tồn</th>
                    <th>Gọi hôm nay</th>
                    <th>Tổng đã note</th>
                    <th>Đồng ý</th>
                    <th>Mở số hôm nay</th>
                    <th>Mở chưa note (30p)</th>
                  </tr>
                </thead>
                <tbody>
                  {managerData?.staff_stats.map((s) => (
                    <tr key={s.staff_id}>
                      <td>
                        <strong>{s.staff_name}</strong>
                        <br />
                        <small>{s.store_name || s.login_name}</small>
                      </td>
                      <td>{s.assigned}</td>
                      <td>{s.pending}</td>
                      <td>{s.called_today}</td>
                      <td>{s.total_called}</td>
                      <td>
                        <strong>{s.agreed}</strong>
                      </td>
                      <td>{s.dials_today}</td>
                      <td>
                        {s.unlogged_dials_recent >= 4 ? (
                          <span className="cq-badge is-danger">{s.unlogged_dials_recent}</span>
                        ) : (
                          s.unlogged_dials_recent
                        )}
                      </td>
                    </tr>
                  ))}
                  {!managerData?.staff_stats.length && (
                    <tr>
                      <td colSpan={8}>Chưa có dữ liệu gọi khách.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="cq-card">
            <div className="cq-row-between" style={{ marginBottom: 10 }}>
              <h2 style={{ margin: 0, fontSize: 17 }}>Nhật ký cuộc gọi gần nhất</h2>
              <select
                aria-label="Lọc nhật ký theo sale"
                value={logStaffFilter}
                onChange={(e) => setLogStaffFilter(e.target.value)}
                style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid #cbd5e1' }}
              >
                <option value="">Tất cả nhân viên</option>
                {managerData?.staff_options.map((s) => (
                  <option key={s.id} value={String(s.id)}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="mg-table-scroll">
              <table className="mg-table">
                <thead>
                  <tr>
                    <th>Thời gian</th>
                    <th>Nhân viên</th>
                    <th>Nghiệp vụ</th>
                    <th>Khách hàng</th>
                    <th>SĐT (ẩn)</th>
                    <th>Kết quả</th>
                    <th>Nội dung / AI tóm tắt</th>
                  </tr>
                </thead>
                <tbody>
                  {managerData?.recent_logs.map((log) => (
                    <tr key={log.id}>
                      <td>{formatDateTime(log.dialed_at)}</td>
                      <td>{log.staff_name}</td>
                      <td>
                        <span className={`cq-badge ${log.target_kind === 'due' ? 'is-info' : ''}`}>
                          {log.target_kind === 'due' ? `Đến hạn ${log.contract_code}` : 'Chăm khách cũ'}
                        </span>
                      </td>
                      <td>{log.customer_name}</td>
                      <td>
                        <code>{log.phone_masked}</code>
                      </td>
                      <td>
                        {log.outcome_status ? (
                          <span className="cq-badge">{formatOutcomeLabel(log.outcome_status)}</span>
                        ) : (
                          <span className="cq-badge is-warning">Chưa note</span>
                        )}
                      </td>
                      <td>
                        {log.ai_summary && (
                          <div style={{ fontSize: 12.5, color: '#1d4ed8', marginBottom: 4 }}>
                            <strong>AI:</strong> {log.ai_summary}
                          </div>
                        )}
                        {log.staff_note || '—'}
                        {log.has_recording && <audio controls preload="none" aria-label={`Bản ghi cuộc gọi ${log.customer_name}`} src={`/api/auth/call-queue/recording/${log.id}`} />}
                      </td>
                    </tr>
                  ))}
                  {!managerData?.recent_logs.length && (
                    <tr>
                      <td colSpan={7}>Chưa có cuộc gọi nào được ghi nhận.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
