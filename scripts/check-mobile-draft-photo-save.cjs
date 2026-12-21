require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { load, root } = require('./lib/load-typescript.cjs');
const rules = load(path.join(root, '../shared/mobile-contract-work'));
const order = load(path.join(root, '../shared/mobile-contract-photo-order'));
const { createDraftWorkController } = load(path.join(root, '../mobile/src/lib/draft-work-controller'));

async function test() {
  const id = 60484, scope = { origin: 'https://fixture.invalid', userId: 7, storeId: 23, allStores: false };
  const now = Date.now(), input = structuredClone(require('./fixtures/mobile-draft.json'));
  input.draft.customer_id = null;
  let state = rules.createContractWork(scope, randomUUID(), input, null, now);
  const change = command => { state = rules.changeContractWork(state, scope, command, now); };
  const target = { entity: 'contracts', id, kind: 'rental', referenceId: id, revision: '11', referenceRevision: '11', snapshot: 'a'.repeat(64), label: 'QA' };
  const bytes = new Uint8Array([255, 216, 255, 224]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const files = new Map();
  for (let index = 1; index <= 22; index++) {
    const photoId = randomUUID();
    files.set(photoId, { bytes: async () => bytes.buffer });
    change({ type: 'add-photo', photo: { id: photoId, fileId: photoId, slot: `rental-${index}`, sha256,
      bytes: bytes.length, width: 640, height: 480, mimeType: 'image/jpeg', discarded: false } });
  }
  const metadata = randomUUID();
  change({ type: 'plan-metadata', key: metadata });
  change({ type: 'committed', key: metadata, receipt: { id, revision: '11', replayed: false } });
  change({ type: 'acknowledge', key: metadata });
  const pending = new Map();
  const ledger = {
    lookup: async (_, operation) => pending.get(operation) ?? null,
    async reserveExclusive(_, operation, conflicts, key) {
      const existing = conflicts.find(name => pending.has(name));
      if (existing) return { key: pending.get(existing), operation: existing, created: false };
      const issued = key();
      pending.set(operation, issued);
      return { key: issued, operation, created: true };
    },
    async complete(_, operation, key) { if (pending.get(operation) === key) pending.delete(operation); },
  };
  const head = () => ({ work: state, commitId: state.updatedAt.toString(), generation: state.attempts.length + 1 });
  const store = { load: async () => head(), async change(_, __, command) { change(command); return head(); },
    readPhoto: async (_, photoId) => files.get(photoId) };
  const controller = () => createDraftWorkController({ store, scope, workId: state.id, baseDraftId: null, initialHead: head(), ledger, makeUuid: randomUUID });
  const saved = new Map(), receiptReads = [], reviewSizes = [], uploads = [];
  const observedAt = new Date().toISOString();
  const proof = (slot, requestId) => ({ id, revision: '11', requestId, target, slot, label: slot, photoRevision: '31',
    sha256, bytes: bytes.length, actorId: 7, actorName: 'QA', recordedAt: observedAt,
    parentCurrent: true, referenceCurrent: true, photoCurrent: true, current: true, replayed: false });
  saved.set('rental-1', proof('rental-1', randomUUID()));
  let dropOnce = true;
  class ApiError extends Error {
    constructor(message, status, code) { super(message); Object.assign(this, { status, code }); }
  }
  const transport = {};
  new Function('require', 'exports', ts.transpileModule(readFileSync('mobile/src/lib/contract-photo-upload.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText)(name => {
    if (name === 'expo/fetch') return { fetch: () => assert.fail('direct path disabled') };
    assert.equal(name, '../../../shared/mobile-photo-batch');
    return load(path.join(root, '../shared/mobile-photo-batch'));
  }, transport);
  const api = {
    async signDraftPhotos() { throw new ApiError('disabled', 409, 'DIRECT_PHOTOS_DISABLED'); },
    origin: scope.origin,
    async draftPhotoReview(contractId, slots) {
      assert.equal(contractId, id);
      reviewSizes.push(slots.length);
      return slots.map(slot => ({ review: {
        target, slot, label: slot, nextSlot: null, observedAt,
        photo: saved.has(slot) ? { slot, label: slot, revision: '31', mimeType: 'image/jpeg', bytes: bytes.length,
          updatedAt: observedAt, kind: 'image', readable: true, blockedReason: null } : null,
      }, receipt: saved.get(slot) ?? null }));
    },
    async uploadRecordMedia(_, slot, expected, data, key) {
      assert.equal(expected, null);
      assert.equal(data.byteLength, bytes.length);
      assert(!saved.has(slot), `duplicate upload for ${slot}`);
      uploads.push(slot);
      saved.set(slot, proof(slot, key));
      if (slot === 'rental-6' && dropOnce) { dropOnce = false; throw Error('Fixture connection lost after commit'); }
      return saved.get(slot);
    },
    async mediaReceipt(key) {
      receiptReads.push(key);
      return { receipt: [...saved.values()].find(proof => proof.requestId === key) ?? null };
    },
  };
  const file = 'mobile/src/components/contract-photo-save.tsx';
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;

  async function mount() {
    const work = controller();
    const photos = await work.restorePhotos();
    let finished = false;
    const failures = [];
    const stubs = {
      react: { useRef: current => ({ current }), useMemo: fn => fn(), useEffect: fn => fn(),
        useState: value => [value, next => { if (typeof next === 'string' && next.startsWith('Fixture')) failures.push(next); }] },
      'react/jsx-runtime': { jsx: () => null, jsxs: () => null },
      expo: { uuid: { v4: randomUUID } },
      '@/providers/session': { useSession: () => ({ api, session: { token: 'synthetic', user: { id: 7, storeId: 23 } } }) },
      '@/theme': { useTheme: () => ({}) },
      '@/hooks/use-reduced-motion': { useReducedMotion: () => true },
      '@/lib/api': { ApiError },
      '@/lib/contract-photo-upload': transport,
      '@/lib/offline-status': load(path.join(root, '../mobile/src/lib/offline-status')),
      '@/lib/pending-writes': { pendingWrites: ledger },
      '@/lib/haptics': { haptics: { success() {} } },
      './toast': { toast: { success() {} } },
      '../../../shared/mobile-contract-photo-order': order,
      '../../../shared/mobile-record-media': load(path.join(root, '../shared/mobile-record-media')),
      '../../../shared/mobile-media-delete': load(path.join(root, '../shared/mobile-media-delete')),
    };
    const mod = { exports: {} };
    new Function('require', 'exports', code)(name => stubs[name] || {}, mod.exports);
    mod.exports.ContractPhotoSave({ contractId: id, vehicles: input.draft.vehicles, onClose() {},
      onComplete: async () => { await work.finish(); finished = true; },
      documents: { work, photos, videos: [], getPhotos: () => photos, getVideos: () => [],
        markSaved(photoId) { photos.find(photo => photo.id === photoId).savedTo = id; } },
    });
    await new Promise(resolve => setImmediate(resolve));
    return { finished, failures };
  }

  const first = await mount();
  assert.equal(first.finished, false);
  assert.deepEqual(first.failures, ['Fixture connection lost after commit']);
  assert.equal(state.status, 'open');
  const lostKey = saved.get('rental-6').requestId;
  assert.equal(pending.get(`media.contract:${id}`), lostKey);
  assert.equal((await mount()).finished, true);
  assert.deepEqual(receiptReads, [lostKey]);
  assert.deepEqual(reviewSizes, [22, 16]);
  assert.equal(uploads.length, 21);
  assert.equal(saved.size, 22);
  assert.equal(pending.size, 0);
  assert.equal(state.attempts.filter(attempt => attempt.kind === 'photo' && attempt.acknowledged).length, 22);
  console.log('PASS actual draft photo screen: one preflight for 22 slots, adopts an older receipt and safely resumes after a committed response is lost.');
}

test().catch(error => { console.error(error); process.exitCode = 1; });
