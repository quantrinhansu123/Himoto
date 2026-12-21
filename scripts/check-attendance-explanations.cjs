// Local synthetic data only. Node 22+ SQLite stands in for the encrypted native database.
require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const { load } = require('./lib/load-typescript.cjs');
const { deliverExplanation } = load(path.resolve('shared/explanation-delivery'));
const { createApi } = load(path.resolve('mobile/src/lib/api'));
const { filterRegistrationStaff, registrationExcel } = load(path.resolve('shared/mobile-shift-registration'));

async function delivery() {
  let sends = 0, lookups = 0;
  const receipt = { id: '14' };
  const lost = () => { sends++; throw Object.assign(Error('Response lost'), { status: 0 }); };
  const found = async () => { lookups++; return receipt; };
  assert.deepEqual(await deliverExplanation(lost, found, () => {}), receipt);
  assert.deepEqual([sends, lookups], [1, 1]);
  assert.deepEqual(await deliverExplanation(lost, found, () => {}, true), receipt);
  assert.deepEqual([sends, lookups], [1, 2]);
  sends = 0;
  assert.deepEqual(await deliverExplanation(async () => sends ? receipt : lost(), async () => null, () => {}), receipt);
  assert.equal(sends, 1);
  sends = 0;
  await assert.rejects(deliverExplanation(lost, async () => null, () => {}), { status: 0 });
  assert.equal(sends, 2);
  await assert.rejects(deliverExplanation(async () => { throw Object.assign(Error('Invalid'), { status: 400 }); }, found, () => {}), { status: 400 });
  assert.equal(lookups, 2);

  const headers = [], progress = [];
  const form = new FormData();
  form.set('request_id', randomUUID());
  global.XMLHttpRequest = class {
    upload = {};
    open(method, url) { assert.equal(method, 'POST'); assert.equal(url, 'https://example.invalid/api/mobile/v1/attendance/explanations'); }
    setRequestHeader(key, value) { if (key.toLowerCase() === 'authorization') headers.push(value); }
    send(body) {
      assert.equal(this.withCredentials, false); assert.equal(body, form);
      this.upload.onprogress({ loaded: 3, total: 4 });
      this.status = headers.length === 1 ? 401 : 200;
      this.responseText = JSON.stringify(this.status === 200 ? receipt : {});
      this.onload(); this.onloadend();
    }
  };
  let token = 'old';
  const api = createApi('https://example.invalid', token, undefined, undefined, {
    current: () => token, token: async refresh => { if (refresh) token = 'new'; return token; },
  });
  assert.deepEqual(await api.createAttendanceExplanation(form, p => progress.push(p)), receipt);
  assert.deepEqual(headers, ['Bearer old', 'Bearer new']);
  assert.ok(progress.some(text => text.includes('75%')));
  delete global.XMLHttpRequest;
}

async function drafts() {
  const sqlite = new DatabaseSync(':memory:');
  const db = {
    execAsync: sql => sqlite.exec(sql),
    runAsync: (sql, ...args) => sqlite.prepare(sql).run(...args),
    getFirstAsync: (sql, ...args) => sqlite.prepare(sql).get(...args),
  };
  const files = new Map();
  class File {
    constructor(_, name) { this.uri = 'file:///cache/' + name; }
    create() { assert(!files.has(this.uri)); }
    async write(bytes) { await new Promise(resolve => setImmediate(resolve)); files.set(this.uri, bytes); }
    get exists() { return files.has(this.uri); }
    delete() { files.delete(this.uri); }
  }
  const moduleShim = { exports: {} };
  const source = fs.readFileSync('mobile/src/lib/explanation-draft.ts', 'utf8');
  new Function('require','exports',ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(name => {
    if (name === 'expo') return { uuid: { v4: randomUUID } };
    if (name === 'expo-file-system') return { File, Paths: { cache: '/cache' } };
    if (name === './photo-batch-store') return { openPhotoDatabase: async () => db };
    if (name.endsWith('shared/attendance-explanations')) return load(path.resolve('shared/attendance-explanations'));
    throw Error(name);
  }, moduleShim.exports);
  const open = moduleShim.exports.openExplanationDraft;
  const draft = await open('actor1');
  const photos = [1,2,3,4].map(i => ({ size: 3, width: 1, height: 1, bytes: async () => Uint8Array.of(255, 216, i).buffer }));
  const payload = { kind: 'other', reason: 'test', date: '2026-12-21', store: '', requestId: randomUUID(), photos };
  await Promise.all([draft.save({ ...payload, reason: '' }), draft.save(payload)]);
  assert.equal(await (await open('actor2')).read(), null);
  const reopened = await open('actor1'), restored = await reopened.read();
  assert.equal(restored.requestId, payload.requestId);
  assert.equal(restored.reason, payload.reason);
  assert.equal(restored.photos.length, 4);
  restored.photos.forEach((photo, i) => assert.equal(files.get(photo.uri)[2], i + 1));
  await reopened.save({ ...restored, photos: restored.photos.slice(1), requestId: '' });
  await reopened.release(restored.photos);
  assert.equal(files.size, 0);
  const remaining = await reopened.read();
  assert.equal(remaining.photos.length, 3);
  assert.equal(files.get(remaining.photos[0].uri)[2], 2);
  await reopened.clear();
  await reopened.release(remaining.photos);
  assert.equal(await draft.read(), null);
  sqlite.close();
}

function filters() {
  const staff = [1, 2, 3].map(id => ({ id, name: 'Name ' + id, store_id: id, store_name: 'Store ' + id, position: 'Staff' }));
  const data = { staff, registrations: [], from: '2026-12-21', to: '2026-12-21' };
  assert.deepEqual(filterRegistrationStaff(staff, ['1','2']).map(p => p.id), [1,2]);
  assert.deepEqual(filterRegistrationStaff(staff, ['2'], '1'), []);
  assert.deepEqual(registrationExcel(data, ['1','2'], '', '2').rows.map(r => r[1]), ['Name 2']);
}
(async () => {
  filters(); await delivery(); await drafts();
  console.log('PASS multi-store export, response loss, bounded retries, auth refresh, upload progress, draft isolation/reopen/removal');
})().catch(error => { console.error(error); process.exitCode = 1; });
