// Render production TSX with synthetic hooks; no device state, backend writes or network.
require('./lib/offline-tests.cjs');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), ts = require('typescript');
const { load: loadDomain } = require('./lib/load-typescript.cjs');
const root = path.resolve(__dirname, '..');
const React = require('../mobile/node_modules/react'), jsx = require('../mobile/node_modules/react/jsx-runtime');
const config = loadDomain(path.join(root, 'mobile/src/lib/catalogue-config'));
const workspaces = loadDomain(path.join(root, 'shared/mobile-contract-workspaces'));
const checks = [], pushed = [], requests = [];
let user, pathname, params, hookIndex, hookValues, infiniteOptions, statisticsOptions, listPage, statisticsPage, infiniteState, nextCalls;
const theme = new Proxy({}, { get: (_o, key) => key });
const components = Object.fromEntries(['Button','Card','Chip','InlineError','KeyValueRow','ListActionRow','PaginationBar','SegmentedBar','SkeletonCard','SkeletonList','StateView','StatusBadge','Brand'].map(name => [name, name]));
const native = Object.fromEntries(['Modal','Pressable','ScrollView','Text','View','FlatList','ActivityIndicator','RefreshControl','TextInput'].map(name => [name, name]));
let dimensions = { width: 375, height: 812, fontScale: 1 };
class AnimatedValue { constructor(v) { this.v = v; } setValue(v) { this.v = v; } stopAnimation() {} interpolate() { return this.v; } }
const animOp = () => ({ start(cb) { if (cb) cb({ finished: true }); } });
Object.assign(native, {
  StyleSheet: { create: value => value, absoluteFill: {} },
  Platform: { OS: 'android' },
  Keyboard: { dismiss() {} },
  useWindowDimensions: () => dimensions,
  Animated: { Value: AnimatedValue, View: 'AnimatedView', timing: animOp, spring: animOp, parallel: animOp },
  Easing: { out: fn => fn, in: fn => fn, cubic: x => x, quad: x => x },
  PanResponder: { create: () => ({ panHandlers: {} }) },
});
const hooks = { ...React, useMemo: fn => fn(), useCallback: fn => fn, useEffect() {}, useRef: value => ({ current: value }),
  useState(value) { const position = hookIndex++, current = Object.hasOwn(hookValues, position) ? hookValues[position] : typeof value === 'function' ? value() : value; return [current, next => { hookValues[position] = typeof next === 'function' ? next(Object.hasOwn(hookValues, position) ? hookValues[position] : current) : next; }]; } };
