import type { ContractTelegramEvent } from '../../../shared/mobile-telegram';

const POSITIVE_ID = /^[1-9]\d{0,14}$/;

export function contractTelegramReturnItemId(event: Pick<ContractTelegramEvent, 'kind' | 'phases'>): string | undefined {
  if (event.kind !== 'return') return undefined;
  for (const phase of event.phases || []) {
    const match = /^return-([1-9]\d{0,14})$/.exec(phase);
    if (match) return match[1];
  }
  return undefined;
}

export function contractTelegramSwapId(event: Pick<ContractTelegramEvent, 'kind' | 'key' | 'phases'>): string | undefined {
  if (event.kind !== 'vehicle_swap') return undefined;
  for (const phase of event.phases || []) {
    const match = /^vehicle-swap-([1-9]\d{0,14})$/.exec(phase);
    if (match) return match[1];
  }
  const keyMatch = /:([1-9]\d{0,14})$/.exec(event.key) || /(\d+)$/.exec(event.key);
  return keyMatch && POSITIVE_ID.test(keyMatch[1]) ? keyMatch[1] : undefined;
}

export function contractTelegramMediaParams(
  contractId: string,
  event: Pick<ContractTelegramEvent, 'kind' | 'key' | 'phases'>,
): { entity: 'contracts'; id: string; kind?: string; referenceId?: string } {
  if (event.kind === 'renewal') {
    const versionMatch = /^renewal:[1-9]\d{0,14}:([1-9]\d{0,14})$/.exec(event.key);
    if (versionMatch) {
      return { entity: 'contracts', id: contractId, kind: 'renewal', referenceId: versionMatch[1] };
    }
    const receiptMatch = /^renewal-receipt:[1-9]\d{0,14}:([1-9]\d{0,14})$/.exec(event.key);
    if (receiptMatch) {
      return { entity: 'contracts', id: contractId, kind: 'renewal_receipt', referenceId: receiptMatch[1] };
    }
  }
  const returnItemId = contractTelegramReturnItemId(event);
  if (returnItemId) {
    return { entity: 'contracts', id: contractId, kind: 'return', referenceId: returnItemId };
  }
  const swapId = contractTelegramSwapId(event);
  if (swapId) {
    return { entity: 'contracts', id: contractId, kind: 'swap', referenceId: swapId };
  }
  return { entity: 'contracts', id: contractId };
}
