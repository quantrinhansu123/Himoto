import type { Href } from 'expo-router';
import type { MobileUser } from '@himoto/mobile-contract';
import type { MobilePaymentPurpose } from '../../../shared/mobile-finance';

export function contractPaymentEntry(id: string, purpose: MobilePaymentPurpose, user?: MobileUser): Href {
  if (purpose === 'debt' && user?.permissions.includes('contracts.settle') && !user.allStoreOperations) {
    return { pathname: '/contract-operation/[action]/[id]', params: { action: 'payment_settlement', id } };
  }
  return { pathname: '/payment/[id]', params: { id, purpose, fromMenu: '1' } };
}
