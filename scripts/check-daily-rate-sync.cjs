require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { load, root } = require('./lib/load-typescript.cjs');

const { dailyPriceSql } = load(path.join(root, 'lib/server/contract-deposits'));
const { updateOwnershipTerms, readOwnershipTerms } = load(path.join(root, 'lib/server/ownership-terms'));
const { parseRenewalInput, recordContractRenewal } = load(path.join(root, 'lib/server/contract-renewals'));
const { withContractOverdue } = load(path.join(root, 'lib/management/contract-overdue'));
const { legacyOwnershipFeeReader } = load(path.join(root, 'lib/server/legacy-ownership-overdue'));
const { reviewRenewal } = load(path.resolve(root, '../mobile/src/lib/renewal-form'));

const checks = [];
const manager = { id: 162, name: 'Quản lý QA', access_role: 'ownership_manager', scope_all: true, store_id: null, permissions: ['contracts.read', 'contracts.draft'] };

async function run() {
  // 1. dailyPriceSql structure & ordering invariants
  const sql = dailyPriceSql('d', 'o');
  assert.doesNotMatch(sql, /completed_at/, 'dailyPriceSql must not reference completed_at so legacy-cutover temp table stays compatible');
  const idxInstallment = sql.indexOf('installment_plan');
  const idxRenewalRate = sql.indexOf('renewal_daily_rates');
  const idxOwnershipRate = sql.indexOf('ownership_terms');
  const idxLegacy = sql.indexOf('legacy_migration');
  const idxSub = sql.lastIndexOf('d.substitute_unit_price > 0');
  const idxHiring = sql.lastIndexOf('d.hiring_fee > 0');
  assert(idxInstallment > 0 && idxInstallment < idxRenewalRate && idxRenewalRate < idxOwnershipRate && idxOwnershipRate < idxLegacy && idxLegacy < idxSub && idxSub < idxHiring,
    'dailyPriceSql precedence must be installment_plan -> renewal_daily_rates -> ownership_terms -> legacy -> native substitute_unit_price -> hiring_fee');
  checks.push('dailyPriceSql: enforces exact precedence (renewal_daily_rates -> ownership_terms -> native substitute_unit_price -> hiring_fee) without referencing completed_at');

  // 2. Ownership terms update (VPS-28815 native single & multi-vehicle + legacy)
  async function runOwnershipCase({ legacy, lineIds, initialRate, newRate }) {
    let order = {
      id: 28815, contract_number: 'VPS-28815', order_status: 'overdue', store_id: 35, rental_type: 'ownership', revision: '7',
      draft_payload: {
        ...(legacy ? { legacy_migration: { sourceStoreId: '29' } } : {}),
        overdue_daily_rate_review: { [String(lineIds[0])]: { amount: String(initialRate) } },
        management_composer: {
          draft: { unit_price: String(initialRate) },
          profile: { ownership_term_months: '6' },
          renewal_daily_rates: { [String(lineIds[0])]: initialRate },
        },
      },
    };
    const lineUpdates = [];
    let reviewRecorded = false;
    const db = {
      async query(text, params = []) {
        const s = text.replace(/\s+/g, ' ').trim();
        if (s.startsWith('SET LOCAL')) return { rows: [], rowCount: 0 };
        if (s.startsWith('INSERT INTO himoto.management_overdue_rate_reviews')) { reviewRecorded = true; return { rows: [], rowCount: 1 }; }
        if (s.startsWith('UPDATE himoto.orders SET draft_payload=')) {
          order = { ...order, draft_payload: JSON.parse(params[1]), revision: '8' };
          return { rows: [{ revision: '8' }], rowCount: 1 };
        }
        if (s.startsWith('UPDATE himoto.order_vehicle_details SET substitute_unit_price=')) {
          lineUpdates.push({ id: params[0], rate: params[1], legacy: params[2], sql: s });
          return { rows: [], rowCount: 1 };
        }
        if (s.includes('FROM himoto.orders o WHERE o.id=$1')) return { rows: [structuredClone(order)], rowCount: 1 };
        if (s.startsWith('SELECT id FROM himoto.order_vehicle_details')) return { rows: lineIds.map(id => ({ id })), rowCount: lineIds.length };
        if (s.startsWith('SELECT substitute_unit_price,type FROM himoto.order_vehicle_details')) return { rows: lineIds.map(() => ({ substitute_unit_price: initialRate, type: 'day' })), rowCount: lineIds.length };
        throw new Error('Unexpected SQL: ' + s);
      },
    };
    const saved = await updateOwnershipTerms(db, 28815, manager, {
      revision: '7', request_id: randomUUID(), term_months: '6', daily_amount: String(newRate),
    });
    return { saved, order, lineUpdates, reviewRecorded, db };
  }

  // 2a. Native single vehicle (VPS-28815: 190k -> 180k)
  const nativeSingle = await runOwnershipCase({ legacy: false, lineIds: [501], initialRate: 190000, newRate: 180000 });
  assert.equal(nativeSingle.saved.daily_amount, 180000);
  assert.equal(nativeSingle.reviewRecorded, true);
  assert.equal(nativeSingle.order.draft_payload.overdue_daily_rate_review, undefined);
  assert.equal(nativeSingle.order.draft_payload.management_composer.renewal_daily_rates, undefined);
  assert.deepEqual(nativeSingle.order.draft_payload.management_composer.ownership_terms.line_daily_amounts, { '501': 180000 });
  assert.equal(nativeSingle.lineUpdates.length, 1);
  assert.equal(nativeSingle.lineUpdates[0].rate, 180000);
  assert.equal(nativeSingle.lineUpdates[0].legacy, false);
  assert.match(nativeSingle.lineUpdates[0].sql, /hiring_fee=CASE WHEN \$3::boolean THEN hiring_fee ELSE \$2 END/);

  // 2b. Native multi-vehicle (360k across 2 vehicles -> 180k each)
  const nativeMulti = await runOwnershipCase({ legacy: false, lineIds: [501, 502], initialRate: 380000, newRate: 360000 });
  assert.equal(nativeMulti.lineUpdates.length, 2);
  assert.deepEqual(nativeMulti.lineUpdates.map(u => [u.id, u.rate]), [[501, 180000], [502, 180000]]);
  assert.deepEqual(nativeMulti.order.draft_payload.management_composer.ownership_terms.line_daily_amounts, { '501': 180000, '502': 180000 });

  // 2c. Legacy ownership keeps legacy flag = true (preserving period total in hiring_fee)
  const legacySingle = await runOwnershipCase({ legacy: true, lineIds: [501], initialRate: 190000, newRate: 180000 });
  assert.equal(legacySingle.lineUpdates[0].legacy, true);
  assert.equal(legacySingle.lineUpdates[0].rate, 180000);

  // 2d. readOwnershipTerms reflects saved renewal_daily_rates when newer
  const renewalOverrideOrder = {
    id: 24564, contract_number: 'VPS-24564', order_status: 'overdue', store_id: 35, rental_type: 'ownership', revision: '9',
    draft_payload: { management_composer: { ownership_terms: { daily_amount: 190000 }, renewal_daily_rates: { '601': 175000 } } },
  };
  const readFromRenewal = await readOwnershipTerms({
    async query(text) {
      if (text.includes('FROM himoto.orders')) return { rows: [renewalOverrideOrder], rowCount: 1 };
      if (text.includes('FROM himoto.order_vehicle_details')) return { rows: [{ id: 601 }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
  }, 24564, manager);
  assert.equal(readFromRenewal.daily_amount, 175000);
  checks.push('ownership-terms: syncs substitute_unit_price & hiring_fee across single/multi-vehicle active lines, clears stale overdue_daily_rate_review & renewal_daily_rates, and reads newer renewal rates');

  // 3. Overdue calculation (VPS-28815: 1d 22h 57m overdue = 2 days -> 360.000 đ, not 380.000 đ)
  const now = Date.parse('2026-12-09T15:37:00+07:00');
  const due = '2026-12-07T16:40:00+07:00'; // 1 day 22h 57m overdue
  const nativeRow = withContractOverdue({
    id: 28815, code: 'VPS-28815', name: 'VPS-28815', status: 'overdue', rental_type: 'ownership',
    total_amount: 1000000, paid_amount: 1000000,
    overdue_items_json: JSON.stringify([{ return_at: due, daily_price: 180000, reviewed_late_daily_price: null }]),
  }, now);
  assert.equal(nativeRow.overdue_fee_estimate, 360000);

  // Legacy ownership contract with explicit daily_price overrides stale substitute_unit_price
  const reader = legacyOwnershipFeeReader({ async query() { return { rows: [] }; } }, true);
  const [enrichedLegacy] = await reader([{
    id: 28815, code: 'VPS-28815', name: 'VPS-28815', status: 'overdue', rental_type: 'ownership',
    legacy_source_store_id: '29', total_amount: 1000000, paid_amount: 1000000,
    overdue_items_json: JSON.stringify([{ return_at: due, daily_price: 180000, has_explicit_daily_price: true, substitute_unit_price: 190000, vehicle_type: 'xe_dien', price_type: 'day', handler_price: 0 }]),
  }]);
  const legacyOverdue = withContractOverdue(enrichedLegacy, now);
  assert.equal(legacyOverdue.overdue_fee_estimate, 360000);
  checks.push('Overdue calculation: VPS-28815 (1d 22h 57m late) computes 360.000 đ at 180k/day for both native and legacy ownership contracts');

  // 4. Renewal parser + recordContractRenewal daily_rate persistence
  const validRenewal = parseRenewalInput({
    item_id: 301, item_revision: '11', order_revision: '100',
    return_at: '2026-12-04T15:15', amount: '180000', expected_amount: '180000', daily_rate: '180000', note: '',
  });
  assert.equal(validRenewal.daily_rate, '180000');
  for (const badRate of ['0', '-100', '180.5', '1000000000', '', 180000]) {
    assert.throws(() => parseRenewalInput({
      item_id: 301, item_revision: '11', order_revision: '100',
      return_at: '2026-12-04T15:15', amount: '180000', daily_rate: badRate, note: '',
    }));
  }

  let savedPayload = null;
  let rateAuditRecorded = false;
  const renewalDb = {
    async query(text, params = []) {
      const s = text.replace(/\s+/g, ' ').trim();
      if (s.startsWith('SET LOCAL')) return { rows: [], rowCount: 0 };
      if (s.includes('FROM himoto.order_vehicle_details d JOIN himoto.orders o') && s.includes('FOR UPDATE OF d,o')) {
        return {
          rows: [{
            id: 301, vehicle_id: 201, rent_at: '2026-11-01T15:15:00+07:00', return_at: '2026-12-03T15:15:00+07:00', completed_at: null,
            item_revision: '11', total: '1000000', pid: 1000000, order_status: 'overdue', store_id: 35, customer_source: '',
            draft_payload: { overdue_daily_rate_review: { '301': { amount: '190000' } }, management_composer: { versions: [] } },
            order_revision: '100', code: 'VPS-24564', vehicle_name: 'Evo', license: '89AB-588.48',
          }],
          rowCount: 1,
        };
      }
      if (s.includes('FROM himoto.transactions') && s.includes('order:deposit')) return { rows: [{ paid: 0 }], rowCount: 1 };
      if (s.includes('FROM himoto.staff_profiles')) return { rows: [], rowCount: 0 };
      if (s.includes('AS rate FROM himoto.order_vehicle_details d JOIN himoto.orders o')) return { rows: [{ rate: null }], rowCount: 1 };
      if (s.startsWith('INSERT INTO himoto.management_overdue_rate_reviews')) { rateAuditRecorded = true; return { rows: [], rowCount: 1 }; }
      if (s.includes('FROM himoto.management_contract_notifications')) return { rows: [{ max_version: 1 }], rowCount: 1 };
      if (s.includes('FROM himoto.management_record_photos')) return { rows: [{ max_version: 1 }], rowCount: 1 };
      if (s.startsWith('UPDATE himoto.order_vehicle_details SET return_at=')) return { rows: [], rowCount: 1 };
      if (s.startsWith('UPDATE himoto.orders SET total=')) { savedPayload = JSON.parse(params[2]); return { rows: [], rowCount: 1 }; }
      throw new Error('Unexpected SQL in renewal mock: ' + s);
    },
  };
  await recordContractRenewal(renewalDb, 24564, 7, validRenewal);
  assert.equal(rateAuditRecorded, true);
  assert.equal(savedPayload.management_composer.renewal_daily_rates['301'], 180000);
  assert.equal(savedPayload.management_composer.versions[0].daily_rate, 180000);
  assert.equal(savedPayload.overdue_daily_rate_review['301'], undefined);
  checks.push('recordContractRenewal: validates daily_rate, persists renewal_daily_rates[item_id], records version daily_rate, audits rate review, and clears stale overdue_daily_rate_review');

  // 5. Mobile reviewRenewal includes daily_rate only when saveDailyRate=true & unit='day' & changed
  const prep = {
    id: 24564, code: 'VPS-24564', status: 'overdue', storeId: 35, revision: '100', available: true, blockedReason: null, nextVersion: 2,
    totalAmount: 1000000, rentalPaid: 1000000, rentalRemaining: 0,
    items: { page: 1, pages: 1, total: 1, rows: [{ id: 301, vehicleId: 201, name: 'Evo', license: '89AB-588.48', revision: '11', returnAt: '2026-12-03T15:15:00+07:00', dailyPrice: null, renewalAmount: 0 }] },
    accounts: [{ id: 1, method: 'cash', label: 'Két' }],
    evidence: { requiredForCollection: true, slot: 'renewal-2-document-1', present: true }, observedAt: '2026-12-09T08:00:00Z',
  };
  const mobSaved = reviewRenewal(prep, prep.items.rows[0], {
    returnAt: '2026-12-04T15:15', amount: '180000', outsideAmount: '', outsideName: '', note: '',
    collected: false, method: 'cash', account: '', paidAt: '', reviewedBill: null, unit: 'day', rate: '180000', saveDailyRate: true,
  }, Date.parse('2026-12-09T08:00:00Z'));
  assert.equal(mobSaved.daily_rate, '180000');

  const mobUnchecked = reviewRenewal(prep, prep.items.rows[0], {
    returnAt: '2026-12-04T15:15', amount: '180000', outsideAmount: '', outsideName: '', note: '',
    collected: false, method: 'cash', account: '', paidAt: '', reviewedBill: null, unit: 'day', rate: '180000', saveDailyRate: false,
  }, Date.parse('2026-12-09T08:00:00Z'));
  assert.equal('daily_rate' in mobUnchecked, false);

  const mobHourly = reviewRenewal(prep, prep.items.rows[0], {
    returnAt: '2026-12-03T16:15', amount: '20000', outsideAmount: '', outsideName: '', note: '',
    collected: false, method: 'cash', account: '', paidAt: '', reviewedBill: null, unit: 'hour', rate: '20000', saveDailyRate: true,
  }, Date.parse('2026-12-09T08:00:00Z'));
  assert.equal('daily_rate' in mobHourly, false);

  const mobSamePrice = reviewRenewal(prep, { ...prep.items.rows[0], dailyPrice: 180000 }, {
    returnAt: '2026-12-04T15:15', amount: '180000', outsideAmount: '', outsideName: '', note: '',
    collected: false, method: 'cash', account: '', paidAt: '', reviewedBill: null, unit: 'day', rate: '180000', saveDailyRate: true,
  }, Date.parse('2026-12-09T08:00:00Z'));
  assert.equal('daily_rate' in mobSamePrice, false);
  checks.push('Mobile reviewRenewal: sends daily_rate only when saveDailyRate=true, unit=day, and rate differs from current dailyPrice');

  console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
