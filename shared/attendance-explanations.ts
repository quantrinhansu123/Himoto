export const EXPLANATION_KIND_LABELS = {
  missing_log: 'Thiếu log chấm công',
  forgot_clock: 'Quên chấm công',
  other_store: 'Chấm công ở cơ sở khác',
  other: 'Khác',
} as const;
export type ExplanationKind = keyof typeof EXPLANATION_KIND_LABELS;
export const EXPLANATION_MAX_PHOTOS = 4;
export const EXPLANATION_MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const EXPLANATION_MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const EXPLANATION_PAGE_SIZE = 20;
export const EXPLANATION_CURSOR = /^[01]:\d{4}-\d{2}-\d{2}:[1-9]\d{0,17}$/;
export const EXPLANATION_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const explanationNeedsPhoto = (kind: ExplanationKind) => kind !== 'forgot_clock' && kind !== 'other';
export const EXPLANATION_STATUS_LABELS = { pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Từ chối', cancelled: 'Đã hủy' } as const;
export interface ExplanationSummary {
  id: string;
  staff_name: string;
  work_date: string;
  store_name: string;
  kind: ExplanationKind;
  reason: string;
  photo_count: number;
  status: keyof typeof EXPLANATION_STATUS_LABELS;
  decision_note: string | null;
  can_decide: boolean;
  can_cancel: boolean;
}
export interface ExplanationOptions {
  next_cursor?: string | null;
  explanations: ExplanationSummary[];
  stores: { id: number; name: string }[];
  home_store_id: number | null;
  reasons: string[];
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';
const isExplanationId = (value: unknown) => typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value);
export const isExplanationReceipt = (value: unknown): value is { id: string } =>
  object(value) && isExplanationId(value.id);
export const isExplanationResolution = (value: unknown): value is { result: { id: string } | null } =>
  object(value) && (value.result === null || isExplanationReceipt(value.result));
export function isExplanationOptions(value: unknown): value is ExplanationOptions {
  return object(value) && (value.home_store_id === null || Number.isSafeInteger(value.home_store_id)) &&
    (value.next_cursor == null || (typeof value.next_cursor === 'string' && EXPLANATION_CURSOR.test(value.next_cursor))) &&
    Array.isArray(value.stores) && value.stores.every(store => object(store) && Number.isSafeInteger(store.id) && typeof store.name === 'string') &&
    Array.isArray(value.reasons) && value.reasons.every(reason => typeof reason === 'string') &&
    Array.isArray(value.explanations) && value.explanations.every(row =>
      object(row) && isExplanationId(row.id) && typeof row.kind === 'string' && Object.hasOwn(EXPLANATION_KIND_LABELS, row.kind) &&
      typeof row.status === 'string' && Object.hasOwn(EXPLANATION_STATUS_LABELS, row.status) &&
      ['staff_name', 'work_date', 'store_name', 'reason'].every(key => typeof row[key] === 'string') &&
      Number.isInteger(row.photo_count) && Number(row.photo_count) >= 0 && Number(row.photo_count) <= EXPLANATION_MAX_PHOTOS &&
      (row.decision_note === null || typeof row.decision_note === 'string') &&
      typeof row.can_decide === 'boolean' && typeof row.can_cancel === 'boolean');
}
