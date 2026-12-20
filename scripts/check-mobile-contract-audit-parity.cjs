require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const ts = require('typescript');
const { load, root } = require('./lib/load-typescript.cjs');

const shared = name => load(path.resolve(root, '../shared', name));
const tick = () => new Promise(resolve => setImmediate(resolve));

function renderInlineReturnMedia(fixture) {
  const slots = [];
  const effects = [];
  let index = 0;
  const react = {
    useState(initial) {
      const id = index++;
      if (!(id in slots)) slots[id] = { value: initial };
      return [slots[id].value, value => { slots[id].value = value; }];
    },
    useRef(current) { const id = index++; return slots[id] ??= { current }; },
    useMemo(make) { return make(); },
    useEffect(run, deps) {
      const id = index++;
      if (deps.some((value, i) => slots[id]?.deps[i] !== value) || !(id in slots)) {
        effects.push(() => { slots[id]?.cleanup?.(); slots[id] = { deps, cleanup: run() }; });
      }
    },
  };
  const element = (type, props) => ({ type, props });
  const nil = () => {};
  const imports = {
    react, 'react/jsx-runtime': { jsx: element, jsxs: element },
    'react-native': { Platform: { OS: 'android' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@tanstack/react-query': {
      useQuery: () => ({ data: fixture.workspace, refetch: async () => {} }),
      useQueryClient: () => ({ invalidateQueries: async ({queryKey}) => { fixture.invalidated.push(queryKey[0]); } }),
    },
    expo: { uuid: { v4: randomUUID } },
    'lucide-react-native': {},
    '@/providers/session': { useSession: () => ({ api: fixture.api, session: { user: { id: 7 } } }) },
    '@/lib/api': { ApiError: class extends Error {} },
    '@/lib/haptics': { haptics: { success: nil } },
    '@/lib/record-media-photo': { selectRecordMediaPhotos: fixture.choosePhotos },
    '@/lib/record-video': {
      selectContractVideos: fixture.chooseVideo,
      uploadSignedRecordVideo: async () => ({ fixture: true }),
    },
    '@/lib/direct-record-video': { isDirectVideoCandidate: async () => false },
    '@/lib/prepare-photo': {},
    'expo-file-system': {},
    'expo-image-picker': {},
    '@/theme': { useTheme: () => ({}) },
    './ui': { Button: 'Button', Card: 'Card', InlineError: 'Error' },
    './bill-photo': { PhotoGrid: 'PhotoGrid', PhotoGridCell: 'PhotoGridCell', BillPhoto: 'BillPhoto' },
    './record-video-player': {},
    './editor-sheet': {},
    './toast': { toast: { success: nil } },
    './collapsible-list': { CollapsibleList: 'CollapsibleList' },
  };
  const source = fs.readFileSync(path.resolve(root, '../mobile/src/components/inline-record-media.tsx'), 'utf8');
  const compiled = ts.transpileModule(source, {compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', compiled)(name => {
    if (name.startsWith('../../../shared/')) return shared(name.split('/').at(-1));
    assert(name in imports, name);
    return imports[name];
  }, module, module.exports);
  const props = {
    target: fixture.workspace.target, onBusyChange: state => { fixture.busy = state; },
    onPendingChange: state => { fixture.pending = state; },
  };
  const render = () => {
    index = 0;
    const result = module.exports.InlineRecordMedia(props);
    while (effects.length) effects.shift()();
    return result;
  };
  function find(node, label) {
    if (!node) return null;
    if (Array.isArray(node)) return node.map(child => find(child, label)).find(Boolean);
    if (node.type === 'Button' && node.props.label === label) return node.props;
    return find(node.props?.children, label);
  }
  return {
    async press(label) {
      const button = find(render(), label);
      assert(button && !button.disabled, label);
      button.onPress();
      await tick();
      render();
    },
    render,
    unmount: () => slots.forEach(slot => slot.cleanup?.()),
  };
}

async function main() {
  const committed = new Map(), attempts = [], discarded = [];
  let loseResponse = true;
  const prepare = name => ({uri: `qa://${name}`, bytes: async () => new ArrayBuffer(8), dispose: () => discarded.push(name)});
  const createFixture = referenceId => {
    const target = { entity:'contracts', id:101, kind:'return', referenceId, snapshot:`return-${referenceId}` };
    const checkTarget = value => assert.deepEqual(value,target);
    const write = async (value, slot, key) => {
      checkTarget(value);
      assert(slot.startsWith(`return-${referenceId}-`));
      attempts.push([referenceId,slot,key]);
      if (committed.has(key)) {
        assert.deepEqual(committed.get(key),[referenceId,slot]);
        return;
      }
      committed.set(key,[referenceId,slot]);
      if (loseResponse) { loseResponse=false; throw Error('Fixture offline after commit'); }
    };
    return {
      invalidated: [],
      workspace: { target, rows:[], slots:[
        {slot:`return-${referenceId}-1`,label:'Ảnh trước',kind:'image'},
        {slot:`return-${referenceId}-video-1`,label:'Video',kind:'video'},
      ] },
      api: {
        uploadRecordMedia: (value,slot,_expected,_bytes,key) => write(value,slot,key),
        saveRecordVideo: (info,_cloud,key) => write(info.target,info.slot,key),
        mediaSlotInfo: async (value,slot) => { checkTarget(value);return { target,slot,photo:null }; },
        videoUploadConfig: async () => ({direct:false}), signRecordVideo: async () => ({}),
      },
      choosePhotos: async (camera,_signal,accept) => {
        if (camera) await accept(prepare('camera'),0,1);
        else {
          await accept(prepare('album-a'),0,2);
          await accept(prepare('album-b'),1,2);
        }
      },
      chooseVideo: async (_max,_signal,accept) => accept(prepare('video')),
    };
  };
  const first = createFixture(201), queue = renderInlineReturnMedia(first);
  await queue.press('Chọn nhiều ảnh');
  await queue.press('Chụp ảnh');
  await queue.press('Chọn video');
  assert.equal(committed.size,0);
  assert(first.pending && !first.busy);
  await queue.press('Lưu ảnh / video');
  assert.equal(committed.size,1);
  assert(first.pending && !first.busy);
  await queue.press('Lưu ảnh / video');
  assert.equal(committed.size,4);
  assert.deepEqual(attempts[0],attempts[1]);
  assert.deepEqual([...committed.values()].map(([,slot])=>slot),['return-201-1','return-201-2','return-201-3','return-201-video-1']);
  assert(!first.pending && !first.busy);
  assert(first.invalidated.includes('contract-photos-tab') && first.invalidated.includes('telegram'));
  queue.unmount();

  const abandoned = renderInlineReturnMedia(createFixture(202));
  await abandoned.press('Chụp ảnh');
  abandoned.unmount();
  const next = renderInlineReturnMedia(createFixture(203));
  await next.press('Chụp ảnh');
  await next.press('Bỏ các tệp đang chờ');
  await next.press('Chọn video');
  await next.press('Lưu ảnh / video');
  assert.equal(committed.size,5);
  assert.deepEqual([...committed.values()].at(-1),[203,'return-203-video-1']);
  assert.equal(discarded.filter(name=>name==='camera').length,3);
  next.unmount();

  const {defaultCashbookPaymentPurpose} = shared('mobile-finance');
  assert.equal(defaultCashbookPaymentPurpose(250000,500000),'debt');
  assert.equal(defaultCashbookPaymentPurpose(0,500000),'deposit_refund');
  assert.equal(defaultCashbookPaymentPurpose(0,0),'extra');
  assert.equal(defaultCashbookPaymentPurpose(null,null),'extra');
  const {contractIssuedEditBlockReason} = shared('access-permissions');
  assert(contractIssuedEditBlockReason({role:'branch_staff',permissions:['contracts.read']}));
  assert.equal(contractIssuedEditBlockReason({role:'branch_staff',permissions:['contracts.draft']}),null);
  assert.equal(contractIssuedEditBlockReason({role:'branch_manager',permissions:['contracts.draft']}),null);

  const {contractRentalPeriods,CONTRACT_RENTAL_PERIOD_HEADERS} = shared('contract-rental-periods');
  const start='2026-12-01T09:00', due='2026-12-06T09:00', returned='2026-12-03T11:00';
  const vehicles_json=JSON.stringify([
    {license:'QA-CURRENT',rent_at:start,return_at:due},
    {license:'QA-RETURNED',rent_at:start,return_at:due,completed_at:returned},
    {name:'QA legacy line'},
  ]);
  assert.deepEqual(CONTRACT_RENTAL_PERIOD_HEADERS,['Xe','Thuê lúc','Hẹn trả / Đã trả','Số ngày thuê','Trạng thái']);
  assert.deepEqual(contractRentalPeriods({status:'renting',vehicles_json}),[
    ['QA-CURRENT','01/12/2026 09:00','06/12/2026 09:00','5 ngày','Đang thuê'],
    ['QA-RETURNED','01/12/2026 09:00','03/12/2026 11:00','2 ngày 2 giờ','Đã trả'],
    ['QA legacy line','—','—','—','Đang thuê'],
  ]);
  assert.deepEqual(contractRentalPeriods({status:'draft',vehicles_json,legacy_items_json:'[{"name":"No per-vehicle start"}]'}),[]);
  console.log('PASS return media staging, camera and video selection, explicit save, lost-response retry, abandon/switch/discard, cashbook defaults, role labels and multi-vehicle Excel.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
