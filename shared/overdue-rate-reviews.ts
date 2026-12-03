export interface OverdueRateReview {
  id: string;
  code: string;
  previous_rate: string | null;
  new_rate: string | null;
  actor: string | null;
  store_name: string | null;
  occurred_at: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNullableText(value: unknown) {
  return value === null || typeof value === 'string';
}

export function isOverdueRateReviewList(value: unknown): value is { rows: OverdueRateReview[] } {
  return isObject(value) && Array.isArray(value.rows) && value.rows.length <= 20 && value.rows.every(row =>
    isObject(row) && typeof row.id === 'string' && typeof row.code === 'string' &&
    isNullableText(row.previous_rate) && isNullableText(row.new_rate) &&
    isNullableText(row.actor) && isNullableText(row.store_name) &&
    typeof row.occurred_at === 'string'
  );
}
