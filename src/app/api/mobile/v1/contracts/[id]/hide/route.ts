import { NextRequest } from "next/server";
import { hasPermission } from "@/lib/management/permissions";
import { requireMobileSession, MobileError } from "@/lib/server/mobile-session";
import { mobileContractId } from "@/lib/server/mobile-contracts";
import { withMobileData } from "@/lib/server/mobile-context";
import { himotoPool } from "@/lib/server/himoto-database";
import { VEHICLE_ORDER_SQL } from "@/lib/server/contract-classification";
import { auditContractDeletion } from "@/lib/server/contract-deletion-audit";
import { readContractResolution } from "@/lib/server/contract-resolution";
import { mobileFailure, mobileJson } from "@/lib/server/mobile-response";

export const runtime = "nodejs";
export const maxDuration = 30;

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: Context) {
  try {
    const { user } = await requireMobileSession(request);
    if (!hasPermission(user, "contracts.delete") || !hasPermission(user, "contracts.read")) {
      throw new MobileError("Tài khoản chưa được cấp quyền ẩn hợp đồng.", 403, "FORBIDDEN");
    }
    const id = mobileContractId((await context.params).id);
    const result = await withMobileData(user, "", async () => {
      const client = await himotoPool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL lock_timeout='5s'");
        const row = (
          await client.query(
            `SELECT id,order_status,contract_number,COALESCE(draft_payload #>> '{management_composer,lifecycle,bad_debt_closure,at}',draft_payload #>> '{management_composer,lifecycle,payment_closure,at}') AS bad_debt_closed_at FROM himoto.orders WHERE id=$1 AND deleted_at IS NULL AND ${VEHICLE_ORDER_SQL} FOR UPDATE`,
            [id],
          )
        ).rows[0];
        if (!row) throw new MobileError("Không tìm thấy hợp đồng.", 404, "NOT_FOUND");
        if (row.order_status !== "completed") {
          throw new MobileError("Chỉ ẩn được hợp đồng đã hoàn thành.", 409, "INVALID_STATUS");
        }
        if (row.bad_debt_closed_at) {
          const balance = await readContractResolution(client, id);
          if (!balance || !balance.all_returned || balance.remaining !== 0 || balance.deposit_held > 0 || balance.overpayment !== 0) {
            throw new MobileError("Hợp đồng đã đóng vẫn còn xe chưa thu hồi, công nợ, cọc hoặc tiền thu dư cần xử lý; không được ẩn khỏi theo dõi.", 409, "UNRESOLVED_CONTRACT");
          }
        }
        await auditContractDeletion(client, id, Number(user.id), row.contract_number, "hidden");
        await client.query(
          `UPDATE himoto.orders SET deleted_at=now(),updated_at=now(),draft_payload=jsonb_set(COALESCE(draft_payload::jsonb,'{}'::jsonb),'{management_composer}',
            COALESCE(draft_payload::jsonb->'management_composer','{}'::jsonb)||jsonb_build_object('deletion',jsonb_build_object('actor_id',$2::bigint,'actor_name',(SELECT name FROM himoto.users WHERE id=$2),'at',now(),'mode','hidden')),true)::json WHERE id=$1`,
          [id, user.id],
        );
        await client.query("COMMIT");
        return { id, hidden: true as const };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    });
    return mobileJson(result);
  } catch (error) {
    return mobileFailure(error);
  }
}
