require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const { load: domain, root } = require('./lib/load-typescript.cjs');
const jsx = require('../mobile/node_modules/react/jsx-runtime');
const config = domain(path.resolve('mobile/src/lib/catalogue-config'));
const { printFailure } = domain(path.resolve('mobile/src/lib/print-feedback'));
const checks = [], pushed = [], states = [], printed = [];
let cursor = 0, tab = 'customer', printError = null, pdfCalls = 0;
let dimensions = { width: 428, height: 926, fontScale: 1 };
const document = { id: 17, code: 'QA-17', revision: '123', version: '', versionLabel: 'Hợp đồng hiện tại', html: '<!doctype html><html><body>QA contract</body></html>', portrait: false, preview: false, qrIncluded: false, notices: [], versions: [], generatedAt: '2026-11-17T00:00:00Z' };
const contractDetail = { id: 17, code: 'QA-17', status: 'renting', customer: { id: 21 }, vehicles: [], platePhotos: [{ vehicleId: '42', label: 'Biển số QA-42' }] };
const react = { useEffect() {}, useRef: value => ({ current: value }), useState(value) {
  const at = cursor++; return [at === 0 && tab ? tab : (states[at] ?? value), next => { states[at] = next; }];
} };
const primitive = new Proxy({}, { get: (_, key) => key });
const deps = {
  react, 'react/jsx-runtime': jsx, 'react-native': { ...primitive, Modal: 'Modal', Pressable: 'Pressable', View: 'View', Text: 'Text', ScrollView: 'ScrollView', StyleSheet: { create: v => v }, Platform: { OS: 'android' }, useWindowDimensions: () => dimensions },
  'expo-router': { router: { push: value => pushed.push(value) }, Stack: { Screen: 'Screen' }, usePreventRemove() {} },
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' }, 'lucide-react-native': primitive,
  '@/lib/catalogue-config': config, '@/lib/print-feedback': { printFailure }, '@/lib/haptics': { haptics: { selection() {}, light() {}, medium() {}, success() {}, warning() {}, error() {} } },
  '@/hooks/use-pull-to-refresh': { usePullToRefresh: (onRefresh) => ({ refreshing: false, onRefresh }) },
  '@/providers/session': { useSession: () => ({ api: {}, session: { user: { permissions: ['contracts.read'] } } }) },
  '@/theme': { useTheme: () => primitive, dateTime: String, money: String }, './ui': { Button: 'Button', Card: 'Card', InfoBanner: 'InfoBanner', InlineError: 'InlineError', KeyValueRow: 'KeyValueRow', StateView: 'StateView', StatusBadge: 'StatusBadge' },
  './editor-sheet': { ConfirmEdit: 'ConfirmEdit' }, './toast': { toast: { success() {}, info() {}, warning() {}, error() {}, show() {} } },
  './file-export-button': { FileExportButton: 'FileExportButton' },
  './inline-record-media': { InlineRecordMedia: 'InlineRecordMedia' },
  './contract-detail-panels': Object.fromEntries(['ContractCustomerPanel','ContractCostsPanel','ContractLifecyclePanel','ContractBatteryPanel'].map(name => [name, name])),
  './section-tabs': { SectionTabs: 'SectionTabs' }, './contract-approval-summary': { ContractApprovalSummary: 'Approval' }, './contract-photos-tab': { ContractPhotosTab: 'ContractPhotosTab' }, './collapsible-list': { CollapsibleList: 'CollapsibleList' }, './form-fields': { ChoiceField: 'ChoiceField' }, './print-paper': { PrintPaper: 'PrintPaper' },
  '@tanstack/react-query': { useQuery: ({ queryKey } = {}) => ({ data: queryKey?.[0] === 'contract-detail' ? contractDetail : document }), useQueryClient: () => ({ invalidateQueries: async () => {} }) },
  'expo-file-system': { File: class {}, Paths: { cache: { uri: 'file:///cache/' } } }, expo: { uuid: {} },
  'expo-print': { Orientation: { portrait: 'portrait', landscape: 'landscape' }, async printAsync(options) { printed.push(options); if (printError) throw printError; }, async printToFileAsync() { pdfCalls++; throw Error('Synthetic PDF failure'); } },
};
function load(file, overrides = {}) {
  const mod = { exports: {} }, code = ts.transpileModule(fs.readFileSync(file,'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  new Function('require','module','exports',code)(name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    if (name.startsWith('../../../shared/')) return domain(path.resolve('shared',name.slice('../../../shared/'.length)));
    assert(Object.hasOwn(deps,name),name); return deps[name];
  },mod,mod.exports);
  return mod.exports;
}
async function checkHapticFeedback() {
  for (const OS of ['ios', 'android', 'web']) {
    const pulses = [];
    let saved = null, rejectSave = false;
    const overrides = {
      'react-native': { Platform: { OS } },
      'expo-secure-store': {
        async getItemAsync() { return saved; },
        async setItemAsync(_, value) {
          if (rejectSave) throw new Error('Storage unavailable');
          saved = value;
        },
      },
      'expo-haptics': {
        ImpactFeedbackStyle: { Light: 'light' },
        NotificationFeedbackType: { Success: 'success', Error: 'error' },
        async impactAsync(kind) { pulses.push(kind); },
        async notificationAsync(kind) { pulses.push(kind); },
        async selectionAsync() { pulses.push('selection'); },
      },
    };
    const open = () => load('mobile/src/lib/haptics.ts', overrides);
    const device = open();
    assert.equal(await device.readHapticsEnabled(), OS !== 'web');
    device.haptics.light();
    device.haptics.light();
    device.haptics.success();
    device.haptics.success();
    device.haptics.error();
    assert.deepEqual(pulses, OS === 'web' ? [] : ['light', 'success', 'error']);
    await device.setHapticsEnabled(false);
    const next = open();
    assert.equal(await next.readHapticsEnabled(), false);
    pulses.length = 0;
    device.haptics.selection();
    next.haptics.success();
    next.haptics.error();
    assert.deepEqual(pulses, []);
    if (OS === 'web') continue;
    rejectSave = true;
    await assert.rejects(next.setHapticsEnabled(true), /Storage unavailable/);
    assert.equal(await next.readHapticsEnabled(), false);
    rejectSave = false;
    await next.setHapticsEnabled(true);
    assert.deepEqual(pulses, ['selection']);
    assert.equal(await open().readHapticsEnabled(), true);
  }
  checks.push('Haptic feedback deduplicates taps and success, honors device opt-out after restart and leaves failed preferences unchanged');
}
function nodes(value) { return !value || typeof value !== 'object' ? [] : Array.isArray(value) ? value.flatMap(nodes) : [value,...nodes(value.props?.children)]; }
async function main() {
  await checkHapticFeedback();
  const { ContractDetailView } = load('mobile/src/components/contract-detail-view.tsx');
  const detail = ContractDetailView({ record: { id: 17, code: 'QA-17', name: 'Synthetic QA', phone: '', status: 'renting' }, onRefresh() {} });
  const identity = nodes(detail).find(n => n.type === 'InlineRecordMedia' && n.props.title === 'Ảnh CCCD');
  assert.deepEqual(identity.props.target, { entity: 'customers', id: 21, kind: 'customer', referenceId: 21 });
  assert.deepEqual(identity.props.detailPhotoSlots.map(s => s.slot), ['id_front', 'id_back']);
  const plate = nodes(detail).find(n => n.type === 'InlineRecordMedia' && n.props.title === 'Ảnh biển số xe');
  assert.deepEqual(plate.props.target, { entity: 'contracts', id: 17, kind: 'plate', referenceId: 42 });
  assert(!nodes(detail).some(n => n.props?.label === 'Ảnh biển số xe' || n.props?.label === 'Giấy tờ và CCCD trong hợp đồng'));
  checks.push('Contract detail shows customer ID and plate photos inline, with distinct customer, vehicle and contract identities');
  const footer = () => {
    cursor = 0;
    const tree = ContractDetailView({ record: { id: 17, code: 'QA-17', status: 'renting' }, onRefresh() {} });
    return nodes(tree).find(node => node.props?.testID === 'contract-detail-actions');
  };
  const footerRows = () => nodes(footer()).filter(node => node.type === 'View' && node.props.style?.minHeight === 44)
    .map(row => nodes(row).filter(node => node.type === 'Button'));
  deps['@/providers/session'].useSession = () => ({ api: {}, session: { user: { role: 'branch_manager',
    permissions: ['contracts.read', 'contracts.draft', 'contracts.return', 'contracts.renew', 'finance.write'] } } });
  const expected = ['Đóng', 'Sửa hợp đồng', 'Gửi Telegram', 'Trả xe', 'Đổi xe', 'Gia hạn',
    'Trạng thái & xử lý', 'Thuê pin / sạc', 'Điền sổ quỹ', 'QR thu tiền', 'In hợp đồng'];
  for (const [width, fontScale, maxColumns] of [[428, 1, 3], [320, 1, 2], [390, 2, 1]]) {
    dimensions = { width, height: 844, fontScale };
    const quick = footerRows().flat();
    assert.equal(quick[0].props.label, 'Trả xe');
    assert(quick.length < expected.length && quick.every(button => button.props.equalWidth));
    quick.find(b => b.props.label === 'Thêm').props.onPress();
    const rows = footerRows();
    assert(rows.every(row => row.length <= maxColumns));
    assert.deepEqual(rows.flat().map(b => b.props.label).filter(x => x !== 'Thu gọn').sort(), [...expected].sort());
    rows.flat().find(b => b.props.label === 'Thu gọn').props.onPress();
    assert.equal(footerRows().flat().length, quick.length);
  }
  checks.push('Contract actions prioritize returns, preserve every permitted action behind More and adapt to larger type');
  assert(config.catalogueStatuses('customers','',true).includes('draft'));
  assert(!config.catalogueStatuses('contracts','overdue',true).includes('renting'));
  assert.equal(config.catalogueAllLabel('vehicles'),'Đang quản lý');
  checks.push('Full customer filters retain incomplete profiles while scoped overdue filters cannot introduce a second active-rental list');
  let inventoryRequest, availabilityRequests, inventoryPage, availabilityData;
  const vehicle = { vehicle: { id: '303', name: 'Xe QA', license: '50A-123.45' }, status: 'ready', storeId: 23, storeName: 'Kho QA', dailyPrice: 150000, monthlyPrice: null };
  const pickerApi = {
    draftInventory: async () => ({ page: 1, rows: [vehicle], hasMore: false }),
    draftAvailability: async () => { throw Error('Temporary availability failure'); },
  };
  deps['@/providers/session'].useSession = () => ({ api: pickerApi, session: { user: { id: 7 } } });
  deps['@tanstack/react-query'].useInfiniteQuery = options => {
    inventoryRequest = options;
    return inventoryPage ? { data: { pages: [inventoryPage] } } : { isPending: true };
  };
  deps['@tanstack/react-query'].useQueries = ({ queries }) => {
    availabilityRequests = queries;
    return queries.map(() => ({ data: availabilityData }));
  };
  deps['@/hooks/use-debounced-value'] = { useDebouncedValue: value => value };
  deps['@himoto/mobile-draft-validation'] = domain(path.resolve('shared/mobile-draft-validation'));
  Object.assign(deps['react-native'], { FlatList: 'FlatList' });
  const { DraftVehiclePicker } = load('mobile/src/components/draft-pickers.tsx');
  const picked = [];
  const picker = () => {
    cursor = 0;
    tab = '';
    return DraftVehiclePicker({ stores: [], initialStore: '23', selectedIds: [], rentalWindow: { startsAt: '2026-12-10T09:00', endsAt: '2026-12-11T09:00' }, onClose() {}, onPick: row => picked.push(row.id) });
  };
  const signal = new AbortController().signal;
  picker();
  inventoryPage = await inventoryRequest.queryFn({ pageParam: 1, signal });
  const row = () => nodes(picker()).find(n => n.type === 'FlatList').props.renderItem({ item: vehicle });
  assert.equal(row().props.disabled, false);
  await assert.rejects(() => availabilityRequests[0].queryFn({ signal }), /Temporary availability failure/);
  row().props.onPress();
  assert.deepEqual(picked, ['303']);
  availabilityData = { vehicles: [{ id: 303, hasHardBlocker: true }] };
  assert.equal(row().props.disabled, true);
  checks.push('Vehicle picker renders stock while availability is pending or fails, and applies confirmed conflicts when available');
  const { PrintEditor } = load('mobile/src/components/print-editor.tsx');
  for (const failure of [null, new Error("Call to function 'ExpoPrint.print' has been rejected. Caused by: native private path"), new Error('Printing cancelled')]) {
    cursor = 0; tab = ''; printError = failure; states.length = 0;
    const tree = PrintEditor({ kind: 'contracts', id: '17' });
    nodes(tree).find(n => n.props?.label === 'Mở hộp thoại in').props.onPress();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(printed.at(-1).html,document.html); assert.equal(printed.at(-1).uri,undefined); assert.equal(pdfCalls,0);
    if (failure && !/cancel/.test(failure.message)) { assert(states[3].includes('Chia sẻ / lưu PDF')); assert(!states[3].includes('ExpoPrint')); assert(!states[3].includes('private path')); }
    if (failure && /cancel/.test(failure.message)) { assert.equal(states[3],''); assert(states[4].includes('Đã đóng')); }
  }
  checks.push('Actual print button sends HTML/A4 landscape directly to the native dialog without PDF file printing; native failure is actionable and cancellation stays informational');
  for (const cause of [undefined, null, new Error('Unknown native failure')]) assert(printFailure(cause,'pdf').error.includes('PDF'));
  assert(printFailure(new Error('Missing printer'),'print').error.includes('ứng dụng đọc PDF'));
  console.log(JSON.stringify({ passed: checks.length, checks, externalRequests: 0, operationalWrites: 0 },null,2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
