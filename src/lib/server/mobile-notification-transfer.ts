import 'server-only';
import { hasPermission } from '@/lib/management/permissions';
import type { MobileTransferNotice } from '../../../shared/mobile-notifications';
import { ownerDatabase } from './himoto-database';
import { withNotificationSnapshot } from './mobile-notifications';
import type { SessionUser } from './management-session';
import { mobileFinanceId } from './mobile-finance';
import { MobileError } from './mobile-session';
import { VEHICLE_TRANSFER_JOIN_SQL } from './vehicle-transfers';

const missingNotice = () => new MobileError('Không tìm thấy lượt điều chuyển hoặc lượt này đã ra ngoài phạm vi của anh/chị.', 404, 'NOT_FOUND');

export async function readMobileTransferNotice(user: SessionUser, rawId: string, params: URLSearchParams): Promise<MobileTransferNotice> {
  if (!hasPermission(user, 'vehicles.read')) throw new MobileError('Tài khoản không có quyền xem điều chuyển.', 403, 'FORBIDDEN');
  const vehicleId = mobileFinanceId(rawId);
  const keys = [...params.keys()];
  if (keys.length !== 1 || !['eventId', 'notificationId'].includes(keys[0])) {
    throw new MobileError('Thiếu mã lượt điều chuyển.');
  }
  let eventId: number | null = null;
  let fingerprint: string | null = null;
  if (params.has('eventId')) {
    eventId = mobileFinanceId(params.get('eventId')!);
  } else {
    const notificationId = mobileFinanceId(params.get('notificationId')!);
    const row = (await ownerDatabase.query(
      `SELECT dedupe_key FROM himoto.management_mobile_notifications
       WHERE id=$1 AND user_id=$2 AND kind='transfer' AND target_screen='transfer' AND target_params->>'id'=$3`,
      [notificationId, user.id, rawId],
    )).rows[0];
    const key = String(row?.dedupe_key || '');
    const direct = /^transfer:([1-9]\d*):([1-9]\d*)$/.exec(key);
    if (direct?.[1] === rawId) eventId = mobileFinanceId(direct[2]);
    else fingerprint = /^group:transfer:([a-f0-9]{24})$/.exec(key)?.[1] ?? null;
    if (!eventId && !fingerprint) throw missingNotice();
  }

  return withNotificationSnapshot(user, async db => {
    const row = (await db.query(`SELECT e.id, e.to_store_id, e.created_by,
      COALESCE(NULLIF(e.audit_snapshot->>'license',''),v.license,v.name,'') AS label,
      COALESCE(NULLIF(e.audit_snapshot->>'from_store_name',''),fs.store_name,'') AS from_store,
      COALESCE(NULLIF(e.audit_snapshot->>'to_store_name',''),ts.store_name,'') AS to_store,
      e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh' AS dispatched_at,
      resolution.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh' AS resolved_at,
      CASE resolution.event_type
        WHEN 'manual_transfer_receive' THEN 'received' WHEN 'manual_transfer_reject' THEN 'rejected'
        WHEN 'manual_transfer_cancel' THEN 'cancelled'
        ELSE CASE WHEN pending_transfer.id=e.id AND pending_transfer.receivable=1 AND e.to_store_id=v.store_id
          THEN 'pending' ELSE 'closed' END
      END AS status
    FROM himoto.vehicle_location_events e
    LEFT JOIN himoto.vehicles v ON v.id=e.vehicle_id AND v.deleted_at IS NULL
    ${VEHICLE_TRANSFER_JOIN_SQL}
    LEFT JOIN himoto.stores fs ON fs.id=e.from_store_id
    LEFT JOIN himoto.stores ts ON ts.id=e.to_store_id
    LEFT JOIN LATERAL (
      SELECT r.event_type, r.created_at FROM himoto.vehicle_location_events r
      WHERE r.vehicle_id=e.vehicle_id AND r.ref_type='vehicle_location_events' AND r.ref_id=e.id
        AND r.event_type IN ('manual_transfer_receive','manual_transfer_reject','manual_transfer_cancel')
        AND COALESCE(r.audit_snapshot #>> '{reconciliation,superseded}','false')<>'true'
      ORDER BY r.id DESC LIMIT 1
    ) resolution ON true
    WHERE e.vehicle_id=$1 AND e.event_type='manual_transfer'
      AND ($2::boolean OR e.from_store_id=$3::bigint OR e.to_store_id=$3::bigint)
      AND (e.id=$4::bigint OR ($5::text IS NOT NULL AND $5=left(
        encode(sha256(convert_to(format('["%s:%s"]',e.vehicle_id,e.id),'UTF8')),'hex'),24)))
    LIMIT 1`, [vehicleId, user.scope_all === true, user.store_id ?? null, eventId, fingerprint])).rows[0];
    if (!row) throw missingNotice();
    const canReceive = row.status === 'pending' && hasPermission(user, 'vehicles.receive') && Number(row.created_by) !== user.id
      && (user.scope_all === true || Number(row.to_store_id) === user.store_id);
    return {
      vehicleId, eventId: Number(row.id), label: row.label || `Xe #${vehicleId}`,
      fromStore: row.from_store, toStore: row.to_store, status: row.status, canReceive,
      dispatchedAt: new Date(row.dispatched_at).toISOString(),
      resolvedAt: row.resolved_at ? new Date(row.resolved_at).toISOString() : null,
    };
  });
}
