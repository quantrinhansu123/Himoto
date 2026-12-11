import "server-only";
import { hasPermission } from "@/lib/management/permissions";
import { mapApiRow } from "@/lib/management/repository";
import { contractStaffStoreId, createContractDraft } from "@/lib/management/contract-document";
import { contractVehicleDisplay } from "@/lib/management/contract-vehicle-display";
import { canEditRentalTerms } from '@/lib/management/rental-terms';
import { CONTRACT_LIST_SQL } from "./contract-drafts";
import { contractVehicleDetailsSql } from "./contract-vehicle-reads";
import { readContractHistory } from "./contract-history";
import { projectMobileContractCashflow } from './mobile-contract-history';
import { readOwnershipTerms } from "./ownership-terms";
import { mobileContractId } from "./mobile-contracts";
import { withMobileReadData } from "./mobile-context";
import { dataAccess } from "./access-context";
import { himotoPool } from "./himoto-database";
import type { SessionUser } from "./management-session";
import { MobileError } from "./mobile-session";
import type { MobileContractDetail } from "../../../shared/mobile-contract";
import { contractRentalPeriods } from '../../../shared/contract-rental-periods';

const text = (v: unknown) => (v == null ? "" : String(v));
const num = (v: unknown): number | null =>
  v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);

export async function readMobileContractDetail(
  user: SessionUser,
  rawId: string,
  withCashflow = false,
): Promise<MobileContractDetail> {
  if (!hasPermission(user, "contracts.read")) {
    throw new MobileError("Tài khoản không có quyền xem chi tiết hợp đồng.", 403, "FORBIDDEN");
  }
  const id = mobileContractId(rawId);
  return withMobileReadData(user, "", async () => {
    const client = await himotoPool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='20s'");
      const raw = (
        await client.query(
          contractVehicleDetailsSql(`${CONTRACT_LIST_SQL} AND o.id=$1`, "ARRAY[$1::bigint]"),
          [id],
        )
      ).rows[0];
      if (!raw) {
        throw new MobileError("Không tìm thấy hợp đồng trong phạm vi tài khoản.", 404, "NOT_FOUND");
      }
      const row = mapApiRow("contracts", raw);
      const draft = createContractDraft(
        { stores: [], staff: [], customers: [], contracts: [], vehicles: [] },
        "all",
        row,
      );
      const vehicleStoreId = contractStaffStoreId(draft);
      const pricing = row.draft_json ? draft : row;
      const storeIds = [...new Set([draft.store_id, vehicleStoreId].filter((v) => /^[1-9]\d{0,14}$/.test(v)).map(Number))];
      const storeRows = storeIds.length
        ? (await client.query("SELECT id,store_name FROM himoto.store_directory() WHERE id=ANY($1::bigint[])", [storeIds])).rows
        : [];
      const storeNames = new Map(storeRows.map((s) => [Number(s.id), String(s.store_name)]));

      const history = row.status !== "draft" ? await readContractHistory(client, id) : null;
      const batteryCountRes = await client.query(
        "SELECT count(*)::int AS count FROM himoto.battery_contracts WHERE vehicle_contract_id=$1 AND deleted_at IS NULL",
        [id],
      );
      const ownershipTerms =
        row.status !== "draft" && ["ownership", "ownership_cd"].includes(text(row.rental_type))
          ? await readOwnershipTerms(client, id, user, dataAccess.getStore()?.cross_store_read === true)
          : null;

      const vehicles = contractVehicleDisplay(row, draft);
      const payload = (raw.draft_payload && typeof raw.draft_payload === "object" ? raw.draft_payload : {}) as Record<string, unknown>;
      const composer = (payload.management_composer && typeof payload.management_composer === "object" ? payload.management_composer : {}) as Record<string, unknown>;
      const approval = (composer.approval && typeof composer.approval === "object" ? composer.approval : null) as Record<string, unknown> | null;
      const lifecycle = (composer.lifecycle && typeof composer.lifecycle === "object" ? composer.lifecycle : null) as Record<string, unknown> | null;
      const badDebtClosure = (lifecycle?.bad_debt_closure && typeof lifecycle.bad_debt_closure === "object" ? lifecycle.bad_debt_closure : null) as Record<string, unknown> | null;

      let billingPlan: Record<string, unknown> | null = null;
      if (row.billing_plan_json) {
        try {
          billingPlan = JSON.parse(String(row.billing_plan_json)) as Record<string, unknown>;
        } catch {
          billingPlan = null;
        }
      }

      const receipts = history?.receipts ?? null;
      const receiptsPaid = receipts
        ? Math.max(receipts.rental_received + receipts.renewal_received - receipts.rental_refunded, 0)
        : null;
      const paymentMismatch =
        receiptsPaid !== null && row.paid_amount != null && receiptsPaid !== Number(row.paid_amount);

      const depositPaid = receipts?.deposit_received ?? num(row.deposit_paid);
      const depositRefunded = receipts?.deposit_refunded ?? num(row.deposit_refunded);
      const depositHeld =
        receipts?.deposit_held ??
        (depositPaid == null || depositRefunded == null ? null : Math.max(depositPaid - depositRefunded - (num(row.deposit_offset) ?? 0), 0));

      await client.query("COMMIT");

      return {
        id,
        rentalPeriods: contractRentalPeriods(row),
        canEditRentalTerms: canEditRentalTerms(user, row),
        ...(withCashflow ? { costCashflow: projectMobileContractCashflow(history?.cashflow ?? []) } : {}),
        platePhotos: [...new Map(draft.vehicles.filter(vehicle => vehicle.id).map(vehicle => [vehicle.id, {
          vehicleId: vehicle.id, label: `Biển số ${vehicle.license || vehicle.name}`,
        }])).values()],
        code: row.code,
        status: row.status,
        revision: String(raw.draft_revision || ""),
        storeId: num(row.store_id),
        storeName: storeNames.get(Number(draft.store_id)) || text(row.store_name),
        vehicleStoreName: storeNames.get(Number(vehicleStoreId)) || '',
        rentalType: text(row.rental_type),
        contractTypeName: draft.contract_type_name || text(row.contract_type_name),
        ownershipTermMonths: text(ownershipTerms?.term_months || draft.ownership_term_months || row.ownership_term_months),
        ownershipDailyAmount: ownershipTerms ? ownershipTerms.daily_amount : null,
        signedOn: draft.signed_on,
        createdOn: draft.created_on || text(row.created_at).slice(0, 10),
        customerSource: draft.customer_source,
        customerSourceUrl: draft.customer_source_url,
        staffName: draft.staff_name || text(row.staff_name),
        salesStaffName: draft.sales_staff_name || text(row.sales_staff_name),
        collateralDescription: draft.collateral_description,
        notes: text(row.notes),
        authorizationDate: draft.authorization_date,
        startDate: draft.start_date || text(row.start_date),
        endDate: draft.end_date || text(row.end_date),
        totalAmount: num(row.total_amount),
        rentalFee: num(row.total_amount ?? pricing.total_amount),
        paidAmount: num(row.paid_amount),
        returnAdjustmentAmount: num(row.return_adjustment_amount),
        depositAmount: num(pricing.deposit_amount),
        depositPaid,
        depositRefunded,
        depositHeld,
        packageName: text(pricing.package_name),
        unitPrice: num(pricing.unit_price),
        paymentMethod: text(pricing.payment_method),
        depositPaymentMethod: text(pricing.deposit_payment_method),
        extraCharges: (draft.extra_charges || []).map((c) => ({
          name: c.name,
          amount: c.amount,
          method: c.method || "",
        })),
        hasBillingPlan: Boolean(billingPlan),
        billingNextDueAt: text(row.billing_next_due_at),
        billingDueAmount: num(row.billing_due_amount),
        billingExpectedTotal: num(row.billing_expected_total),
        billingPaidPeriods: num(row.billing_paid_periods),
        billingPeriodCount: num(row.billing_period_count),
        billingOverdueAt: text(row.billing_overdue_at),
        holdUntil: text(row.hold_until),
        heldAt: text(row.held_at),
        completedFromHold: Number(row.completed_from_hold) === 1,
        badDebtClosedAt: text(row.bad_debt_closed_at || badDebtClosure?.at),
        approvalAt: text(approval?.at),
        approvalByName: text(approval?.actor_name),
        paymentMismatch,
        receiptsPaid,
        receipts: receipts
          ? {
              receiptCount: receipts.receipt_count,
              received: receipts.received,
              spent: receipts.spent,
              rentalReceived: receipts.rental_received,
              renewalReceived: receipts.renewal_received,
              otherReceived: receipts.other_received,
              depositReceived: receipts.deposit_received,
              depositRefunded: receipts.deposit_refunded,
              depositHeld: receipts.deposit_held,
              rentalRefunded: receipts.rental_refunded,
              net: receipts.net,
            }
          : null,
        batteryCount: Number(batteryCountRes.rows[0]?.count || 0),
        customer: {
          id: draft.customer_id || null,
          name: draft.customer.name,
          phone: draft.customer.phone,
          email: draft.customer.email,
          address: draft.customer.address,
          customerType: draft.customer.customer_type || text(row.customer_type) || "vietnam",
          nationality: draft.customer.nationality || text(row.nationality),
          contactChannel: draft.customer.contact_channel || text(row.contact_channel),
          contactDetail: draft.customer.contact_detail || text(row.contact_detail),
          idCard: draft.customer.id_card,
          idCardIssuedOn: draft.customer.id_card_issued_on,
          idCardIssuedBy: draft.customer.id_card_issued_by,
          driverLicenseNumber: draft.customer.driver_license_number,
          driverLicenseIssuedOn: draft.customer.driver_license_issued_on,
          customerNote: draft.customer.warning_note,
          relatives: draft.relatives,
        },
        vehicles,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }, 'contracts');
}
