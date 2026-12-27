/** Push notifications carry concise operational summaries (codes, plates, branches, shifts) without customer PII (no phone/ID numbers). */
export const NOTIFICATION_KINDS = ['transfer', 'due', 'overdue', 'approval', 'gps_alert'] as const;
export type MobileNotificationKind = typeof NOTIFICATION_KINDS[number];

export const PUSH_EVENT_KINDS = [
  'transfer',
  'due',
  'overdue',
  'approval',
  'approval_result',
  'gps_alert',
  'shift_schedule',
  'shift_reminder',
  'deposit_refund',
  'activity',
  'test',
] as const;
export type MobilePushEventKind = typeof PUSH_EVENT_KINDS[number];

// Keep the full wire vocabulary for installed builds and stored device preferences.
// Only staff scheduling and attendance reminders are delivered automatically.
export function isShiftNotification(kind: unknown): kind is 'shift_schedule' | 'shift_reminder' {
  return kind === 'shift_schedule' || kind === 'shift_reminder';
}

export const NOTIFICATION_CATEGORIES = ['shift', 'contract', 'transfer', 'deposit_refund', 'gps'] as const;
export type MobileNotificationCategory = typeof NOTIFICATION_CATEGORIES[number];

export const NOTIFICATION_CATEGORY_LABELS: Record<MobileNotificationCategory, string> = {
  shift: 'Ca làm',
  contract: 'Hợp đồng',
  transfer: 'Điều chuyển',
  deposit_refund: 'Hoàn cọc',
  gps: 'Cảnh báo GPS',
};

export const NOTIFICATION_CATEGORY_DESCRIPTIONS: Record<MobileNotificationCategory, string> = {
  shift: 'Thay đổi lịch, nhắc trước giờ vào ca và khi quên chấm công ra ca',
  contract: 'Hợp đồng thuê sở hữu cần anh/chị duyệt',
  transfer: 'Lệnh điều chuyển xe mới gửi đến cơ sở',
  deposit_refund: 'Hợp đồng đã trả đủ xe còn tiền cọc cần hoàn',
  gps: 'Vị trí chấm công hoặc kiểm kê lệch rõ khỏi cơ sở',
};

export const NOTIFICATION_LABELS: Record<MobileNotificationKind, string> = {
  transfer: 'Điều chuyển cần nhận',
  due: 'Hợp đồng sắp đến hạn (24 giờ)',
  overdue: 'Hợp đồng quá hạn',
  approval: 'Hợp đồng chờ duyệt',
  gps_alert: 'Cảnh báo vị trí GPS',
};

export function notificationCategoryForKind(kind: MobilePushEventKind): MobileNotificationCategory {
  if (isShiftNotification(kind)) return 'shift';
  if (kind === 'transfer') return 'transfer';
  if (kind === 'deposit_refund') return 'deposit_refund';
  if (kind === 'gps_alert') return 'gps';
  return 'contract';
}

export type MobileNotificationTarget = 'contract' | 'transfer' | 'shift' | 'attendance';
export type MobileNotificationTargetScreen =
  | 'contract'
  | 'transfer'
  | 'deposit_refund'
  | 'return_correction'
  | 'shift_registration'
  | 'duty_roster'
  | 'attendance'
  | 'attendance_history'
  | 'shift_report'
  | 'notifications';

export const TARGET_SCREENS = new Set<MobileNotificationTargetScreen>([
  'contract',
  'transfer',
  'deposit_refund',
  'return_correction',
  'shift_registration',
  'duty_roster',
  'attendance',
  'attendance_history',
  'shift_report',
  'notifications',
]);

export interface MobileNotificationRow {
  id: number; label: string; target?: MobileNotificationTarget; target_id?: number;
  storeId?: number | null; storeName?: string;
}
export interface MobileNotificationGroup { kind: MobileNotificationKind; count: number }
export interface MobileNotifications {
  groups: MobileNotificationGroup[]; observedAt: string; unreadCount?: number;
  pushCategories?: MobileNotificationCategory[];
}
export interface MobileNotificationList {
  kind: MobileNotificationKind; rows: MobileNotificationRow[]; total: number; page: number; pages: number; observedAt: string;
  stores?: { id: number | null; name: string; count: number }[];
}

