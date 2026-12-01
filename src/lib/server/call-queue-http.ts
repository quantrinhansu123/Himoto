import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { canWorkCallQueue } from '@/lib/management/permissions';
import type { CallQueueTab, CallSaveInput, WinbackRentalType } from '../../../shared/call-queue';
import {
  assignDueOrderToStaff,
  CallQueueError,
  createWinbackCampaign,
  dialCallTarget,
  previewWinbackCandidates,
  readCallManagerDashboard,
  readCallQueueWorkspace,
  reassignCallAssignments,
  saveCallResult,
  updateCampaignStatus,
} from './call-queue';
import {
  analyzeCallVoiceNote,
  CallVoiceNoteError,
  limitVoiceNote,
  MAX_VOICE_NOTE_BYTES,
} from './call-voice-note';
import type { SessionUser } from './management-session';
import { MobileError } from './mobile-session';
import { failureResponse } from './public-failure';

export function mapWebCallError(error: unknown, fallback: string) {
  if (error instanceof CallQueueError || error instanceof CallVoiceNoteError) {
    return NextResponse.json(
      { status: 'error', message: error.message },
      { status: error.status, headers: { 'Cache-Control': 'private, no-store' } },
    );
  }
  return failureResponse(fallback, error);
}

export function mapMobileCallError(error: unknown): never {
  if (error instanceof CallQueueError) {
    throw new MobileError(error.message, error.status, error.code);
  }
  if (error instanceof CallVoiceNoteError) {
    throw new MobileError(error.message, error.status, 'VOICE_NOTE_ERROR');
  }
  throw error;
}

export async function handleWorkspaceRead(user: SessionUser, params: URLSearchParams) {
  return readCallQueueWorkspace(user, {
    tab: params.get('tab'),
    store: params.get('store'),
  });
}

export async function handleDial(user: SessionUser, request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
    body = parsed as Record<string, unknown>;
  } catch {
    throw new CallQueueError('Dữ liệu yêu cầu gọi không hợp lệ.', 400);
  }
  const ua = request.headers.get('user-agent') || '';
  return dialCallTarget(user, {
    target_kind: body.target_kind as CallQueueTab,
    target_id: Number(body.target_id),
    device_info: String(body.device_info || ua).slice(0, 200),
  });
}

export async function handleSaveResult(user: SessionUser, request: NextRequest) {
  let body: CallSaveInput;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
    body = parsed as CallSaveInput;
  } catch {
    throw new CallQueueError('Dữ liệu kết quả cuộc gọi không hợp lệ.', 400);
  }
  return saveCallResult(user, body);
}

export async function handleVoiceNote(user: SessionUser, request: NextRequest) {
  if (!canWorkCallQueue(user)) {
    throw new CallQueueError('Tài khoản chưa được cấp quyền gọi khách hàng.', 403, 'FORBIDDEN');
  }
  limitVoiceNote(user.id);

  const contentType = request.headers.get('content-type') || '';
  let mimeType = '';
  let audioBuffer: Buffer;
  let targetKind: CallQueueTab = 'winback';
  let customerName = '';
  let contractCode = '';
  let dueAmount: number | null = null;

  if (contentType.startsWith('multipart/form-data')) {
    const form = await request.formData();
    const file = form.get('audio');
    if (!file || typeof file === 'string') {
      throw new CallVoiceNoteError('Thiếu tệp ghi âm giọng nói.', 400);
    }
    if (file.size > MAX_VOICE_NOTE_BYTES) {
      throw new CallVoiceNoteError('Tệp ghi âm vượt quá 3 MB. Đọc ngắn gọn dưới 60 giây.', 400);
    }
    mimeType = file.type || String(form.get('mime_type') || 'audio/mp4');
    audioBuffer = Buffer.from(await file.arrayBuffer());
    targetKind = form.get('target_kind') === 'due' ? 'due' : 'winback';
    customerName = String(form.get('customer_name') || '').slice(0, 120);
    contractCode = String(form.get('contract_code') || '').slice(0, 80);
    const rawDue = form.get('due_amount');
    dueAmount = rawDue && Number.isFinite(Number(rawDue)) ? Number(rawDue) : null;
  } else {
    const length = Number(request.headers.get('content-length') || 0);
    if (length > MAX_VOICE_NOTE_BYTES) {
      throw new CallVoiceNoteError('Tệp ghi âm vượt quá 3 MB. Đọc ngắn gọn dưới 60 giây.', 400);
    }
    mimeType = contentType || request.headers.get('x-audio-mime') || 'audio/mp4';
    audioBuffer = Buffer.from(await request.arrayBuffer());
    targetKind = request.headers.get('x-target-kind') === 'due' ? 'due' : 'winback';
    customerName = decodeURIComponent(request.headers.get('x-customer-name') || '').slice(0, 120);
    contractCode = decodeURIComponent(request.headers.get('x-contract-code') || '').slice(0, 80);
    const rawDue = request.headers.get('x-due-amount');
    dueAmount = rawDue && Number.isFinite(Number(rawDue)) ? Number(rawDue) : null;
  }

  return analyzeCallVoiceNote(
    mimeType,
    audioBuffer,
    {
      target_kind: targetKind,
      customer_name: customerName,
      contract_code: contractCode,
      due_amount: dueAmount,
      staff_name: user.name,
    },
    request.signal,
  );
}

