import 'server-only';
import { dataAccess } from './access-context';

function ownBranchStoreId(): number | null {
  const user = dataAccess.getStore();
  if (!user || user.scope_all === true) return null;
  const id = user.store_id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Exclude stores tagged with code = 'DEMO' (e.g. CS Demo for Apple Review) from
 * cross-store aggregates, cashbook, fleet inventory, GPS, and operational lists
 * so demo records never distort production metrics. Explicit single-store filters
 * and accounts whose home branch is the demo store continue to see demo data normally.
 */
export function excludeDemoStores(explicitStore?: number | string | null): boolean {
  if (explicitStore !== undefined && explicitStore !== null && explicitStore !== '' && explicitStore !== 'all') {
    return false;
  }
  return Boolean(dataAccess.getStore());
}

/** Safe SQL predicate on a joined himoto.stores alias (tolerates minimal test tables lacking a code column). */
export function nonDemoStoreAliasSql(storeAlias: string, explicitStore?: number | string | null): string {
  if (!excludeDemoStores(explicitStore)) return 'TRUE';
  const own = ownBranchStoreId();
  const notDemo = `upper(btrim(COALESCE(to_jsonb(${storeAlias})->>'code', ''))) <> 'DEMO'`;
  return own === null ? notDemo : `(${storeAlias}.id IS NULL OR ${storeAlias}.id = ${own} OR ${notDemo})`;
}

/** Safe SQL predicate on a store_id expression when himoto.stores is not joined directly. */
export function nonDemoStoreIdSql(storeIdExpr: string, explicitStore?: number | string | null): string {
  if (!excludeDemoStores(explicitStore)) return 'TRUE';
  const own = ownBranchStoreId();
  const ownClause = own === null ? '' : ` AND __demo_s.id <> ${own}`;
  return `NOT EXISTS (SELECT 1 FROM himoto.stores __demo_s WHERE __demo_s.id = ${storeIdExpr}${ownClause} AND upper(btrim(COALESCE(to_jsonb(__demo_s)->>'code', ''))) = 'DEMO')`;
}