export const TRANSFER_NOTICE_STATUS_LABELS = {
  pending: 'Chờ nhận xe',
  received: 'Đã nhận xe',
  rejected: 'Đã từ chối',
  cancelled: 'Đã hủy điều chuyển',
  closed: 'Không còn chờ nhận',
} as const;

export interface MobileTransferNotice {
  vehicleId: number;
  eventId: number;
  label: string;
  fromStore: string;
  toStore: string;
  dispatchedAt: string;
  resolvedAt: string | null;
  status: keyof typeof TRANSFER_NOTICE_STATUS_LABELS;
  canReceive: boolean;
}

export interface MobilePushPreferences {
  hideLockscreenDetail: boolean;
  mutedCategories: MobileNotificationCategory[];
}

export const DEFAULT_PUSH_PREFERENCES: MobilePushPreferences = {
  hideLockscreenDetail: false,
  mutedCategories: [],
};

export interface MobileInboxItem {
  id: number;
  kind: MobilePushEventKind;
  category: MobileNotificationCategory;
  title: string;
  body: string;
  targetScreen: MobileNotificationTargetScreen | null;
  targetParams: Record<string, string>;
  priority: 'normal' | 'high';
  readAt: string | null;
  createdAt: string;
}

export interface MobileInboxPage {
  items: MobileInboxItem[];
  unreadCount: number;
  nextBefore: number | null;
  observedAt: string;
}

export interface MobilePushStatus {
  configured: boolean;
  enabled: boolean;
  preferences?: MobilePushPreferences;
}
export interface MobilePushTest { outcome: 'sent' | 'unknown' }

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const TARGETS = new Set(['contract', 'transfer', 'shift', 'attendance']);

export function isMobileTransferNotice(value: unknown): value is MobileTransferNotice {
  if (!object(value)) return false;
  const v = value as unknown as MobileTransferNotice;
  const date = (s: unknown) => typeof s === 'string' && Number.isFinite(Date.parse(s));
  return Number.isSafeInteger(v.vehicleId) && v.vehicleId > 0
    && Number.isSafeInteger(v.eventId) && v.eventId > 0
    && [v.label, v.fromStore, v.toStore].every(s => typeof s === 'string')
    && date(v.dispatchedAt) && (v.resolvedAt === null || date(v.resolvedAt))
    && Object.hasOwn(TRANSFER_NOTICE_STATUS_LABELS, v.status)
    && typeof v.canReceive === 'boolean' && (!v.canReceive || v.status === 'pending');
}

export function normalizePushPreferences(raw: unknown): MobilePushPreferences {
  if (!object(raw)) return { ...DEFAULT_PUSH_PREFERENCES, mutedCategories: [] };
  const hideLockscreenDetail = raw.hideLockscreenDetail === true;
  const mutedRaw = Array.isArray(raw.mutedCategories) ? raw.mutedCategories : [];
  const mutedCategories = [...new Set(
    mutedRaw.filter((v): v is MobileNotificationCategory =>
      typeof v === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(v),
    ),
  )];
  return { hideLockscreenDetail, mutedCategories };
}

export function isMobilePushPreferences(value: unknown): value is MobilePushPreferences {
  if (!object(value)) return false;
  return typeof value.hideLockscreenDetail === 'boolean'
    && Array.isArray(value.mutedCategories)
    && value.mutedCategories.every(c => typeof c === 'string' && (NOTIFICATION_CATEGORIES as readonly string[]).includes(c));
}