const queryClient = { invalidateQueries: async () => {}, prefetchQuery: async () => {} };
const api = { origin: 'https://fixture.invalid', catalogue: async (kind, query) => { requests.push({ kind, query: new URLSearchParams(query) }); return listPage; } };
const base = { react: hooks, 'react/jsx-runtime': jsx, 'react-native': native, 'lucide-react-native': new Proxy({}, { get: () => () => null }),
  'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ left: 0, right: 0, bottom: 34, top: 0 }) },
  'expo-router': { Stack: { Screen: 'StackScreen' }, router: { push: value => pushed.push(value) }, useRouter: () => ({ push: value => pushed.push(value) }), usePathname: () => pathname, useLocalSearchParams: () => params },
  '@/theme': { useTheme: () => theme, cardShadow: {}, statuses: { renting: 'Đang thuê', draft: 'Nháp' }, roles: {}, money: String, dateTime: String },
  '@/components/ui': components, './ui': components,
  '@/providers/branch': { useGlobalBranch: (fallback = 'all') => { const [selectedStore, selectStore] = hooks.useState(fallback); return { selectedStore, selectStore }; } },
  '@/lib/catalogue-config': config, '../../../shared/mobile-contract-workspaces': workspaces,
  '@/lib/contract-payment-entry': loadDomain(path.join(root,'mobile/src/lib/contract-payment-entry')),
  '@/lib/catalogue-pages': loadDomain(path.join(root,'mobile/src/lib/catalogue-pages')),
  '../../../shared/mobile-backfill': loadDomain(path.join(root, 'shared/mobile-backfill')),
  '../../../../shared/mobile-backfill': loadDomain(path.join(root, 'shared/mobile-backfill')),
  '../../../../shared/vietnam-date': loadDomain(path.join(root, 'shared/vietnam-date')),
  '../../../shared/mobile-managed-accounts': loadDomain(path.join(root, 'shared/mobile-managed-accounts')),
  '../../../shared/contract-approval': loadDomain(path.join(root, 'shared/contract-approval')),
  '../../../../shared/access-permissions': loadDomain(path.join(root, 'shared/access-permissions')),
  '../../../shared/access-permissions': loadDomain(path.join(root, 'shared/access-permissions')),
  '../../../../shared/mobile-contract-workspaces': workspaces,
  '../../../../shared/mobile-contract-lifecycle': loadDomain(path.join(root, 'shared/mobile-contract-lifecycle')),
  '@/providers/session': { useSession: () => ({ session: { user }, api, logout: async () => {}, restore: async () => {} }) },
  '@/hooks/use-reduced-motion': { useReducedMotion: () => true },
  '@/hooks/use-pull-to-refresh': { usePullToRefresh: (onRefresh) => ({ refreshing: false, onRefresh }) },
  '@/lib/haptics': { haptics: { selection() {}, light() {}, medium() {}, success() {}, warning() {}, error() {} } },
  '@/hooks/use-workspace': { useWorkspace: () => ({ data: { stores: [{ id: 23, name: 'Branch A' }, { id: 24, name: 'Branch B' }] } }) },
  '@tanstack/react-query': { useQueryClient: () => queryClient,
    useInfiniteQuery: options => { infiniteOptions = options; return { data: { pages: [listPage] }, isSuccess: true, fetchNextPage: async () => { nextCalls++; }, ...infiniteState }; },
    useQuery: options => { statisticsOptions = options; return { data: statisticsPage, isSuccess: !!statisticsPage }; },
    useQueries: options => options.queries.map(() => ({ data: listPage, isPending: false })), },
};
function load(file, extra = {}) {
  const module = { exports: {} }, dependencies = { ...base, ...extra };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  new Function('require', 'module', 'exports', 'setTimeout', code)(name => {
    assert(Object.hasOwn(dependencies, name), 'Unexpected dependency: ' + name); return dependencies[name];
  }, module, module.exports, fn => fn());
  return module.exports;
}
function nodes(tree) { return !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)]; }
function text(tree) { return tree == null || typeof tree === 'boolean' ? '' : typeof tree !== 'object' ? String(tree) : Array.isArray(tree) ? tree.map(text).join('') : text(tree.props?.children) + text(tree.props?.ListHeaderComponent); }
function reset() {
  user = { id: 7, role: 'staff', storeId: 23, allStores: false, permissions: ['contracts.read','customers.read','vehicles.read'] };
  pathname = '/contracts'; params = {}; hookIndex = 0; hookValues = {}; pushed.length = requests.length = 0;
  listPage = { rows: [], total: 0, page: 1, pages: 1, statusCounts: [] };
  infiniteState = {}; nextCalls = 0;
  statisticsPage = { ...listPage, active: 0, overdue: 0, tabCount: 10, statusCounts: [['renting', 4], ['overdue', 2], ['bad_debt', 1], ['completed', 3]] };
}
base['@/hooks/use-text-layout'] = load('mobile/src/hooks/use-text-layout.ts');
const { RecordActionsModal } = load('mobile/src/components/record-actions-modal.tsx');
const { mobileRecord } = loadDomain(path.join(root,'src/lib/server/mobile-catalogue'));
const record = { id: 101, code: 'QA-101', name: 'Same Name', status: 'renting', license: 'QA-TEST', reminderEligible: true };
function actionMenu(kind, row, permissions) {
  const previous=user;
  user={...user,permissions};
  try {
    const account = { id: user.id, role: user.role, access_role: user.role, store_id: user.storeId, scope_all: user.allStores, permissions };
    const raw = { ...row, total_amount: 200000, paid_amount: row.reminderEligible ? 0 : 200000, rental_type: row.monitoring?.rentalType,
      store_kind: row.storeKind, approval_at: row.approvedAt, billing_plan_json: row.billingPlan, collection_overdue: row.collectionOverdue };
    const projected = kind === 'contracts' ? { ...row, contractMenu: mobileRecord(kind, raw, account).contractMenu } : row;
    return RecordActionsModal({ visible: true, onClose() {}, kind, record: projected, permissions });
  } finally { user=previous; }
}
function actions(kind, row = record, permissions = user.permissions) {
  return nodes(actionMenu(kind,row,permissions)).filter(n => n.key && (n.type === 'Pressable' || n.type === 'View' && n.props.accessible));
}
function actionKeys(kind, row, permissions) { return actions(kind, row, permissions).map(n => n.key); }
async function main() {
  reset();
  assert.deepEqual(actionKeys('contracts'), ['view','telegram','print','qr']);
  assert(text(actionMenu('contracts',record,user.permissions)).includes('Sửa hợp đồng') === false);
  for (const [permission, enabled] of [['contracts.return',['return','vehicle']], ['contracts.renew',['renew']], ['finance.write',['payment','reminder']], ['contracts.draft',['reminder','battery','edit']]]) {
    const keys = actionKeys('contracts', record, ['contracts.read',permission]);
    for (const key of ['return','vehicle','renew','payment','reminder','battery','edit']) assert.equal(keys.includes(key), enabled.includes(key), permission + ': ' + key);
    for (const extra of ['payment_settlement','battery_swap','bad_debt_recovery','collection_followup']) assert(!keys.includes(extra), 'Extra non-web action must not appear in row menu: ' + extra);
  }
  assert(!actionKeys('contracts', { ...record, status: 'draft' }).includes('edit'));
  assert(actionKeys('contracts', { ...record, status: 'draft' }, ['contracts.read','contracts.draft']).includes('edit'));
  assert(!actionKeys('contracts', { ...record, status: 'draft' }, ['contracts.read']).includes('telegram'));
  const editPermissions = ['contracts.read','contracts.draft'];
  actions('contracts', record, editPermissions).find(n => n.key === 'battery').props.onPress();
  assert.deepEqual(pushed.pop(), { pathname: '/battery-editor/[id]', params: { id: 'new', source: '101' } });
  assert(!actionKeys('contracts', { ...record, status: 'draft' }, editPermissions).includes('battery'));
  assert(!actionKeys('contracts', { ...record, monitoring: { rentalType: 'daily', hasBillingPlan: true } }, editPermissions).includes('rental_terms'));
  assert(!actionKeys('contracts', { ...record, reminderEligible: false }, ['contracts.read','finance.write']).includes('reminder'));
  const overdueRow = { ...record, status: 'overdue' };
  const markBadDebt = actions('contracts', overdueRow, ['contracts.read','contracts.return']).find(n => n.key === 'mark-bad-debt');
  assert(markBadDebt, 'Overdue contract must expose Chuyển sang Nợ xấu in row menu');
  markBadDebt.props.onPress(); assert.deepEqual(pushed.pop(), { pathname: '/contract-lifecycle/[id]', params: { id: '101', action: 'mark_bad_debt' } });
  const ownershipRow = { ...record, monitoring: { rentalType: 'ownership' } };
  assert(!actionKeys('contracts', ownershipRow, ['contracts.read','contracts.draft']).includes('ownership-terms'));
  user.role = 'ownership_staff';
  assert(actionKeys('contracts', ownershipRow, ['contracts.read','contracts.draft']).includes('ownership-terms'));
  user.role = 'staff';
  assert(!actionKeys('contracts', ownershipRow, ['contracts.read','contracts.finalize']).includes('approve'));
  user.role = 'branch_manager';
  assert(actionKeys('contracts', ownershipRow, ['contracts.read','contracts.finalize']).includes('approve'));
  assert(!actionKeys('contracts', { ...ownershipRow, approvedAt: '2026-11-20T00:00:00Z' }, ['contracts.read','contracts.finalize']).includes('approve'));
  user.role = 'staff';
  assert.deepEqual(actionKeys('vehicles'), ['view','history']);
  assert(actionKeys('vehicles', record, ['vehicles.read','vehicles.transfer']).includes('transfer'));
  assert(actionKeys('vehicles', record, ['vehicles.read','vehicles.write']).includes('status'));
  actions('vehicles', record, ['vehicles.read','vehicles.write']).find(n => n.key === 'media').props.onPress();
  assert.deepEqual(pushed.pop(), { pathname: '/record-media/[entity]/[id]', params: { entity: 'vehicles', id: '101' } });
  user.role = 'admin';
  actions('vehicles', record, ['vehicles.read','vehicles.write']).find(n => n.key === 'media').props.onPress();
  assert.deepEqual(pushed.pop(), { pathname: '/record-media/[entity]/[id]', params: { entity: 'vehicles', id: '101', kind: 'vehicle', referenceId: '101' } });
  user.role = 'staff';
  assert.deepEqual(actionKeys('customers', record, ['customers.read']), ['view']);
  checks.push('Row menus match web DataTable actions and require each projected write grant; read-only accounts keep only readable actions, draft/reminder/bad-debt/ownership eligibility is preserved');

  const menuAdmin = { ...record, reminderEligible: false };
  user = { ...user, id:202, role:'admin', allStores:true };
  const adminGrants = ['contracts.read','contracts.finalize','contracts.return','contracts.draft','finance.write','contracts.settle'];
  assert.deepEqual(actionKeys('contracts', menuAdmin, adminGrants), [
    'view','telegram','print','qr','payment','handover','return','renew','vehicle','battery','edit','rental-terms',
  ]);
  const items = actions('contracts', menuAdmin, adminGrants);
  assert.match(items.find(item=>item.key==='handover').props.accessibilityLabel,/Xe đã giao/);
  items.find(item=>item.key==='payment').props.onPress();
  assert.deepEqual(pushed.pop(), { pathname:'/contract-operation/[action]/[id]', params:{ action:'payment_settlement',id:'101' } });
  user.allStoreOperations = true;
  actions('contracts',menuAdmin,adminGrants).find(item=>item.key==='payment').props.onPress();
  assert.deepEqual(pushed.pop(), { pathname:'/payment/[id]', params:{ id:'101',purpose:'debt',fromMenu:'1' } });
  reset();
  actions('contracts',record,['contracts.read','finance.write']).find(item=>item.key==='payment').props.onPress();
  assert.deepEqual(pushed.pop(), { pathname:'/payment/[id]', params:{ id:'101',purpose:'debt',fromMenu:'1' } });
  const bad = { ...record, status: 'bad_debt' };
  assert(!actionKeys('contracts', bad, ['contracts.read']).includes('close-bad-debt'));
  user = { ...user, id:202, role:'admin', allStores:true };
  const close = actions('contracts', bad, ['contracts.read','contracts.settle']).find(n => n.key === 'close-bad-debt');
  reset();
  close.props.onPress(); assert.deepEqual(pushed.pop(), { pathname: '/contract-lifecycle/[id]', params: { id: '101', action: 'close_bad_debt' } });
  const { default: Lifecycle } = load('mobile/src/app/contract-lifecycle/[id].tsx', { '@/components/contract-lifecycle-editor': { ContractLifecycleEditor: 'Lifecycle' } });
  params = { id: '101', action: 'close_bad_debt' }; assert.equal(Lifecycle().props.initialAction, 'close_bad_debt');
  params = { id: '101', action: 'mark_bad_debt' }; assert.equal(Lifecycle().props.initialAction, 'mark_bad_debt');
  for (const action of ['settle', 'hold', 'update_hold', 'resume', 'complete_hold']) {
    params = { id: '101', action };
    assert.equal(Lifecycle().props.initialAction, action);
  }
  params = { id: '101', action: 'arbitrary' }; assert.equal(Lifecycle().props.initialAction, undefined);
  checks.push('Lifecycle presets accept the seven approved actions from contract detail and ignore arbitrary action names');

  actions('customers').find(n => n.key === 'history').props.onPress();
  const history = pushed.pop(); assert.equal(history.params.customer_id, '101'); assert.equal(history.params.status, 'all'); assert(!Object.hasOwn(history.params, 'search'));
  const { default: Contracts } = load('mobile/src/app/(tabs)/contracts.tsx', { '@/components/catalogue-screen': { CatalogueScreen: 'Catalogue' } });
  params = history.params; const screen = Contracts(); assert.equal(screen.props.initialCustomerId, '101'); assert.equal(screen.props.initialStatus, '');
  params = { search: 'Same Name' }; assert.equal(Contracts().props.initialSearch, 'Same Name'); assert.equal(Contracts().props.initialStatus, '');
  params = {}; assert.equal(Contracts().props.initialStatus, 'draft');
  params = { scope: 'overdue' }; assert.equal(Contracts().props.initialStatus, '');
  for (const customer_id of ['0','01','101 OR 1=1','', ['101']]) { params = { customer_id }; assert.equal(Contracts().type, 'StateView'); }
  checks.push('Customer history binds an exact ID and all statuses; general search is consumed, normal opening still defaults to drafts and malformed IDs fail closed');

  const { ManagementDrawer } = load('mobile/src/components/management-drawer.tsx', { '../../../shared/mobile-managed-accounts': { canManageAccounts: () => false } });
  user.permissions.push('hr.read','settings.write');
  user.has_hr_position = true;
  hookValues = {};
  const renderDrawer = () => { hookIndex = 0; return nodes(ManagementDrawer({ visible: true, onClose() {} })); };
  const sectionButtons = tree => tree.filter(n => n.type === 'Pressable' && typeof n.props.accessibilityState?.expanded === 'boolean');
  const openSection = title => {
    let tree = renderDrawer(); const button = sectionButtons(tree).find(n => n.props.accessibilityLabel === title); assert(button, title);
    if (!button.props.accessibilityState.expanded) { button.props.onPress(); tree = renderDrawer(); }
    return tree;
  };
  let drawer = renderDrawer();
  assert.equal(sectionButtons(drawer).length, 7);
  assert.equal(sectionButtons(drawer).filter(n => n.props.accessibilityState.expanded).length, 1);
  assert.equal(drawer.find(n => n.key === 'contracts').props.accessibilityState.selected, true);
  assert(!drawer.some(n => n.key === 'staff'));
  drawer = openSection('TỔNG QUAN & CHẤM CÔNG');
  assert(drawer.some(n => n.key === 'attendance')); assert(!drawer.some(n => n.key === 'contracts'));
  sectionButtons(drawer).find(n => n.props.accessibilityState.expanded).props.onPress(); drawer = renderDrawer();
  assert.equal(sectionButtons(drawer).filter(n => n.props.accessibilityState.expanded).length, 0);
  assert(!drawer.some(n => n.key === 'attendance'));
  pathname = '/gps'; drawer = renderDrawer();
  assert.equal(drawer.find(n => n.key === 'gps').props.accessibilityState.selected, true);
  assert.equal(sectionButtons(drawer).find(n => n.props.accessibilityState.expanded).props.accessibilityLabel, 'VẬN HÀNH');
  pathname = '/contracts';
  drawer = openSection('HCNS'); drawer.find(n => n.key === 'staff').props.onPress(); assert.equal(pushed.pop(), '/directory/staff');
  drawer = openSection('VẬN HÀNH'); drawer.find(n => n.key === 'stores').props.onPress(); assert.equal(pushed.pop(), '/directory/stores');
  assert(!drawer.some(n => n.key === 'fleet-inventory'));
  drawer.find(n => n.key === 'vehicles').props.onPress();
  assert.equal(pushed.pop(), '/(tabs)/vehicles');
  const files = fs.readdirSync(path.join(root,'mobile/src/app'), { recursive: true }).filter(file => /\.tsx$/.test(file));
  const routes = files.map(file => file.replaceAll('\\','/').replace(/\.tsx$/,'').replace(/(^|\/)index$/,'').replace(/(^|\/)\([^/]+\)(?=\/|$)/g,'').replace(/^\//,''));
  function exists(route) { const clean = typeof route === 'string' ? route : route.pathname; return routes.some(pattern => new RegExp('^/' + pattern.replace(/\[[^\]]+\]/g,'[^/]+') + '/?$').test(clean.replace(/\/\([^/]+\)/g,'') || '/')); }
  for (const title of sectionButtons(drawer).map(n => n.props.accessibilityLabel)) {
    for (const item of openSection(title).filter(n => n.type === 'Pressable' && n.key)) { item.props.onPress(); assert(exists(pushed.pop()), 'Missing route for ' + item.key); }
  }
  user.has_hr_position = false;
  assert(!sectionButtons(renderDrawer()).some(n => n.props.accessibilityLabel === 'HCNS'));
  user.has_hr_position = true;
  user.role='ownership_manager';
  assert(!openSection('HỆ THỐNG').some(n=>n.key==='integrations'));
  user.role='admin';
  assert(openSection('HỆ THỐNG').some(n=>n.key==='integrations'));
  user.role='telesale_queue';
  const callOnlySections = sectionButtons(renderDrawer()).map(n => n.props.accessibilityLabel);
  assert.deepEqual(callOnlySections, ['TỔNG QUAN & CHẤM CÔNG', 'HỆ THỐNG']);
  assert(openSection('TỔNG QUAN & CHẤM CÔNG').some(n => n.key === 'call-queue'));
  assert(!openSection('TỔNG QUAN & CHẤM CÔNG').some(n => n.key === 'operations'));
  user.role='staff';user.permissions=user.permissions.filter(p=>p!=='contracts.read');
  assert(!sectionButtons(renderDrawer()).some(n=>n.props.accessibilityLabel==='BÁO CÁO'));
  assert(openSection('TỔNG QUAN & CHẤM CÔNG').some(n=>n.key==='attendance'));
  checks.push('Integration menu follows the admin-only API even with settings.write; end-of-shift reporting requires contracts.read while personal attendance remains available');
  user.permissions = ['contracts.read']; const limitedDrawer = openSection('VẬN HÀNH');
  assert(!sectionButtons(limitedDrawer).some(n => n.props.accessibilityLabel === 'HCNS'));
  assert(limitedDrawer.some(n => n.key === 'stores'));
  assert(!limitedDrawer.some(n => n.key === 'vehicles'));
  checks.push('Drawer groups expand one at a time, toggle closed and open the active route by default; every permitted destination exists and denied sections remain hidden');

  reset(); const { default: Overview } = load('mobile/src/app/(tabs)/index.tsx', { '@/components/workspace-links': { WorkspaceLinks: 'WorkspaceLinks' }, '@/components/management-drawer': { ManagementDrawer: 'Drawer' } });
  for (const allStores of [true, false]) {
    hookIndex = 0; hookValues = { 3: '24' }; user.allStores = allStores; user.permissions.push('contracts.draft');
    nodes(Overview()).find(n => n.props?.accessibilityLabel === 'Làm hợp đồng mới').props.onPress();
    assert.deepEqual(pushed.pop(), { pathname: '/draft/new', params: { store_id: allStores ? '24' : '23' } });
  }
  checks.push('New contract inherits the selected branch for managers while branch staff cannot replace their assigned store through local selection');

  const { VehicleProfileCard } = load('mobile/src/components/vehicle-profile-card.tsx', {
    '../../../shared/mobile-gps': loadDomain(path.join(root, 'shared/mobile-gps')),
  });
  const { default: TabLayout } = load('mobile/src/app/(tabs)/_layout.tsx', {
    'expo-router': { Tabs: Object.assign(() => null, { Screen: 'Tabs.Screen' }) },
    'expo-updates': { useUpdates: () => ({ isUpdatePending: false }) },
    '@/lib/query-persistence': {},
  });
  const profile = { values: { license: '29AN-040.07', status: 'ready', name: 'VISION', odometer: null, cost_price: 33000000 } };
  const normal = dimensions;
  for (const [width, fontScale, singleColumn] of [[320,1,true],[375,1,false],[393,1.15,true],[428,1,false],[428,2,true],[375,3.1,true],[844,1.5,false],[1024,2,false]]) {
    dimensions = { ...normal, width, fontScale };
    reset();
    user.permissions.push('revenue.read');
    user.name = 'Quản lý vận hành';
    statisticsPage = { ...statisticsPage, total: { revenue: 377372618, contracts: 292 }, unreadCount: 6 };
    const home = nodes(Overview());
    const action = home.find(n => n.props?.accessibilityLabel === 'Chấm công vào ra ca');
    assert.equal(action.props.style({pressed: false}).some(style => style?.width === '100%'), singleColumn);
    const metrics = home.find(n => n.type === 'View' && n.props.children?.[0]?.key === 'Doanh thu tháng này');
    assert.equal(metrics.props.style.flexDirection, Math.min(width,760) / fontScale < 400 ? 'column' : 'row');
    const amount = home.find(n => n.type === 'Text' && text(n) === '377372618');
    assert(amount.props.adjustsFontSizeToFit && amount.props.numberOfLines === 1);
    const plate = nodes(VehicleProfileCard({ profile })).find(n => n.type === 'Text' && text(n) === profile.values.license);
    assert(plate.props.adjustsFontSizeToFit && plate.props.numberOfLines === 1);
    const options = TabLayout().props.screenOptions;
    const label = options.tabBarLabel({ children: 'Danh sách xe' });
    assert.equal(text(label).replace(/\s+/g,' '), 'Danh sách xe');
    assert(text(label).split('\n').length <= label.props.numberOfLines);
    assert(options.tabBarStyle.height >= 34 + 32 + label.props.numberOfLines * 11 * Math.min(fontScale, label.props.maxFontSizeMultiplier));
  }
  dimensions = normal;
  checks.push('Home actions and metrics reflow with system text size, tab labels retain all words and vehicle plates and amounts fit on one line across eight layouts');

  reset(); const { CatalogueScreen } = load('mobile/src/components/catalogue-screen.tsx', {
    './vehicle-thumbnail': { VehicleThumbnail: 'Thumbnail' }, '@/lib/record-preview': { rememberRecordPreview() {} },
    '@/components/catalogue-filters': { CatalogueFilters: 'Filters' }, '@/components/management-drawer': { ManagementDrawer: 'Drawer' },
    '@/components/overdue-rate-reviews': { OverdueRateReviews: 'OverdueRateReviews' },
    '@/components/record-actions-modal': { RecordActionsModal: 'Actions' },
  });
  for (const [role, initialScope, expected] of [['staff','',false],['admin','',true],['admin','overdue',false]]) {
    reset(); user.role = role;
    const list = nodes(CatalogueScreen({ kind: 'contracts', initialScope })).find(n => n.type === 'FlatList');
    assert.equal(nodes(list.props.ListHeaderComponent).some(n => n.type === 'OverdueRateReviews'),expected);
  }
  reset();
  let tree = CatalogueScreen({ kind: 'contracts', initialStatus: 'draft', initialCustomerId: '101', customerName: 'Same Name', initialStore: 'all' });
  assert(text(tree).includes('Tất cả (10)')); assert(text(tree).includes('Đang thuê (7)'));
  assert(!text(tree).includes('Tổng HĐ:'), 'Contracts catalogue must match web and omit top total contract summary banner');
  assert(text(tree).includes('Hợp đồng của khách: Same Name'));
  assert(statisticsOptions.enabled); const countKey = statisticsOptions.queryKey;
  await infiniteOptions.queryFn({ pageParam: 1, signal: new AbortController().signal });
  await statisticsOptions.queryFn({ signal: new AbortController().signal });
  assert.equal(requests[0].query.get('customer_id'), '101'); assert.equal(requests[0].query.get('status'), 'draft');
  assert.equal(requests[0].query.get('store'), '23'); assert.equal(requests[1].query.get('statistics'), '1');
  assert(!requests[1].query.has('status')); assert.equal(requests[1].query.get('customer_id'), '101');
  hookIndex = 0; hookValues = {}; tree = CatalogueScreen({ kind: 'contracts', initialStatus: 'completed', initialCustomerId: '101' });
  assert.deepEqual(statisticsOptions.queryKey, countKey); assert(text(tree).includes('Tất cả (10)'));
  statisticsPage = undefined; hookIndex = 0; hookValues = {}; tree = CatalogueScreen({ kind: 'contracts', initialStatus: 'draft' });
  assert(!text(tree).includes('Tất cả (0)'), 'Unavailable statistics must not be replaced with a filtered zero');
  hookIndex = 0; hookValues = {}; CatalogueScreen({ kind: 'contracts', operationsCatalogue: true }); assert(statisticsOptions.enabled);
  checks.push('Independent counters keep All=10 and active=7 even on an empty draft tab; customer/store filters bind both reads, status switches reuse counts and unavailable counts never show a false zero');
  reset(); hookIndex = 0;
  tree = CatalogueScreen({ kind: 'contracts', initialStatus: '' });
  assert(text(tree).includes('Quá hạn (3)'));
  for (const scope of ['overdue','drafts','vat','due','ownership']) {
    reset(); tree = CatalogueScreen({ kind: 'contracts', initialScope: scope });
    const label = config.catalogueAllLabel('contracts', scope);
    assert(text(tree).includes(label + ' (10)'), scope);
    assert(!text(tree).includes('Tất cả (10)'), scope);
    await infiniteOptions.queryFn({ pageParam: 1, signal: new AbortController().signal });
    assert.equal(requests[0].query.get('scope'), scope);
    assert.equal(requests[0].query.get('status'), '');
    if (scope === 'overdue') assert(!text(tree).includes('Đang thuê'), 'Overdue workspace must not advertise a second active-rental scope');
    if (scope === 'drafts' || scope === 'due') assert.deepEqual(config.catalogueStatuses('contracts',scope), ['']);
  }
  reset(); statisticsPage = { ...statisticsPage, tabCount: 8, statusCounts: [['renting',4],['overdue',3],['bad_debt',1],['completed',2]] };
  tree = CatalogueScreen({ kind: 'contracts', initialScope: 'ownership' });
  assert(text(tree).includes('Đang thuê (6)'), 'Installment overdue badges must not count the same rental twice');
  checks.push('Scoped lists avoid duplicate rental tabs, operation links load independent counters, and installment overdue badges cannot inflate active-rental totals');
  checks.push('Overdue tab counts bad debt; five drawer workspaces select their own group with an unfiltered status instead of misleading All');
  reset(); statisticsPage = { ...statisticsPage, tabCount: 0, statusCounts: [] };
  tree = CatalogueScreen({ kind: 'contracts', initialStatus: '' });
  assert(text(tree).includes('Quá hạn (0)'));
  reset(); listPage = { ...listPage, total: 2, statusCounts: [['bad_debt',2]] };
  tree = CatalogueScreen({ kind: 'customers' });
  assert(text(tree).includes('Blacklist (khách nợ xấu) (2)'));
  checks.push('Customer blacklist tab counts the web bad_debt status instead of showing a false zero for its filter alias');
  reset();
  const vehicleHeader = () => {
    hookIndex = 0;
    const list = nodes(CatalogueScreen({ kind: 'vehicles' })).find(n => n.type === 'FlatList');
    return nodes(list.props.ListHeaderComponent);
  };
  vehicleHeader().find(n => n.props.label === 'Tác vụ').props.onPress();
  vehicleHeader().find(n => n.props.label === 'Kho xe toàn hệ thống').props.onPress();
  assert.equal(pushed.pop(), '/fleet-inventory');
  checks.push('Fleet inventory is absent from the drawer and remains accessible through vehicle list actions');
  reset(); listPage = { ...listPage, rows: [record], total: 418, pages: 21 };
  infiniteState = { hasNextPage: true, isFetching: false, isFetchNextPageError: false };
  tree = CatalogueScreen({ kind: 'vehicles' });
  let list = nodes(tree).find(n => n.type === 'FlatList');
  const far = { nativeEvent: { contentOffset: { y: 0 }, contentSize: { height: 2000 }, layoutMeasurement: { height: 600 } } };
  const end = { nativeEvent: { contentOffset: { y: 1350 }, contentSize: { height: 2000 }, layoutMeasurement: { height: 600 } } };
  for (const callback of ['onScroll', 'onScrollEndDrag', 'onMomentumScrollEnd']) {
    list.props[callback](far); assert.equal(nextCalls, 0);
  }
  for (const callback of ['onScrollEndDrag', 'onMomentumScrollEnd']) list.props[callback](end);
  assert.equal(nextCalls, 1);
  list.props.onEndReached(); list.props.onScroll(end); assert.equal(nextCalls, 1, 'Native layout/edge events must not drain later pages without a new gesture');
  list.props.onScrollBeginDrag(); list.props.onMomentumScrollEnd(end); assert.equal(nextCalls, 2);
  const loadMore = nodes(list.props.ListFooterComponent).find(n => n.props?.label === 'Tải thêm kết quả');
  assert(loadMore && !loadMore.props.disabled); loadMore.props.onPress(); assert.equal(nextCalls, 3);
  for (const blocked of [{ isFetching: true }, { isFetchNextPageError: true }, { hasNextPage: false }]) {
    infiniteState = { hasNextPage: true, isFetching: false, isFetchNextPageError: false, ...blocked };
    hookIndex = 0; hookValues = {}; tree = CatalogueScreen({ kind: 'vehicles' });
    list = nodes(tree).find(n => n.type === 'FlatList'); list.props.onMomentumScrollEnd(end);
    assert.equal(nextCalls, 3);
  }
  checks.push('Native terminal events load once per drag and cannot drain later pages after window trimming; explicit load-more recovers missed edges, with fetching/error/end guards');
  console.log(JSON.stringify({ passed: checks.length, checks, operationalWrites: 0, nativeScreenReaderCertified: false }, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
