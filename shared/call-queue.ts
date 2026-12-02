/** Shared Call Queue contracts, masking helpers and runtime validators (Web, Server & Mobile). */
import { CONTACT_STATUSES, HANDLING_STATUSES } from './collection-report';

export type CallQueueTab = 'winback' | 'due';
export const CALL_QUEUE_TABS: Record<CallQueueTab, string> = {
  winback: 'Chăm khách cũ',
  due: 'Call đến hạn',
};

export const MAX_CALL_RECORDING_BYTES = 4 * 1024 * 1024;
export const CALL_RECORDING_TYPES = {
  m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
  aac: 'audio/aac', amr: 'audio/amr', '3gp': 'audio/3gpp',
} as const;

export function callRecordingExtension(name: string): keyof typeof CALL_RECORDING_TYPES | null {
  const extension = name.split('.').pop()?.toLowerCase() || '';
  return Object.hasOwn(CALL_RECORDING_TYPES,extension) ? extension as keyof typeof CALL_RECORDING_TYPES : null;
}

export const WINBACK_OUTCOMES = {
  agreed: 'Đồng ý thuê lại',
  callback: 'Quan tâm · Hẹn gọi lại',
  no_answer: 'Không nghe máy',
  invalid_number: 'Thuê bao / Sai số',
  rejected: 'Từ chối',
} as const;
export type WinbackOutcome = keyof typeof WINBACK_OUTCOMES;

export const CALL_ASSIGNMENT_STATUSES = {
  pending: 'Chưa gọi',
  callback: 'Hẹn gọi lại',
  no_answer: 'Không nghe máy',
  agreed: 'Đồng ý',
  rejected: 'Từ chối',
  invalid_number: 'Sai số',
  completed: 'Hoàn tất',
} as const;
export type CallAssignmentStatus = keyof typeof CALL_ASSIGNMENT_STATUSES;

export const WINBACK_RENTAL_TYPES = {
  traditional: 'Thuê truyền thống',
  ownership: 'Thuê sở hữu',
  all: 'Tất cả loại HĐ',
} as const;
export type WinbackRentalType = keyof typeof WINBACK_RENTAL_TYPES;

export const DUE_CALL_OUTCOMES = {
  promised: 'Hẹn thanh toán',
  contacted: 'Đã liên hệ',
  unreachable: 'Không nghe máy',
} as const;
export type DueCallOutcome = keyof typeof DUE_CALL_OUTCOMES;

export type DueHandlingStatus = keyof typeof HANDLING_STATUSES;
export { CONTACT_STATUSES, HANDLING_STATUSES };

/** Mask a phone number so middle digits are never exposed on list/queue responses. */
export function maskPhoneNumber(raw: string | null | undefined): string {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (!digits) return 'Chưa có SĐT';
  if (digits.length <= 4) return `*** ${digits.slice(-2)}`;
  if (digits.length <= 6) return `${digits.slice(0, 2)}* *** ${digits.slice(-2)}`;
  return `${digits.slice(0, 3)}* *** ${digits.slice(-3)}`;
}