export function isMobileNotificationList(value: unknown): value is MobileNotificationList {
  if (!object(value)) return false;
  const v = value as unknown as MobileNotificationList;
  return NOTIFICATION_KINDS.includes(v.kind) && Array.isArray(v.rows) && v.rows.length <= 20
    && v.rows.every(r => object(r) && Number.isSafeInteger(r.id) && r.id > 0 && typeof r.label === 'string'
      && (r.target === undefined || TARGETS.has(r.target))
      && (r.target_id === undefined || (Number.isSafeInteger(r.target_id) && r.target_id > 0))
      && (r.storeId == null || Number.isSafeInteger(r.storeId) && r.storeId > 0)
      && (r.storeName === undefined || typeof r.storeName === 'string'))
    && (v.stores === undefined || Array.isArray(v.stores) && v.stores.every(s => object(s)
      && (s.id === null || Number.isSafeInteger(s.id) && s.id > 0)
      && typeof s.name === 'string' && Number.isSafeInteger(s.count) && s.count > 0))
    && new Set(v.rows.map(r => r.id)).size === v.rows.length
    && [v.total, v.page, v.pages].every(Number.isSafeInteger) && v.total >= 0 && v.page >= 1 && v.pages >= v.page
    && typeof v.observedAt === 'string' && Number.isFinite(Date.parse(v.observedAt));
}

export function isMobilePushTest(value: unknown): value is MobilePushTest {
  return !!value && typeof value === 'object' && ['sent', 'unknown'].includes((value as MobilePushTest).outcome);
}

export function isMobileNotifications(value: unknown): value is MobileNotifications {
  if (!object(value)) return false;
  const v = value as unknown as MobileNotifications;
  return typeof v.observedAt === 'string' && Number.isFinite(Date.parse(v.observedAt)) && Array.isArray(v.groups)
    && v.groups.length <= NOTIFICATION_KINDS.length
    && v.groups.every(g => object(g) && NOTIFICATION_KINDS.includes(g.kind) && Number.isSafeInteger(g.count) && g.count >= 0)
    && new Set(v.groups.map(g => g.kind)).size === v.groups.length
    && (v.pushCategories === undefined || Array.isArray(v.pushCategories)
      && v.pushCategories.every(c => NOTIFICATION_CATEGORIES.includes(c)))
    && (v.unreadCount === undefined || (Number.isSafeInteger(v.unreadCount) && v.unreadCount >= 0));
}

export function isMobilePushStatus(value: unknown): value is MobilePushStatus {
  if (!object(value)) return false;
  const v = value as unknown as MobilePushStatus;
  return typeof v.configured === 'boolean' && typeof v.enabled === 'boolean'
    && (v.preferences === undefined || isMobilePushPreferences(v.preferences));
}

export function isMobileInboxItem(value: unknown): value is MobileInboxItem {
  if (!object(value)) return false;
  const v = value as unknown as MobileInboxItem;
  return Number.isSafeInteger(v.id) && v.id > 0
    && (PUSH_EVENT_KINDS as readonly string[]).includes(v.kind)
    && (NOTIFICATION_CATEGORIES as readonly string[]).includes(v.category)
    && typeof v.title === 'string' && v.title.length > 0
    && typeof v.body === 'string' && v.body.length > 0
    && (v.targetScreen === null || TARGET_SCREENS.has(v.targetScreen))
    && object(v.targetParams)
    && Object.values(v.targetParams).every(x => typeof x === 'string')
    && (v.priority === 'normal' || v.priority === 'high')
    && (v.readAt === null || (typeof v.readAt === 'string' && Number.isFinite(Date.parse(v.readAt))))
    && typeof v.createdAt === 'string' && Number.isFinite(Date.parse(v.createdAt));
}

export function isMobileInboxPage(value: unknown): value is MobileInboxPage {
  if (!object(value)) return false;
  const v = value as unknown as MobileInboxPage;
  return Array.isArray(v.items) && v.items.length <= 40
    && v.items.every(isMobileInboxItem)
    && Number.isSafeInteger(v.unreadCount) && v.unreadCount >= 0
    && (v.nextBefore === null || (Number.isSafeInteger(v.nextBefore) && v.nextBefore > 0))
    && typeof v.observedAt === 'string' && Number.isFinite(Date.parse(v.observedAt));
}
