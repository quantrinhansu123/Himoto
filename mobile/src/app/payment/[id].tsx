import { useLocalSearchParams } from "expo-router";
import { MOBILE_PAYMENT_PURPOSES, type MobilePaymentPurpose } from "../../../../shared/mobile-finance";
import { PaymentEditor } from "@/components/payment-editor";
export default function Payment() {
  const { id, backfill, purpose, fromSwap,swap } = useLocalSearchParams<{ id: string; backfill?: string; purpose?: string; fromSwap?: string;swap?:string }>();
  const initialPurpose = purpose && MOBILE_PAYMENT_PURPOSES.includes(purpose as MobilePaymentPurpose)
    ? (purpose as MobilePaymentPurpose)
    : undefined;
  const fromVehicleSwap=fromSwap==='1'&&initialPurpose==='extra';
  const swapId=fromVehicleSwap&&typeof swap==='string'&&/^[1-9]\d{0,14}$/.test(swap)?Number(swap):undefined;
  return <PaymentEditor id={id} backfill={backfill === "1"} initialPurpose={initialPurpose} fromSwap={fromVehicleSwap} swapId={swapId}/>;
}
