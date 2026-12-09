require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { load, root } = require('./lib/load-typescript.cjs');

const { DEPOSIT_OFFSET_NAME, DEPOSIT_OFFSET_PAYMENT_METHOD, depositLateral, depositHeldSql } = load(path.join(root, 'lib/server/contract-deposits'));
const { recordDepositOffsetPayment } = load(path.join(root, 'lib/server/contract-payments'));
const { parseReturnSettlements } = load(path.join(root, 'lib/server/return-settlements'));
const { parseMobileReturnSettlement, parseMobileReturnMoney } = load(path.join(root, 'lib/server/mobile-return-settlement'));
const { isMobileReturnPreparation, isMobileReturnPreview } = load(path.resolve(root, '../shared/mobile-returns'));
const { isMobileReturnSettlement, isMobileReturnSettlementPreview, matchesReturnSettlement } = load(path.resolve(root, '../shared/mobile-return-settlement'));
const { isMobileReturnReceipt } = load(path.resolve(root, '../shared/mobile-return-write'));
const { isMobileReturnCorrectionProfile } = load(path.resolve(root, '../shared/mobile-return-corrections'));
const { summarizeContractReceipts } = load(path.join(root, 'lib/management/contract-receipt-summary'));
const { REVENUE_LEDGER_CATEGORIES, REVENUE_LEDGER_METHODS, validRevenueLedger } = load(path.join(root, 'lib/management/revenue-ledger'));
const { RENTAL_REVENUE_CTE } = load(path.join(root, 'lib/server/rental-revenue'));
const { CASHBOOK_LIST_SQL } = load(path.join(root, 'lib/server/cashbook-list'));
const { contractNotificationText, notificationPaymentAmounts } = load(path.join(root, 'lib/server/contract-notification-content'));
const returnForm = load(path.resolve(root, '../mobile/src/lib/return-form'));

const checks = [];