export async function handleManagerRead(user: SessionUser, params: URLSearchParams) {
  const rawStaff = params.get('staff_id');
  return readCallManagerDashboard(user, {
    store: params.get('store'),
    staff_id: rawStaff && /^\d+$/.test(rawStaff) ? Number(rawStaff) : null,
  });
}

export async function handleManagerAction(user: SessionUser, request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
    body = parsed as Record<string, unknown>;
  } catch {
    throw new CallQueueError('Yêu cầu quản lý không hợp lệ.', 400);
  }
  const action = String(body.action || '');
  if (action === 'preview_winback') {
    return previewWinbackCandidates(user, {
      store_id: body.store_id != null && body.store_id !== '' ? Number(body.store_id) : null,
      rental_type: body.rental_type as WinbackRentalType | undefined,
      min_days_since_return: body.min_days_since_return != null ? Number(body.min_days_since_return) : 30,
      max_days_since_return: body.max_days_since_return != null && body.max_days_since_return !== '' ? Number(body.max_days_since_return) : null,
    });
  }
  if (action === 'create_campaign') {
    return createWinbackCampaign(user, {
      name: String(body.name || ''),
      staff_ids: Array.isArray(body.staff_ids) ? body.staff_ids.map(Number) : [],
      per_staff_limit: Number(body.per_staff_limit || 100),
      store_id: body.store_id != null && body.store_id !== '' ? Number(body.store_id) : null,
      rental_type: body.rental_type as WinbackRentalType | undefined,
      min_days_since_return: body.min_days_since_return != null ? Number(body.min_days_since_return) : 30,
      max_days_since_return: body.max_days_since_return != null && body.max_days_since_return !== '' ? Number(body.max_days_since_return) : null,
    });
  }
  if (action === 'reassign') {
    return reassignCallAssignments(user, {
      campaign_id: body.campaign_id ? Number(body.campaign_id) : null,
      from_staff_id: Number(body.from_staff_id),
      to_staff_id: body.to_staff_id ? Number(body.to_staff_id) : null,
      limit: body.limit ? Number(body.limit) : 200,
    });
  }
  if (action === 'update_campaign_status') {
    return updateCampaignStatus(
      user,
      Number(body.campaign_id),
      String(body.status || '') as 'active' | 'paused' | 'archived',
    );
  }
  if (action === 'assign_due') {
    return assignDueOrderToStaff(
      user,
      Number(body.order_id),
      body.staff_id != null && body.staff_id !== '' ? Number(body.staff_id) : null,
    );
  }
  throw new CallQueueError('Thao tác quản lý gọi khách không hợp lệ.', 400);
}
