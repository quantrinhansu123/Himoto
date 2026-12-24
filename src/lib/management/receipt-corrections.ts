import type {PaymentAccount,PaymentMethod} from './contract-payments';
export interface ReceiptSplit {amount:string;method:PaymentMethod;account_id:number}
export interface EditableReceipt {id:number;revision:string;deposit:boolean;paid_at:string;parts:ReceiptSplit[]}
export type ReceiptKind = 'deposit' | 'rental';
export const RECEIPT_KIND_LABEL: Record<ReceiptKind, string> = {deposit: 'Tiền cọc', rental: 'Tiền thuê xe'};
export interface ReceiptCorrectionState {
 revision:string;code:string;deposit_amount:string;receipts:EditableReceipt[];accounts:PaymentAccount[];
 reclassifiable_receipt_ids:number[];
 other_store_receipt_ids?:number[];
 balances:{deposit_held:number;rental_paid:number|null;remaining:number|null};
}
export interface ReceiptCorrectionInput {request_id:string;revision:string;deposit_amount:string;confirmed_deposit_paid?:string;reason:string;receipts:EditableReceipt[]}
export interface ReceiptReclassificationInput {
 operation:'reclassify';request_id:string;revision:string;receipt_id:number;receipt_revision:string;to:ReceiptKind;reason:string;
}
export async function receiptCorrectionsRequest(id:number,input?:ReceiptCorrectionInput|ReceiptReclassificationInput):Promise<ReceiptCorrectionState> {
 const response=await fetch(`/api/auth/order/car-rental/${id}/receipt-corrections`,{method:input?'PATCH':'GET',cache:'no-store',credentials:'same-origin',...(input?{headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:{})});
 const body=await response.json();if(!response.ok||body.status!=='success')throw Error(body.message||'Chưa lưu được sửa tiền cọc / khoản thu.');return body.data;
}
