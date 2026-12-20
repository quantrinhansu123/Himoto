import { router } from 'expo-router';
import {
  NOTIFICATION_KINDS,
  type MobileNotificationKind,
  type MobileNotificationTargetScreen,
} from '../../../shared/mobile-notifications';

export function parseNotificationTargetParams(raw: unknown): Record<string, string> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  }
  if (typeof raw === 'string' && raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string') out[k] = v;
        }
        return out;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function openNotificationTarget(
  targetScreen: MobileNotificationTargetScreen | string | null | undefined,
  params: Record<string, string> = {},
  kind?: string,
  notificationId?: number,
) {
  if (targetScreen === 'contract' && params.id) {
    if (kind === 'approval') router.push({ pathname: '/contract-approval/[id]', params: { id: params.id } });
    else router.push({ pathname: '/record/[kind]/[id]', params: { kind: 'contracts', id: params.id } });
    return;
  }
  if (targetScreen === 'transfer' && params.id) {
    if (params.eventId || notificationId) {
      router.push({ pathname: '/vehicle-transfer/[id]', params: {
        id: params.id, eventId: params.eventId,
        notificationId: notificationId ? String(notificationId) : undefined,
      } });
    } else {
      router.push({ pathname: '/notification-list/[kind]', params: { kind: 'transfer' } });
    }
    return;
  }
  if (targetScreen === 'deposit_refund' && params.id && params.itemId) {
    router.push({ pathname: '/deposit-refund/[id]/[itemId]', params: { id: params.id, itemId: params.itemId } });
    return;
  }
  if (targetScreen === 'return_correction' && params.id) {
    router.push({ pathname: '/return-correction/[id]', params: { id: params.id } });
    return;
  }
  if (targetScreen === 'shift_registration') {
    router.push('/self-shift-registration');
    return;
  }
  if (targetScreen === 'duty_roster') {
    router.push('/duty-roster');
    return;
  }
  if (targetScreen === 'attendance') {
    router.push('/attendance');
    return;
  }
  if (targetScreen === 'attendance_history') {
    router.push('/attendance-history');
    return;
  }
  if (targetScreen === 'shift_report') {
    if (params.id) {
      router.push({ pathname: '/shift/[id]', params: { id: params.id } });
    } else {
      router.push('/shift-reports');
    }
    return;
  }
  if (params.kind && (NOTIFICATION_KINDS as readonly string[]).includes(params.kind)) {
    router.push({ pathname: '/notification-list/[kind]', params: { kind: params.kind as MobileNotificationKind } });
    return;
  }
  if (kind === 'activity') {
    router.push('/notification-activity');
    return;
  }
  router.push('/notifications');
}
