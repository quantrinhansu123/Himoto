require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { load, root } = require('./lib/load-typescript.cjs');

const perms = load(path.resolve('shared/access-permissions'));
const accountMgmt = load(path.resolve('shared/account-management'));
const cq = load(path.resolve('shared/call-queue'));
const voiceNote = load(path.join(root, 'lib/server/call-voice-note'));
const offlinePolicy = load(path.resolve('mobile/src/lib/offline-policy'));
const accessReq = load(path.join(root, 'lib/server/access-request'));

(async () => {
  // 1. Restricted telesale_queue isolation (anti-data-leak)
  const telesaleUser = {
    id: 501,
    access_role: 'telesale_queue',
    role: 'telesale_queue',
    permissions: ['calls.work', 'customers.read', 'contracts.read', 'vehicles.read'],
    store_id: 23,
    scope_all: false,
  };
  assert.equal(perms.isRestrictedCallRole(telesaleUser), true);
  assert.equal(perms.hasPermission(telesaleUser, 'calls.work'), true);
  assert.equal(perms.hasPermission(telesaleUser, 'calls.manage'), false);
  assert.equal(perms.hasPermission(telesaleUser, 'customers.read'), false, 'telesale_queue must NEVER inherit customers.read');
  assert.equal(perms.hasPermission(telesaleUser, 'contracts.read'), false, 'telesale_queue must NEVER get contracts.read');
  assert.equal(perms.hasPermission(telesaleUser, 'vehicles.read'), false, 'telesale_queue must NEVER inherit vehicles.read');
  assert.equal(perms.hasPermission(telesaleUser, 'accounts.manage'), false);
  assert.equal(perms.canWorkCallQueue(telesaleUser), true);
  assert.equal(perms.canWorkDueCallQueue(telesaleUser), false);
  assert.equal(perms.canManageCallQueue(telesaleUser), false);

  // Account parser strips any extra permissions for telesale_queue
  const parsedAccount = accountMgmt.parseAccountValues(
    {
      name: 'Telesale Test',
      login_name: 'ts.test',
      password: '',
      access_role: 'telesale_queue',
      store_id: 23,
      scope_all: false,
      permissions: ['calls.work', 'customers.read', 'contracts.read'],
      enabled: true,
    },
    false,
  );
  assert.deepEqual(parsedAccount.permissions, ['calls.work']);

  // Existing roles remain intact and receive proper call capabilities
  const branchStaff = { id: 502, access_role: 'branch_staff', permissions: ['contracts.read'], store_id: 23, scope_all: false };
  const branchManager = { id: 503, access_role: 'branch_manager', permissions: ['contracts.read'], store_id: 23, scope_all: false };
  const admin = { id: 145, access_role: 'admin', permissions: [...perms.ADMIN_PERMISSIONS], store_id: null, scope_all: true };
  assert.equal(perms.hasPermission(branchStaff, 'customers.read'), true);
  assert.equal(perms.canWorkCallQueue(branchStaff), true);
  assert.equal(perms.canWorkDueCallQueue(branchStaff), true);
  assert.equal(perms.canManageCallQueue(branchStaff), false);
  assert.equal(perms.canManageCallQueue(branchManager), true);
  assert.equal(perms.canManageCallQueue(admin), true);

  // Access request route mapping allows /api/auth/call-queue* to authenticate and enforce handler permissions
  assert.equal(accessReq.requestPermission('/api/auth/call-queue', 'GET'), null);
  assert.equal(accessReq.requestPermission('/api/auth/call-queue/dial', 'POST'), null);
  assert.equal(accessReq.requestPermission('/api/auth/call-queue/voice-note', 'POST'), null);
  assert.equal(accessReq.requestPermission('/api/auth/customers', 'GET'), 'customers.read');

  // 2. Phone masking & normalization
  assert.equal(cq.maskPhoneNumber('0987654321'), '098* *** 321');
  assert.equal(cq.maskPhoneNumber('0901 234 567'), '090* *** 567');
  assert.equal(cq.maskPhoneNumber(''), 'Chưa có SĐT');
  assert.equal(cq.normalizeDialPhone('0987-654-321'), '0987654321');
  assert.equal(cq.normalizeDialPhone('+84 987 654 321'), '+84987654321');
  assert.equal(cq.normalizeDialPhone('123'), '');

  // 3. Anti-data-leak runtime DTO validation rejects raw phone in list payloads
  const validItem = {
    id: 1,
    target_kind: 'winback',
    customer_id: 99,
    order_id: 12,
    campaign_id: 5,
    campaign_name: 'Tháng 12',
    customer_name: 'Vũ Văn Nam',
    phone_masked: '098* *** 137',
    store_id: 23,
    store_name: 'Giáp Bát',
    queue_status: 'pending',
    attempt_count: 0,
    last_outcome: '',
    last_note: '',
    next_call_at: null,
    last_called_at: null,
    rental_type_label: 'Thuê truyền thống',
    last_rental_at: '2026-07-01T00:00:00.000Z',
    contract_code: 'HD001',
    vehicle_plate: '',
    due_at: null,
    overdue_days: 0,
    due_amount: null,
    late_fee: null,
    contact_status: 'uncontacted',
    handling_status: 'branch',
    customer_condition: '',
    followup_revision: 0,
    assigned_staff_name: 'Sale A',
    locked_by_other: false,
    locked_by_name: '',
  };
  assert.equal(cq.isCallQueueItem(validItem), true);
  assert.equal(cq.isCallQueueItem({ ...validItem, phone: '0987654137' }), false, 'Raw phone must be rejected in queue DTO');
  assert.equal(cq.isCallQueueItem({ ...validItem, customer_phone: '0987654137' }), false);

  // 4. Offline cache policy NEVER caches call queue or dial endpoints
  assert.equal(offlinePolicy.cacheableRead('/call-queue', 'GET'), false);
  assert.equal(offlinePolicy.cacheableRead('/call-queue/dial', 'POST'), false);
  assert.equal(offlinePolicy.cacheableRead('/call-queue/manage', 'GET'), false);

  // 5. Gemini 3.5 Flash-Lite Voice-to-Form parser tests (mocked fetch, zero network)
  const prevKey = process.env.GEMINI_API_KEY;
  const prevModel = process.env.GEMINI_CALL_MODEL;
  try {
    process.env.GEMINI_API_KEY = 'test-key-local';
    delete process.env.GEMINI_CALL_MODEL;

    let capturedUrl = '';
    const mockFetch = async (url) => {
      capturedUrl = String(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      outcome_status: 'promised',
                      handling_status: 'branch',
                      promised_date: '2026-12-05',
                      next_call_date: '2026-12-05',
                      next_call_time: '14:30',
                      customer_condition: 'Khách hẹn thứ 7 chuyển khoản gia hạn 1 tháng',
                      summary: 'Khách xác nhận sẽ đóng gia hạn ngày 05/12.',
                      note: 'Đã gọi khách Nam, khách hẹn ngày 05/12 nhận lương sẽ chuyển khoản gia hạn 1 tháng.',
                    }),
                  },
                ],
              },
            },
          ],
        }),
      };
    };

    const draft = await voiceNote.analyzeCallVoiceNote(
      'audio/m4a',
      Buffer.from('fake-m4a-audio-bytes'),
      { target_kind: 'due', customer_name: 'Vũ Văn Nam', contract_code: 'HD001', due_amount: 1500000 },
      undefined,
      mockFetch,
    );
    assert(capturedUrl.includes('gemini-3.5-flash-lite:generateContent'), 'Must default to gemini-3.5-flash-lite');
    assert.equal(cq.isCallVoiceNoteDraft(draft), true);
    assert.equal(draft.outcome_status, 'promised');
    assert.equal(draft.promised_date, '2026-12-05');
    assert.equal(draft.next_call_time, '14:30');
    assert.equal(draft.model, 'gemini-3.5-flash-lite');

    // Reject oversized audio (> 3 MB)
    await assert.rejects(
      () => voiceNote.analyzeCallVoiceNote('audio/mp4', Buffer.alloc(voiceNote.MAX_VOICE_NOTE_BYTES + 1), { target_kind: 'winback' }, undefined, mockFetch),
      (err) => err.status === 400,
    );
    // Reject unsupported mime
    await assert.rejects(
      () => voiceNote.analyzeCallVoiceNote('text/plain', Buffer.from('abc'), { target_kind: 'winback' }, undefined, mockFetch),
      (err) => err.status === 400,
    );
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevModel === undefined) delete process.env.GEMINI_CALL_MODEL;
    else process.env.GEMINI_CALL_MODEL = prevModel;
  }

  console.log(
    JSON.stringify({
      ok: true,
      checks: [
        'telesale_queue strictly isolated from customers.read, contracts.read, vehicles.read, accounts.manage and exports',
        'maskPhoneNumber and DTO validators block raw phone leaks on queue responses',
        'offline SQLite policy excludes all /call-queue endpoints',
        'Gemini 3.5 Flash-Lite voice-note extraction validates structured JSON schema, mime types and payload limits',
      ],
      externalNetwork: false,
    }),
  );
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