async function run() {
  // 1. SQL constants & invariants
  assert.equal(DEPOSIT_OFFSET_NAME, 'order:deposit_offset');
  assert.equal(DEPOSIT_OFFSET_PAYMENT_METHOD, 4);
  assert.match(depositLateral('o'), /order:deposit_offset/);
  assert.match(depositHeldSql('dep'), /GREATEST\(dep\.paid - dep\.refunded - dep\.offset_amount, 0\)/);
  assert.match(RENTAL_REVENUE_CTE, /t\.name='order:deposit_offset'/);
  assert.match(CASHBOOK_LIST_SQL, /WHEN t\.name='order:deposit_offset' THEN 'Khấu trừ cọc \(thanh toán phí trả xe\)'/);
  assert.match(CASHBOOK_LIST_SQL, /WHEN t\.payment_method=4 THEN 'Trừ vào cọc'/);
  assert.match(CASHBOOK_LIST_SQL, /WHEN t\.payment_method=4 THEN 'Khấu trừ tiền cọc'/);
  assert.equal(REVENUE_LEDGER_CATEGORIES.deposit_offset, 'Khấu trừ cọc');
  assert.equal(REVENUE_LEDGER_METHODS.deposit_offset, 'Trừ vào cọc');
  checks.push('SQL invariants: depositLateral, rental-revenue, cashbook-list, and revenue-ledger recognize order:deposit_offset and payment_method=4');

  // 2. Web & Mobile settlement parsers accept deposit_offset for receipts, reject for refunds
  const reqId = randomUUID();
  const webParsed = parseReturnSettlements([{
    order_id: 11662,
    revision: '55',
    receipts: [{ request_id: reqId, kind: 'late_fee', amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42' }],
    refund_deferred: true,
    refund_recipient: { bank: 'MBBank', account: '0819160161', name: 'LE NGUYEN TU UYEN' },
  }]);
  assert.equal(webParsed[0].receipts[0].method, 'deposit_offset');
  assert.equal(webParsed[0].receipts[0].account_id, 0);
  // Reject non-zero account_id on deposit_offset
  assert.throws(() => parseReturnSettlements([{
    order_id: 11662, revision: '55',
    receipts: [{ request_id: randomUUID(), kind: 'late_fee', amount: '160000', method: 'deposit_offset', account_id: 5, paid_at: '2026-12-08T15:42' }],
  }]));
  // Reject deposit_offset on refund or rental_refund
  assert.throws(() => parseReturnSettlements([{
    order_id: 11662, revision: '55', receipts: [],
    refund: { request_id: randomUUID(), amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42' },
  }]));
  assert.throws(() => parseReturnSettlements([{
    order_id: 11662, revision: '55', receipts: [],
    rental_refund: { request_id: randomUUID(), amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42' },
  }]));
  const mobileMoney = parseMobileReturnMoney({
    receipts: [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42' }],
    refund_deferred: true,
  }, '55');
  assert.equal(mobileMoney.receipts[0].method, 'deposit_offset');
  assert.equal(mobileMoney.receipts[0].account_id, 0);
  assert.throws(() => parseMobileReturnMoney({
    receipts: [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account_id: 1, paid_at: '2026-12-08T15:42' }],
  }, '55'));
  assert.throws(() => parseMobileReturnMoney({
    receipts: [],
    refund: { amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42' },
  }, '55'));
  checks.push('Parsers: Web and Mobile return settlement parsers accept deposit_offset (account_id=0) on fee/debt receipts and strictly block it on refunds or non-zero accounts');

  // 3. Mobile shared DTO validators (HĐ 011662 scenario: 1.000.000 deposit, 160.000 late fee offset -> 840.000 held, completed)
  const feesPreview = {
    phase: 'fees', id: 11662, code: '011662', revision: '55', snapshot: 'a'.repeat(64), ownership: false, depositOffsetAllowed: true,
    items: [{
      id: 301, vehicleId: 201, revision: '10', name: 'WAVE', license: '29BB-026.71',
      returnAt: '2026-12-08T07:42:00+07:00', returnedAt: '2026-12-08T15:42:00+07:00',
      lateMinutes: 480, chargeableHours: 8, lateDays: 0, lateHours: 8, hourlyRate: 20000, dailyPrice: 100000,
      suggestedLateFee: 160000, lateFee: 160000, repairFee: 0, repairNote: '', earlyDiscount: 0, fee: 160000, overridden: false,
    }],
    before: { totalAmount: 500000, rentalPaid: 500000, rentalRemaining: 0, depositHeld: 1000000, rentalRefundable: 0 },
    after: { totalAmount: 660000, rentalPaid: 500000, rentalRemaining: 160000, depositHeld: 1000000, rentalRefundable: 0, remainingItems: 0, closesRental: true, depositRefundEligible: false, status: 'wait_payment' },
    totals: { lateFee: 160000, repairFee: 0, earlyDiscount: 0, fee: 160000 }, observedAt: '2026-12-08T08:42:00.000Z',
  };
  assert.equal(isMobileReturnPreview(feesPreview), true);
  const settlementInput = {
    revision: '55',
    items: [{ item_id: 301, item_revision: '10', returned_at: '2026-12-08T15:42', hourly_rate: '20000' }],
    fee_snapshot: feesPreview.snapshot,
    settlement: {
      receipts: [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42' }],
      refund_deferred: true,
      refund_recipient: { bank: 'MBBank', account: '0819160161', name: 'LE NGUYEN TU UYEN' },
    },
  };
  assert.deepEqual(parseMobileReturnSettlement(settlementInput), settlementInput);
  assert.equal(isMobileReturnSettlement(settlementInput.settlement), true);

  const settlementPreview = {
    phase: 'settlement', id: 11662, revision: '55', snapshot: 'b'.repeat(64), fees: feesPreview,
    settlement: settlementInput.settlement,
    payments: [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42', label: 'Trừ vào cọc', totalIncrease: 0 }],
    totals: { income: 160000, rentalRefund: 0, depositRefund: 0, totalIncrease: 0 },
    overpayment: false, overpaymentAcknowledged: false,
    after: { totalAmount: 660000, rentalPaid: 660000, rentalRemaining: 0, depositHeld: 840000, rentalRefundable: 0, remainingItems: 0, closesRental: true, depositRefundEligible: true, status: 'completed' },
    observedAt: feesPreview.observedAt,
  };
  assert.equal(isMobileReturnSettlementPreview(settlementPreview), true);
  assert.equal(matchesReturnSettlement(settlementPreview, settlementInput), true);
  // Mismatched post-offset depositHeld must fail validation
  assert.equal(isMobileReturnSettlementPreview({ ...settlementPreview, after: { ...settlementPreview.after, depositHeld: 1000000 } }), false);

  const writeReceipt = {
    id: 11662, revision: '56', requestId: randomUUID(), replayed: false, review: settlementPreview, recordedAt: '2026-12-08T08:42:30.000Z',
    returnedItems: [{ id: 301, vehicleId: 201, revision: '11', returnedAt: '2026-12-08T08:42:00.000Z' }],
    transactions: [{ id: 9001, requestId: randomUUID(), revision: '1', paymentRevision: '1', kind: 'late_fee', amount: 160000, method: 'deposit_offset', accountId: 0, paidAt: '2026-12-08T08:42:00.000Z' }],
    itemsCurrent: true, paymentsCurrent: true, contractCurrent: true, current: true,
  };
  assert.equal(isMobileReturnReceipt(writeReceipt), true);

  // Mobile return-form helper with deposit_offset
  const now = Date.parse('2026-12-08T09:00:00Z');
  const prepPersonal = {
    id: 11662, code: '011662', status: 'overdue', storeId: 5, revision: '55', available: true, blockedReason: null,
    ownership: false, holdActive: false, completedFromHold: false, depositOffsetAllowed: true,
    totalAmount: 500000, rentalPaid: 500000, rentalRemaining: 0, depositHeld: 1000000, rentalRefundable: 0,
    items: { page: 1, pages: 1, total: 1, rows: [{ id: 301, vehicleId: 201, name: 'WAVE', license: '29BB-026.71', revision: '10', startsAt: '2026-12-01T07:42:00+07:00', returnAt: '2026-12-08T07:42:00+07:00', completedAt: null, dailyPrice: 100000, overdue: true, reconciled: false, available: true, blockedReason: null }] },
    accounts: [{ id: 1, method: 'cash', label: 'Két CS' }, { id: 2, method: 'transfer', label: 'TK cá nhân' }],
    observedAt: '2026-12-08T08:42:00.000Z',
  };
  assert.equal(isMobileReturnPreparation(prepPersonal), true);
  const feeInput = { revision: '55', items: [{ item_id: 301, item_revision: '10', returned_at: '2026-12-08T15:42', hourly_rate: '20000' }] };
  const built = returnForm.returnSettlementInput(
    prepPersonal, feesPreview, feeInput,
    [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account: '0', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }],
    null, null, false, now, { bank: 'MBBank', recipientAccount: '0819160161', recipientName: 'LE NGUYEN TU UYEN' },
  );
  assert.equal(built.settlement.receipts[0].method, 'deposit_offset');
  assert.equal(built.settlement.receipts[0].account_id, 0);
  assert.equal(built.settlement.refund_deferred, true);
  // Full 1.000.000 offset -> effectiveDepositHeld = 0 -> NO refund_deferred!
  const fullOffset = returnForm.returnSettlementInput(
    prepPersonal, feesPreview, feeInput,
    [{ kind: 'late_fee', amount: '1000000', method: 'deposit_offset', account: '0', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }],
    null, null, false, now,
  );
  assert.equal(fullOffset.settlement.refund_deferred, undefined);
  // Company-bank contract MUST reject deposit_offset on mobile form!
  assert.throws(() => returnForm.returnSettlementInput(
    { ...prepPersonal, depositOffsetAllowed: false }, { ...feesPreview, depositOffsetAllowed: false }, feeInput,
    [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account: '0', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }],
    null, null, false, now,
  ), /tài khoản công ty/);
  // Over-deposit offset MUST fail
  assert.throws(() => returnForm.returnSettlementInput(
    prepPersonal, feesPreview, feeInput,
    [{ kind: 'late_fee', amount: '1000001', method: 'deposit_offset', account: '0', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }],
    null, null, false, now,
  ), /vượt cọc/);
  // Deposit refund exceeding post-offset balance (840.001 > 840.000) MUST fail
  assert.throws(() => returnForm.returnSettlementInput(
    prepPersonal, feesPreview, feeInput,
    [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account: '0', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }],
    null, { amount: '840001', method: 'cash', account: '1', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }, false, now,
  ), /vượt số cọc/);
  // Deposit refund equal to post-offset balance (840.000) succeeds
  const offsetPlusRefund = returnForm.returnSettlementInput(
    prepPersonal, feesPreview, feeInput,
    [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account: '0', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }],
    null, { amount: '840000', method: 'cash', account: '1', paidAt: '2026-12-08T15:42', bank: '', recipientAccount: '', recipientName: '' }, false, now,
  );
  assert.equal(offsetPlusRefund.settlement.refund.amount, '840000');

  // Return correction profile validator with deposit_offset
  assert.equal(isMobileReturnCorrectionProfile({
    id: 11662, anchorItemId: 301, code: '011662', customer: 'LÊ NGUYỄN TÚ UYÊN', revision: 'c'.repeat(64), eventKey: 'return:11662:301',
    note: '', blockedReason: null, previousAdjustment: 160000, totalAmount: 660000, rentalPaid: 500000, depositHeld: 1000000, depositOffsetAllowed: true, billing: false, allReturned: true,
    lines: [{ id: 301, vehicleId: 201, revision: '11', license: '29BB-026.71', name: 'WAVE', startsAt: '2026-12-01T07:42:00+07:00', scheduledReturnAt: '2026-12-08T07:42:00+07:00', returnedAt: '2026-12-08T15:42:00+07:00', reconciled: false, lateFee: 160000, repairFee: 0, repairNote: '', earlyDiscount: 0, hourlyRate: 20000 }],
    accounts: [{ id: 1, method: 'cash', label: 'Két CS' }],
    settlement: { revision: '56', receipts: [{ kind: 'late_fee', amount: '160000', method: 'deposit_offset', account_id: 0, paid_at: '2026-12-08T15:42' }], refund_deferred: true },
  }), true);
  checks.push('Mobile DTOs & return-form: deposit_offset updates depositHeld to 840k, blocks company-bank/over-deposit/over-refund, and clears refund_deferred on full consumption');

  // 4. Receipt summary (exact 11 keys preserved, deposit_held reduced by deposit_offset)
  const summary = summarizeContractReceipts([
    { id: 1, at: '2026-12-01T07:42:00Z', type: 'income', reason: 'Thu cọc', note: '', amount: 1000000, method: 'Chuyển khoản', account: 'TK cá nhân', actor: 'NV', status: 'Đã duyệt', status_code: 'approved', category: 'deposit' },
    { id: 2, at: '2026-12-01T07:42:00Z', type: 'income', reason: 'Thu tiền thuê', note: '', amount: 500000, method: 'Chuyển khoản', account: 'TK cá nhân', actor: 'NV', status: 'Đã duyệt', status_code: 'approved', category: 'rental' },
    { id: 3, at: '2026-12-08T08:42:00Z', type: 'income', reason: 'Thu phí trả muộn', note: '', amount: 160000, method: 'Trừ vào cọc', account: 'Khấu trừ tiền cọc', actor: 'NV', status: 'Đã duyệt', status_code: 'approved', category: 'rental' },
    { id: 4, at: '2026-12-08T08:42:00Z', type: 'expense', reason: 'Khấu trừ cọc (thanh toán phí trả xe)', note: '', amount: 160000, method: 'Trừ vào cọc', account: 'Khấu trừ tiền cọc', actor: 'NV', status: 'Đã duyệt', status_code: 'approved', category: 'deposit_offset' },
  ]);
  assert.deepEqual(Object.keys(summary).sort(), ['deposit_held', 'deposit_received', 'deposit_refunded', 'net', 'other_received', 'receipt_count', 'received', 'renewal_received', 'rental_received', 'rental_refunded', 'spent']);
  assert.equal(summary.deposit_received, 1000000);
  assert.equal(summary.deposit_refunded, 0);
  assert.equal(summary.deposit_held, 840000);
  assert.equal(summary.rental_received, 660000);
  assert.equal(summary.net, 1500000);
  checks.push('Contract receipt summary: preserves exact 11 keys, reduces deposit_held by deposit_offset (1.000.000 -> 840.000), and includes late fee in rental_received (660.000)');

  // 5. Revenue ledger client validator with deposit_offset pair
  const ledgerReport = {
    rows: [
      { id: '3', order_id: 11662, code: '011662', customer: 'LÊ NGUYỄN TÚ UYÊN', store_id: 5, store_name: 'CS Hà Đông', at: '2026-12-08T08:42:00.000Z', day: '2026-12-08', category: 'late', method: 'deposit_offset', type: 'in', amount: 160000, revenue: 160000, staff_name: 'Công ty', actor_name: 'Tú', note: 'Thu phí quá hạn (trừ vào cọc)_011662', vehicles: '29BB-026.71', start_at: null, end_at: null },
      { id: '4', order_id: 11662, code: '011662', customer: 'LÊ NGUYỄN TÚ UYÊN', store_id: 5, store_name: 'CS Hà Đông', at: '2026-12-08T08:42:00.000Z', day: '2026-12-08', category: 'deposit_offset', method: 'deposit_offset', type: 'out', amount: 160000, revenue: 0, staff_name: 'Tú', actor_name: 'Tú', note: 'Khấu trừ cọc_011662', vehicles: '29BB-026.71', start_at: null, end_at: null },
    ],
    total: 2, page: 1, pages: 1, page_size: 20, export_all: false,
    totals: {
      count: 2, contracts: 1, income_count: 1, expense_count: 1, revenue_count: 1,
      income: 160000, expense: 160000, net: 0, revenue: 160000, deposit: 0, deposit_refund: 0,
      methods: {
        cash: { income: 0, expense: 0, revenue: 0, count: 0 },
        personal: { income: 0, expense: 0, revenue: 0, count: 0 },
        company: { income: 0, expense: 0, revenue: 0, count: 0 },
        deposit_offset: { income: 160000, expense: 160000, revenue: 160000, count: 2 },
        mixed: { income: 0, expense: 0, revenue: 0, count: 0 },
        unknown: { income: 0, expense: 0, revenue: 0, count: 0 },
      },
    },
  };
  assert.equal(validRevenueLedger(ledgerReport), true);
  checks.push('Revenue ledger validator: accepts deposit_offset pair (revenue = +160.000, net cash = 0, method = deposit_offset)');

  // 6. Telegram notification formatting
  const payAmounts = notificationPaymentAmounts([{ method: 'Trừ vào cọc', payment_method: 4, value: '160000' }]);
  assert.deepEqual(payAmounts, [{ method: 'Trừ vào cọc', amount: 160000 }]);
  const telegramPartial = contractNotificationText('return', {
    code: '011662', customer: 'LÊ NGUYỄN TÚ UYÊN', phone: '', store: 'CS Hà Đông', actor: 'Nguyễn Anh Tú',
    vehicles: '29BB-026.71', vehicle_names: 'WAVE', total: '660000', at: '2026-12-08T08:42:30.000Z', photos: [],
    deposit: 1000000, refunded: 0, deposit_offset: 160000,
    return_fees: { late: 160000, repair: 0, early_discount: 0, collected: 160000, method: 'Trừ vào cọc' },
    refund_pending: { amount: 840000, bank: 'MBBank', account: '0819160161', name: 'LE NGUYEN TU UYEN' },
    payment_amounts: { return_fees: payAmounts },
  });
  assert.match(telegramPartial, /Đã thu phí \/ công nợ: 160\.000 · Trừ vào cọc/);
  assert.match(telegramPartial, /Khấu trừ vào cọc: 160\.000/);
  assert.match(telegramPartial, /Chờ kế toán hoàn cọc: 840\.000/);
  assert.match(telegramPartial, /Thu phí \/ công nợ theo hình thức: Trừ vào cọc: 160\.000 đ/);
  // Full deposit consumed by offset: must NOT emit false "chưa ghi nhận phiếu hoàn" warning!
  const telegramFull = contractNotificationText('return', {
    code: '011662', customer: 'LÊ NGUYỄN TÚ UYÊN', phone: '', store: 'CS Hà Đông', actor: 'Nguyễn Anh Tú',
    vehicles: '29BB-026.71', vehicle_names: 'WAVE', total: '1500000', at: '2026-12-08T08:42:30.000Z', photos: [],
    deposit: 1000000, refunded: 0, deposit_offset: 1000000,
    return_fees: { late: 1000000, repair: 0, early_discount: 0, collected: 1000000, method: 'Trừ vào cọc' },
  });
  assert.match(telegramFull, /Khấu trừ vào cọc: 1\.000\.000/);
  assert.doesNotMatch(telegramFull, /chưa ghi nhận phiếu hoàn/);
  checks.push('Telegram formatting: displays Trừ vào cọc, Khấu trừ vào cọc, remaining 840k refund, and suppresses false missing-refund warning on full offset');

  // 7. Mock DB test for recordDepositOffsetPayment: company block, over-deposit block, and atomic paired insert
  function makeMockDb(state) {
    const inserts = [];
    const updates = [];
    const client = {
      inserts, updates,
      async query(sql, params = []) {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.startsWith('SET LOCAL') || s.startsWith('SELECT pg_advisory_xact_lock') || s.startsWith('LOCK TABLE')) return { rows: [], rowCount: 0 };
        if (s.startsWith('SELECT request_hash, transaction_id FROM himoto.management_contract_payments')) {
          return { rows: [], rowCount: 0 };
        }
        if (s.startsWith('SELECT xmin::text AS revision,draft_payload FROM himoto.orders')) {
          return { rows: [{ revision: state.revision, draft_payload: {} }], rowCount: 1 };
        }
        if (s.startsWith('UPDATE himoto.orders SET pid=pid+$2')) {
          state.rentalPaid += Number(params[1]);
          state.revision = String(Number(state.revision) + 1);
          updates.push({ kind: 'pid', delta: Number(params[1]) });
          return { rows: [], rowCount: 1 };
        }
        if (s.startsWith("UPDATE himoto.orders o SET order_status='completed'")) {
          state.status = 'completed';
          updates.push({ kind: 'status', to: 'completed' });
          return { rows: [], rowCount: 1 };
        }
        if (s.includes('FROM himoto.orders o') && s.includes('deposit_offset')) {
          return {
            rows: [{
              id: state.id, code: state.code, status: state.status, store_id: 5,
              total: String(state.total), draft_payload: {}, deposit_amount: state.depositPaid,
              rental_paid: state.rentalPaid, deposit_paid: state.depositPaid,
              deposit_refunded: state.depositRefunded, deposit_offset: state.depositOffset,
              revision: state.revision, rental_refunded: 0, company_paid_amount: state.companyPaid,
              company_payment_count: state.companyPaid > 0 ? 1 : 0, end_date: '2026-12-08T07:42:00Z',
            }],
            rowCount: 1,
          };
        }
        if (s.includes('FROM himoto.order_vehicle_details')) return { rows: [], rowCount: 0 };
        if (s.includes('FROM himoto.banks')) return { rows: [], rowCount: 0 };
        if (s.includes('FROM himoto.cash')) return { rows: [], rowCount: 0 };
        if (s.includes('FROM himoto.transactions') && s.startsWith('SELECT')) {
          if (state.companyPaid > 0) {
            return {
              rows: [{
                id: 101, tx_status: 'approved', type: 'in', name: 'order:rental_fees', amount: state.companyPaid,
                paid_at: '2026-12-01T07:42:00Z', note: '', actor: 'NV', revision: '1', bank_id: 9, cash_id: null,
                payment_method: 2, method: 'CK tài khoản công ty', account: 'TK Công ty', bank_owner_type: 'company', renewal_payload: null,
              }],
              rowCount: 1,
            };
          }
          return { rows: [], rowCount: 0 };
        }
        if (s.startsWith('INSERT INTO himoto.transactions')) {
          const id = 500 + inserts.length + 1;
          inserts.push({ id, sql: s, params });
          if (params[2] === DEPOSIT_OFFSET_NAME) state.depositOffset += Number(params[3]);
          return { rows: [{ id }], rowCount: 1 };
        }
        if (s.startsWith('INSERT INTO himoto.management_contract_payments')) {
          inserts.push({ kind: 'idempotency', params });
          return { rows: [], rowCount: 1 };
        }
        throw new Error('Unexpected SQL in mock: ' + s);
      },
    };
    return client;
  }

  // 7a. Company-bank contract MUST reject with 409
  const companyDb = makeMockDb({ id: 11662, code: '011662', status: 'wait_payment', total: 660000, rentalPaid: 500000, depositPaid: 1000000, depositRefunded: 0, depositOffset: 0, companyPaid: 500000, revision: '55' });
  await assert.rejects(() => recordDepositOffsetPayment(companyDb, 11662, 7, {
    request_id: randomUUID(), revision: '55', amount: '160000', paid_at: '2026-12-08T15:42', kind: 'late_fee',
  }), err => err.status === 409 && /tài khoản công ty/.test(err.message));
  assert.equal(companyDb.inserts.length, 0);

  // 7b. Over-deposit MUST reject with 409
  const overDb = makeMockDb({ id: 11662, code: '011662', status: 'wait_payment', total: 1660000, rentalPaid: 500000, depositPaid: 1000000, depositRefunded: 0, depositOffset: 0, companyPaid: 0, revision: '55' });
  await assert.rejects(() => recordDepositOffsetPayment(overDb, 11662, 7, {
    request_id: randomUUID(), revision: '55', amount: '1000001', paid_at: '2026-12-08T15:42', kind: 'late_fee',
  }), err => err.status === 409 && /vượt cọc/.test(err.message));
  assert.equal(overDb.inserts.length, 0);

  // 7c. Personal-bank contract (HĐ 011662) succeeds: inserts paired NULL-bank/cash payment_method=4 rows, increments pid, updates status to completed, leaves 840k held
  const okState = { id: 11662, code: '011662', status: 'wait_payment', total: 660000, rentalPaid: 500000, depositPaid: 1000000, depositRefunded: 0, depositOffset: 0, companyPaid: 0, revision: '55' };
  const okDb = makeMockDb(okState);
  const res = await recordDepositOffsetPayment(okDb, 11662, 7, {
    request_id: randomUUID(), revision: '55', amount: '160000', paid_at: '2026-12-08T15:42', kind: 'late_fee',
  });
  assert.equal(res.replayed, false);
  assert.equal(res.transaction_id, 501);
  assert.equal(res.offset_transaction_id, 502);
  assert.equal(res.context.status, 'completed');
  assert.equal(res.context.remaining, 0);
  assert.equal(res.context.deposit_held, 840000);
  assert.equal(res.context.deposit_offset, 160000);
  // Verify paired rows have NULL bank_id/cash_id and payment_method = 4
  const [revInsert, offInsert] = okDb.inserts;
  assert.equal(revInsert.params[2], 'order:return_late');
  assert.equal(revInsert.params[3], 160000);
  assert.equal(revInsert.params[7], 4);
  assert.match(revInsert.sql, /NULL,NULL,\$8,NULL,'order'/);
  assert.equal(offInsert.params[2], 'order:deposit_offset');
  assert.equal(offInsert.params[3], 160000);
  assert.equal(offInsert.params[7], 4);
  assert.equal(offInsert.params[8], 501);
  assert.match(offInsert.sql, /NULL,NULL,\$8,NULL,'deposit_offset'/);
  checks.push('recordDepositOffsetPayment: blocks company-bank & over-deposit with 409; atomically writes paired NULL-account payment_method=4 rows, closes wait_payment -> completed, and reduces deposit_held to 840k');

  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
