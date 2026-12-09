import { pendingWrites } from "./pending-writes";
import {
  isDefiniteClientRejection,
  formatMoneyDigits,
  parseVietnamLocalDateTime,
} from "./write-rejection";

export { isDefiniteClientRejection, formatMoneyDigits, parseVietnamLocalDateTime };

export type WriteScope = {
  origin: string;
  userId: number;
  storeId: number | null;
  allStores: boolean;
};

/**
 * Releases a reserved pending write when the failure is a definite client/server
 * 4xx rejection, returning true if released.
 */
export async function releasePendingOnRejection(
  scope: WriteScope | null | undefined,
  operation: string,
  key: string | null | undefined,
  cause: unknown,
): Promise<boolean> {
  if (!scope || !key || !isDefiniteClientRejection(cause)) return false;
  await pendingWrites.complete(scope, operation, key).catch(() => { });
  return true;
}