/** Normalize raw phone number for tel: dialing (digits with optional leading +). */
export function normalizeDialPhone(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  const plus = trimmed.startsWith('+') ? '+' : '';
  const digits = trimmed.replace(/\D+/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  return `${plus}${digits}`;
}

export interface CallQueueStats {
  assigned: number;
  pending: number;
  called_today: number;
  positive: number;
  callback_due: number;
}

export interface CallQueueItem {
  id: number; // assignment_id for winback, order_id for due
  target_kind: CallQueueTab;
  customer_id: number | null;
  order_id: number | null;
  campaign_id: number | null;
  campaign_name: string;
  customer_name: string;
  phone_masked: string;
  store_id: number | null;
  store_name: string;
  queue_status: CallAssignmentStatus;
  attempt_count: number;
  last_outcome: string;
  last_note: string;
  next_call_at: string | null;
  last_called_at: string | null;
  // Winback metadata
  rental_type_label: string;
  last_rental_at: string | null;
  // Due/Overdue metadata
  contract_code: string;
  vehicle_plate: string;
  due_at: string | null;
  overdue_days: number;
  due_amount: number | null;
  late_fee: number | null;
  contact_status: keyof typeof CONTACT_STATUSES;
  handling_status: keyof typeof HANDLING_STATUSES;
  customer_condition: string;
  followup_revision: number;
  assigned_staff_name: string;
  locked_by_other: boolean;
  locked_by_name: string;
}

export interface CallQueueWorkspace {
  tab: CallQueueTab;
  available_tabs: CallQueueTab[];
  can_manage: boolean;
  restricted_role: boolean;
  can_attach_recording?: boolean;
  stats: CallQueueStats;
  current: CallQueueItem | null;
  queue: CallQueueItem[];
  total_in_queue: number;
  read_at: string;
}

export interface CallDialResult {
  dial_id: number;
  target_kind: CallQueueTab;
  target_id: number;
  phone: string;
  phone_masked: string;
  dialed_at: string;
  remaining_burst: number;
  call_mode: 'sim' | 'voip';
}

export interface CallSaveInput {
  target_kind: CallQueueTab;
  target_id: number;
  dial_id?: number | null;
  request_id?: string;
  outcome_status: string;
  handling_status?: DueHandlingStatus;
  customer_condition?: string;
  promised_date?: string | null;
  next_call_at?: string | null;
  note: string;
  followup_revision?: number;
  ai_summary?: string | null;
  ai_suggested_json?: Record<string, unknown> | null;
}

export interface CallSaveResult {
  log_id: number;
  target_kind: CallQueueTab;
  target_id: number;
  queue_status: CallAssignmentStatus;
  followup_revision?: number;
  saved_at: string;
}

export interface CallVoiceNoteDraft {
  target_kind: CallQueueTab;
  outcome_status: string;
  handling_status: DueHandlingStatus;
  promised_date: string;
  next_call_date: string;
  next_call_time: string;
  customer_condition: string;
  summary: string;
  note: string;
  model: string;
}

export interface CallCampaignSummary {
  id: number;
  kind: CallQueueTab;
  name: string;
  store_id: number | null;
  store_name: string;
  status: string;
  rental_type: WinbackRentalType;
  min_days_since_return: number;
  total: number;
  pending: number;
  called: number;
  agreed: number;
  callback: number;
  no_answer: number;
  rejected: number;
  created_by_name: string;
  created_at: string;
}

export interface CallStaffPerformance {
  staff_id: number;
  staff_name: string;
  login_name: string;
  access_role: string;
  store_name: string;
  assigned: number;
  pending: number;
  called_today: number;
  total_called: number;
  agreed: number;
  callback: number;
  dials_today: number;
  unlogged_dials_recent: number;
}

export interface CallAuditAlert {
  staff_id: number;
  staff_name: string;
  dials_last_30m: number;
  unlogged_dials_30m: number;
  dials_today: number;
  last_dialed_at: string;
  reason: string;
}

export interface CallRecentLog {
  id: number;
  target_kind: CallQueueTab;
  target_id: number;
  customer_name: string;
  contract_code: string;
  phone_masked: string;
  has_recording?: boolean;
  staff_id: number;
  staff_name: string;
  store_name: string;
  call_mode: string;
  disposition: string;
  outcome_status: string;
  staff_note: string;
  ai_summary: string;
  next_call_at: string | null;
  promised_date: string | null;
  dialed_at: string;
}

export interface CallStaffOption {
  id: number;
  name: string;
  login_name: string;
  access_role: string;
  store_id: number | null;
  store_name: string;
  can_call_due?: boolean;
  all_stores?: boolean;
}

export interface CallManagerDashboard {
  campaigns: CallCampaignSummary[];
  staff_stats: CallStaffPerformance[];
  staff_options: CallStaffOption[];
  recent_logs: CallRecentLog[];
  audit_alerts: CallAuditAlert[];
  due_assignments?: { id: number; code: string; customer_name: string; store_id: number; assigned_staff_id: number | null; assigned_staff_name: string }[];
  due_summary: {
    total_due: number;
    called_today: number;
    promised: number;
    uncontacted: number;
  };
  read_at: string;
}

export interface WinbackPreviewResult {
  eligible_count: number;
  sample: {
    customer_id: number;
    customer_name: string;
    phone_masked: string;
    store_name: string;
    rental_type_label: string;
    last_rental_at: string | null;
  }[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNullableStr = (v: unknown): v is string | null => v === null || typeof v === 'string';
const isNullableNum = (v: unknown): v is number | null => v === null || isNum(v);

export function isCallQueueItem(v: unknown): v is CallQueueItem {
  if (!isObj(v)) return false;
  // Security invariant: raw phone numbers must NEVER appear on list/queue DTOs.
  if ('phone' in v || 'customer_phone' in v) return false;
  return (
    isNum(v.id) &&
    (v.target_kind === 'winback' || v.target_kind === 'due') &&
    isNullableNum(v.customer_id) &&
    isNullableNum(v.order_id) &&
    isNullableNum(v.campaign_id) &&
    isStr(v.campaign_name) &&
    isStr(v.customer_name) &&
    isStr(v.phone_masked) &&
    isNullableNum(v.store_id) &&
    isStr(v.store_name) &&
    isStr(v.queue_status) &&
    isNum(v.attempt_count) &&
    isStr(v.last_outcome) &&
    isStr(v.last_note) &&
    isNullableStr(v.next_call_at) &&
    isNullableStr(v.last_called_at) &&
    isStr(v.rental_type_label) &&
    isNullableStr(v.last_rental_at) &&
    isStr(v.contract_code) &&
    isStr(v.vehicle_plate) &&
    isNullableStr(v.due_at) &&
    isNum(v.overdue_days) &&
    isNullableNum(v.due_amount) &&
    isNullableNum(v.late_fee) &&
    isStr(v.contact_status) &&
    isStr(v.handling_status) &&
    isStr(v.customer_condition) &&
    isNum(v.followup_revision) &&
    isStr(v.assigned_staff_name) &&
    typeof v.locked_by_other === 'boolean' &&
    isStr(v.locked_by_name)
  );
}

export function isCallQueueWorkspace(v: unknown): v is CallQueueWorkspace {
  return (
    isObj(v) &&
    (v.tab === 'winback' || v.tab === 'due') &&
    Array.isArray(v.available_tabs) &&
    typeof v.can_manage === 'boolean' &&
    typeof v.restricted_role === 'boolean' &&
    isObj(v.stats) &&
    isNum(v.stats.assigned) &&
    isNum(v.stats.pending) &&
    isNum(v.stats.called_today) &&
    isNum(v.stats.positive) &&
    isNum(v.stats.callback_due) &&
    (v.current === null || isCallQueueItem(v.current)) &&
    Array.isArray(v.queue) &&
    v.queue.every(isCallQueueItem) &&
    isNum(v.total_in_queue) &&
    isStr(v.read_at)
  );
}

export function isCallDialResult(v: unknown): v is CallDialResult {
  return (
    isObj(v) &&
    isNum(v.dial_id) &&
    (v.target_kind === 'winback' || v.target_kind === 'due') &&
    isNum(v.target_id) &&
    isStr(v.phone) &&
    isStr(v.phone_masked) &&
    isStr(v.dialed_at) &&
    isNum(v.remaining_burst) &&
    (v.call_mode === 'sim' || v.call_mode === 'voip')
  );
}

export function isCallSaveResult(v: unknown): v is CallSaveResult {
  return (
    isObj(v) &&
    isNum(v.log_id) &&
    (v.target_kind === 'winback' || v.target_kind === 'due') &&
    isNum(v.target_id) &&
    isStr(v.queue_status) &&
    isStr(v.saved_at)
  );
}

export function isCallVoiceNoteDraft(v: unknown): v is CallVoiceNoteDraft {
  return (
    isObj(v) &&
    (v.target_kind === 'winback' || v.target_kind === 'due') &&
    isStr(v.outcome_status) &&
    isStr(v.handling_status) &&
    isStr(v.promised_date) &&
    isStr(v.next_call_date) &&
    isStr(v.next_call_time) &&
    isStr(v.customer_condition) &&
    isStr(v.summary) &&
    isStr(v.note) &&
    isStr(v.model)
  );
}

export function isCallManagerDashboard(v: unknown): v is CallManagerDashboard {
  return (
    isObj(v) &&
    Array.isArray(v.campaigns) &&
    Array.isArray(v.staff_stats) &&
    Array.isArray(v.staff_options) &&
    Array.isArray(v.recent_logs) &&
    v.recent_logs.every((item) => isObj(item) && !('phone' in item) && isStr(item.phone_masked)) &&
    Array.isArray(v.audit_alerts) &&
    (v.due_assignments===undefined || Array.isArray(v.due_assignments) && v.due_assignments.every(row=>isObj(row)&&isNum(row.id)&&isStr(row.code)&&isStr(row.customer_name)&&isNum(row.store_id)&&isNullableNum(row.assigned_staff_id)&&isStr(row.assigned_staff_name))) &&
    isObj(v.due_summary) &&
    isStr(v.read_at)
  );
}

export function isWinbackPreviewResult(v: unknown): v is WinbackPreviewResult {
  return (
    isObj(v) &&
    isNum(v.eligible_count) &&
    Array.isArray(v.sample) &&
    v.sample.every((item) => isObj(item) && !('phone' in item) && isStr(item.phone_masked))
  );
}

export function formatOutcomeLabel(outcome: string): string {
  if (outcome in WINBACK_OUTCOMES) return WINBACK_OUTCOMES[outcome as WinbackOutcome];
  if (outcome in CONTACT_STATUSES) return CONTACT_STATUSES[outcome as keyof typeof CONTACT_STATUSES];
  if (outcome in CALL_ASSIGNMENT_STATUSES) return CALL_ASSIGNMENT_STATUSES[outcome as CallAssignmentStatus];
  return outcome || 'Chưa cập nhật';
}
