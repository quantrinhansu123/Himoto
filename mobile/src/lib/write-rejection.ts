import { ApiError } from "./api";

/**
 * Returns true when the server returned a definite HTTP 4xx rejection
 * (validation error, forbidden, not found, conflict/stale revision, etc.)
 * where no database write was committed, so the local idempotency lock can
 * be released immediately for in-place editing & retry — matching Web UX.
 *
 * Excludes 408 (Request Timeout) and 429 (Rate Limit) as well as network/5xx
 * failures, which may have ambiguous outcomes.
 */
export function isDefiniteClientRejection(cause: unknown): boolean {
  if (!(cause instanceof ApiError)) return false;
  if (
    cause.code === "REQUEST_IN_PROGRESS" ||
    cause.code === "IDEMPOTENCY_CONFLICT" ||
    cause.code === "REQUEST_KEY_REUSED" ||
    cause.code === "KEY_REUSED"
  ) {
    return false;
  }
  return (
    cause.status >= 400 &&
    cause.status < 500 &&
    cause.status !== 408 &&
    cause.status !== 429
  );
}

/**
 * Format an integer numeric string with Vietnamese dot thousand separators
 * for display inside money TextInputs (matching Web formatMoneyInput/groupAmount).
 */
export function formatMoneyDigits(raw: string): string {
  const cleaned = raw.replace(/\D/g, "");
  if (!cleaned) return "";
  return cleaned.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/**
 * Parse a local "YYYY-MM-DDTHH:mm" timestamp safely across Hermes, JSC, and V8
 * by always appending explicit `:00+07:00` seconds.
 */
export function parseVietnamLocalDateTime(value: string): number {
  if (!value) return NaN;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return Date.parse(`${trimmed}:00+07:00`);
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return Date.parse(`${trimmed}+07:00`);
  }
  return Date.parse(trimmed);
}
