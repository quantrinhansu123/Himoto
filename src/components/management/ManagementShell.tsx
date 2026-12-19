'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AlarmClock, ArrowLeft, BookOpen, BatteryCharging, Bike, Building2, CalendarDays, ChevronDown, ChevronRight, ContactRound, FilePenLine, Files, History, House, KeyRound, LayoutDashboard, LogOut, MapPin,Menu, MessageCircle, PanelLeftClose, PhoneCall, ReceiptText, RotateCcw,Settings, UsersRound, Wallet, X, type LucideIcon } from 'lucide-react';
import { ManagementProvider, useManagement } from './ManagementProvider';
import { ReloadButton, requestReload } from './ReloadButton';
import { lockBodyScroll, trapFocusWithin } from './Dialog';
import { canRecordContractPayment,canWorkCallQueue,hasPermission,hasWebRevenueAccess,isAdminAccount,isRestrictedCallRole,type AccessPermission } from '@/lib/management/permissions';
import { ContractTypesProvider } from '@/components/contracts/ContractTypesProvider';
import type { SessionUser } from '@/lib/server/management-session';
import { SePayNotifications } from './SePayNotifications';
import { GpsSyncPulse } from './GpsSyncPulse';
import { TableScrollDock } from './TableScrollDock';
import { ChangePasswordDialog } from './ChangePasswordDialog';

type NavLink = { href: string; label: string; kind: string; icon: LucideIcon };
type NavGroup = { id: string; label: string; icon: LucideIcon; links: NavLink[] };
const navigation: (NavLink | NavGroup)[] = [
  { href: '/operations', label: 'Thao tác nhanh', kind: 'operations', icon: House },
  { href: '/call-queue', label: 'Gọi khách hàng', kind: 'call-queue', icon: PhoneCall },
  { id: 'attendance', label: 'Chấm công', icon: AlarmClock, links: [
    { href: '/attendance', label: 'Chấm công', kind: 'attendance', icon: AlarmClock },
    { href: '/attendance/history', label: 'Lịch sử chấm công', kind: 'attendance', icon: History },
    { href: '/shift-registration', label: 'Đăng ký ca', kind: 'shift-registration', icon: CalendarDays },
    { href: '/duty-roster', label: 'Lịch trực cơ sở', kind: 'duty-roster', icon: CalendarDays },
  ] },
  { href: '/dashboard', label: 'Dashboard', kind: 'dashboard', icon: LayoutDashboard },
  { id: 'contracts', label: 'Hợp đồng', icon: Files, links: [
    { href: '/contracts', label: 'Danh sách hợp đồng', kind: 'contracts', icon: Files },
    { href: '/contracts/drafts', label: 'Hợp đồng nháp', kind: 'contracts', icon: FilePenLine },
    { href: '/contracts/vat', label: 'Hợp đồng VAT', kind: 'contracts', icon: ReceiptText },
    { href: '/contracts/overdue', label: 'Hợp đồng quá hạn', kind: 'contracts', icon: AlarmClock },
    { href: '/contracts/due', label: 'Đến hạn đóng tiền', kind: 'contracts', icon: CalendarDays },
    { href: '/contracts/ownership', label: 'Hợp đồng thuê sở hữu', kind: 'contracts', icon: KeyRound },
    { href: '/contracts/battery', label: 'Hợp đồng thuê pin / sạc', kind: 'battery-contracts', icon: BatteryCharging },
    { href: '/contracts/types', label: 'Loại hợp đồng', kind: 'contract-types', icon: Files },
  ] },
  { id: 'hr', label: 'HCNS', icon: UsersRound, links: [
    { href: '/staff', label: 'Nhân sự', kind: 'staff', icon: UsersRound },
  ] },
  { id: 'finance', label: 'Kế toán', icon: Wallet, links: [
    { href: '/cashbook', label: 'Sổ quỹ / Sổ két', kind: 'cashbook', icon: Wallet },
    { href: '/staff-sales', label: 'Báo cáo doanh thu', kind: 'staff-sales', icon: ReceiptText },
    { href: '/debt-reminders', label: 'Gửi nhắc nợ', kind: 'debt-reminders', icon: MessageCircle },
  ] },
  { id: 'reports', label: 'Báo cáo', icon: ReceiptText, links: [
    { href: '/shift-reports/mid-shift', label: 'Báo cáo giữa ca', kind: 'shift-reports', icon: ReceiptText },
    { href: '/shift-reports', label: 'Báo cáo Hết ca', kind: 'shift-reports', icon: ReceiptText },
  ] },
  { id: 'operations', label: 'Vận hành', icon: Building2, links: [
    { href: '/customers', label: 'Khách hàng', kind: 'customers', icon: ContactRound },
    { href: '/stores', label: 'Cơ sở', kind: 'stores', icon: Building2 },
    { href: '/vehicles', label: 'Danh sách xe', kind: 'vehicles', icon: Bike },
    { href: '/vehicles/transfers', label: 'Lịch sử luân chuyển', kind: 'vehicle-transfers', icon: History },
    { href: '/gps', label: 'Định vị GPS', kind: 'gps', icon: MapPin },
  ] },
  { id: 'system', label: 'Hệ thống', icon: Settings, links: [
    { href: '/integrations', label: 'Tích hợp GPS & Telegram', kind: 'integrations', icon: Settings },
    { href: '/accounts', label: 'Tài khoản & Phân quyền', kind: 'accounts', icon: UsersRound },
    { href: '/huong-dan', label: 'Hướng dẫn sử dụng', kind: 'help', icon: BookOpen },
  ] },
];
const navLinks = navigation.flatMap(item => 'links' in item ? item.links : [item]);
// Store reads follow contract access; store mutations still require settings.write.
const navigationPermission=(kind:string):AccessPermission|null=>(kind==='attendance'||kind==='shift-registration'||kind==='duty-roster'||kind==='help')?null:kind==='call-queue'?'calls.work':kind==='accounts'?'accounts.manage':kind==='staff'?'hr.read':kind==='cashbook'?'finance.read':kind==='dashboard'||kind==='staff-sales'?'revenue.read':kind==='customers'?'customers.read':kind==='contract-types'||kind==='integrations'?'settings.write':kind==='vehicles'||kind==='vehicle-transfers'||kind==='gps'?'vehicles.read':'contracts.read';

function Shell({ children, user }: { children: ReactNode; user: SessionUser | null }) {
  const { dataset, selectedStore, selectStore, source, canSaveContractDrafts, reload, refreshing,notify } = useManagement();
  const pathname = usePathname();
  const router = useRouter();
  const currentLink = navLinks.find(item => pathname === item.href);
  const active = currentLink ?? navLinks.find(item => item.kind === (isRestrictedCallRole(user) ? 'call-queue' : 'vehicles'))!;
  const allStoreRevenuePage=(active.kind==='dashboard'||active.kind==='staff-sales')&&user?.scope_all_revenue===true;
  const activeGroup = navigation.find((item): item is NavGroup =>
    'links' in item && item.links.includes(active));
  const canNavigate=(kind:string)=>{
    if(kind==='call-queue')return canWorkCallQueue(user);
    if(isRestrictedCallRole(user))return kind==='attendance'||kind==='shift-registration'||kind==='help';
    if(kind==='dashboard'||kind==='staff-sales')return hasWebRevenueAccess(user);
    return kind==='integrations'?isAdminAccount(user):navigationPermission(kind)===null||hasPermission(user,navigationPermission(kind)!);
  };
  const visibleNavigation = navLinks.filter(item => canNavigate(item.kind));
  const homeHref=isRestrictedCallRole(user)?'/call-queue':visibleNavigation.find(item=>item.href==='/operations')?.href||visibleNavigation[0]?.href||'/login';
  const pageAllowed=canNavigate(active.kind);
  const writableCustomers = source === 'api' && active.kind === 'customers';
  const writableStores = source === 'api' && active.kind === 'stores' && hasPermission(user,'settings.write');
  const writableDuties = source === 'api' && active.kind === 'duty-roster' && hasPermission(user, 'hr.write');
  const writableRegistrations = source === 'api' && active.kind === 'shift-registration' && hasPermission(user, 'hr.write');
  const writableBattery = source === 'api' && active.kind === 'battery-contracts';
  const writableVehicles = source === 'api' && active.kind === 'vehicles';
  const writableDrafts = source === 'api' && active.kind === 'contracts' && canSaveContractDrafts;
  const writableShifts = source === 'api' && active.kind === 'shift-reports' &&
    (hasPermission(user,'contracts.draft') || hasPermission(user,'finance.write') || hasPermission(user,'shift.review'));
  const callQueuePage = active.kind === 'call-queue';
  const gpsPage = active.kind === 'gps';
  const integrationPage = active.kind === 'integrations';
  const [switchingStore,setSwitchingStore]=useState(false);
  async function chooseStore(store:string) {
    if(allStoreRevenuePage||!user?.branch_scoped){selectStore(store);return;}
    if(switchingStore||store===String(user.store_id))return;
    setSwitchingStore(true);
    try{
      const response=await fetch('/api/session/branch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({store_id:Number(store)})});
      if(!response.ok)throw Error((await response.json()).message||'Không chuyển được cơ sở.');
      window.location.reload();
    }catch(error){notify(error instanceof Error?error.message:'Không chuyển được cơ sở.');setSwitchingStore(false);}
  }
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [groupExpansion, setGroupExpansion] = useState<{ pathname: string; groups: Record<string, boolean> }>();
  const mobileRef = useRef<HTMLDialogElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const [changingPassword,setChangingPassword]=useState(false);

  async function signOut() {
    setSigningOut(true); setSignOutError('');
    try {
      const response = await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.message || 'Không đăng xuất được. Vui lòng thử lại.');
      window.location.replace('/login');
    } catch (cause) { setSignOutError(cause instanceof Error ? cause.message : 'Không đăng xuất được.'); setSigningOut(false); }
  }

  // Refresh changed grants and scope as well as rejecting expired sessions.
  useEffect(() => {
    if (!user) return;
    let running = false, lastCheck = 0;
    let active: AbortController | undefined;
    const checkSession = async () => {
      if (document.visibilityState !== 'visible' || running || Date.now() - lastCheck < 15_000) return;
      running = true; lastCheck = Date.now();
      active = new AbortController();
      const timer = setTimeout(() => active?.abort(), 10_000);
      try {
        const response=await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin', signal: active.signal });
        if(response.status===401){router.replace('/login');router.refresh();}
        else if(response.ok){
          const body=await response.json();
          if(Number(body?.user?.id)>0&&JSON.stringify(body.user)!==JSON.stringify(user))router.refresh();
        }
      } catch { /* Keep the page during a temporary network outage. */ }
      finally { clearTimeout(timer); running = false; }
    };
    window.addEventListener('focus', checkSession);
    document.addEventListener('visibilitychange', checkSession);
    const interval=window.setInterval(checkSession,60_000);
    return () => { clearInterval(interval); active?.abort(); window.removeEventListener('focus', checkSession); document.removeEventListener('visibilitychange', checkSession); };
  }, [router, user]);

  useEffect(() => {
    if (mobileOpen) mobileRef.current?.showModal(); else mobileRef.current?.close();
    if (!mobileOpen) return;
    const unlockScroll = lockBodyScroll();
    const releaseFocus = mobileRef.current ? trapFocusWithin(mobileRef.current) : () => {};
    return () => { releaseFocus(); unlockScroll(); };
  }, [mobileOpen]);
  useEffect(() => {
    const close = (event: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(event.target as Node)) menuRef.current.open = false; };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);

  const renderNavLink = (item: NavLink, iconsOnly: boolean) => (
    <Link key={item.href} href={item.href}
      className={`mg-nav-link ${active.href === item.href ? 'is-active' : ''}`}
      aria-current={active.href === item.href ? 'page' : undefined}
      aria-label={iconsOnly ? item.label : undefined} title={iconsOnly ? item.label : undefined}
      onClick={() => setMobileOpen(false)}>
      <item.icon size={19} strokeWidth={1.8} /><span>{item.label}</span>
      {active.href === item.href && <ChevronRight className="mg-nav-arrow" size={15} />}
    </Link>
  );
  const navContent = (surface: 'desktop' | 'mobile') => {
    const iconsOnly = surface === 'desktop' && collapsed;
    return <>
    <Link href="/vehicles" className="mg-brand" aria-label="HIMOTO - Danh sách xe" onClick={() => setMobileOpen(false)}>
      {/* Existing brand asset, kept in its original proportions. */}
      <img src="/images/branding/logo-himoto-dark.svg" width="154" height="32" alt="HIMOTO" />
      <span>HỆ THỐNG QUẢN LÝ</span>
    </Link>
    <div className="mg-workspace"><span className="mg-workspace-symbol"><Building2 size={19} /></span><div><strong>HIMOTO Workspace</strong><small>Quản lý vận hành</small></div></div>
    <p className="mg-nav-caption">DANH MỤC QUẢN LÝ</p>
    <nav aria-label="Điều hướng quản lý">{navigation.map(item => {
      if ('links' in item && item.id === 'hr' && user?.has_hr_position !== true) return null;
      if (!('links' in item)) return visibleNavigation.includes(item) ? renderNavLink(item, iconsOnly) : null;
      const links = item.links.filter(link => visibleNavigation.includes(link));
      if (!links.length) return null;
      const containsActive = links.includes(active);
      const groups = groupExpansion?.pathname === pathname ? groupExpansion.groups : {};
      const expanded = !iconsOnly && (groups[item.id] ?? containsActive);
      const listId = `management-nav-${surface}-${item.id}`;
      return <div key={item.id} className="mg-nav-section">
        <button type="button" className={`mg-nav-link mg-nav-section-toggle ${containsActive ? 'has-active-link' : ''}`}
          aria-expanded={expanded} aria-controls={listId}
          aria-label={iconsOnly ? item.label : undefined} title={iconsOnly ? item.label : undefined}
          onClick={() => {
            if (iconsOnly) setCollapsed(false);
            setGroupExpansion({ pathname, groups: { ...groups, [item.id]: !expanded } });
          }}>
          <item.icon size={19} strokeWidth={1.8} /><span>{item.label}</span>
          <ChevronDown className="mg-nav-arrow" size={15} />
        </button>
        <div id={listId} className="mg-nav-section-links" hidden={!expanded}>
          {links.map(link => renderNavLink(link, false))}
        </div>
      </div>;
    })}</nav>
  </>;
  };

  return <div className={`mg-app ${collapsed ? 'mg-is-collapsed' : ''}`}>
    <GpsSyncPulse/>
    <TableScrollDock/>
    <a href="#management-main" className="mg-skip">Đến nội dung chính</a>
    <aside className="mg-sidebar">{navContent('desktop')}</aside>
    <dialog ref={mobileRef} className="mg-mobile-nav" aria-label="Menu điều hướng" onCancel={event => { event.preventDefault(); setMobileOpen(false); }}>
      <button type="button" className="mg-icon-button mg-mobile-close" aria-label="Đóng menu" onClick={() => setMobileOpen(false)}><X size={20} /></button>{navContent('mobile')}
    </dialog>
    <div className="mg-main">
      <header className="mg-topbar">
        <div className="mg-breadcrumb"><button type="button" className="mg-icon-button mg-desktop-toggle" aria-label={collapsed ? 'Mở rộng thanh điều hướng' : 'Thu gọn thanh điều hướng'} onClick={() => setCollapsed(!collapsed)}><PanelLeftClose size={19} /></button>
          <button type="button" className="mg-icon-button mg-mobile-toggle" aria-label="Mở menu" onClick={() => setMobileOpen(true)}><Menu size={21} /></button>
          <span>Quản lý</span><ChevronRight size={14} />{activeGroup && activeGroup.label !== active.label && <><span>{activeGroup.label}</span><ChevronRight size={14} /></>}<strong>{active.label}</strong></div>
        <div className="mg-topbar-right"><ReloadButton name="Làm mới dữ liệu" busy={refreshing} onClick={() => { requestReload(); void reload(); router.refresh(); }} />
          <label className="mg-branch-select"><Building2 size={16} /><span className="mg-sr-only">Cơ sở đang xem</span><select aria-label="Cơ sở đang xem" value={selectedStore} disabled={switchingStore} onChange={event => void chooseStore(event.target.value)}>
          {(allStoreRevenuePage||!user?.branch_scoped&&(user?.scope_all||user?.scope_all_read||user?.scope_all_contracts_read&&pathname.startsWith('/contracts')&&!pathname.startsWith('/contracts/battery')&&!pathname.startsWith('/contracts/types')||active.kind==='customers'||active.kind==='vehicles'||active.kind==='vehicle-transfers'||active.kind==='gps'))&&<option value="all">Tất cả cơ sở</option>}{(allStoreRevenuePage?dataset?.stores:user?.allowed_stores||dataset?.stores)?.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <span className={`mg-source-badge ${source === 'api' ? 'is-api' : ''}`}>{callQueuePage?'Gọi & lưu kết quả':gpsPage?'Tự đồng bộ':integrationPage?'Cấu hình tích hợp':writableDrafts ? 'Lưu nháp' : writableVehicles ? 'Đồng bộ xe' : writableCustomers || writableStores || writableDuties || writableBattery || writableRegistrations || writableShifts ? 'Có thể sửa' : 'Chỉ đọc'}</span>
          <details className="mg-user-menu" ref={menuRef}><summary aria-label="Menu người dùng"><span className="mg-user-avatar">QT</span><div><strong>{user?.name || 'Quản trị viên'}</strong><small>{user ? 'Đã đăng nhập' : writableCustomers ? 'Supabase' : 'Phiên tra cứu'}</small></div><ChevronDown size={14} /></summary>
            <div className="mg-popover"><strong>{callQueuePage?'Gọi khách hàng & lưu kết quả':gpsPage?'Định vị GPS tự động':integrationPage?'Quản lý tích hợp':writableBattery ? 'Hợp đồng thuê pin kết nối Supabase' : writableDuties ? 'Quản lý lịch trực' : writableCustomers ? 'Khách hàng kết nối Supabase' : writableStores ? 'Cơ sở kết nối Supabase' : writableVehicles ? 'Xe kết nối Supabase' : 'Phiên tra cứu API'}</strong><p>{callQueuePage?'Chia danh sách chăm khách cũ, gọi hợp đồng đến hạn, lưu kết quả và kiểm soát nhật ký mở số.':gpsPage?'Trạng thái xe được cập nhật từ Protrack và IOPGPS; có lưu lịch sử thay đổi.':integrationPage?'Quản trị cập nhật tài khoản GPS và nhóm Telegram của từng cơ sở tại đây.':writableBattery ? 'Tạo, sửa, xóa và in hợp đồng thuê pin; dữ liệu lưu trực tiếp vào Supabase.' : writableDuties ? 'Thêm, sửa hoặc xóa ca; hệ thống kiểm tra trùng giờ của cùng nhân viên.' : writableCustomers ? 'Thêm và cập nhật lưu trực tiếp; xóa hồ sơ có đơn thuê sẽ bị chặn để giữ lịch sử.' : writableStores ? 'Thêm và sửa cơ sở; xóa cơ sở có dữ liệu liên quan sẽ bị chặn để giữ lịch sử.' : writableVehicles ? 'Đồng bộ Excel có sao lưu. Xóa hết bị chặn khi xe có dữ liệu liên quan.' : 'Thao tác ghi dữ liệu chưa được tích hợp cho danh mục này.'}</p>
              <SePayNotifications/>
              {hasPermission(user,'contracts.draft')&&<Link href="/contracts/drafts"><FilePenLine size={16} />Mở hợp đồng nháp</Link>}
              {user&&<button type="button" onClick={()=>{if(menuRef.current)menuRef.current.open=false;setChangingPassword(true);}}><KeyRound size={16}/>Đổi mật khẩu của tôi</button>}
              {<button type="button" disabled={signingOut} onClick={signOut}><LogOut size={16} />{signingOut ? 'Đang đăng xuất…' : 'Đăng xuất'}</button>}
              {signOutError && <p role="alert">{signOutError}</p>}</div></details>
        </div>
      </header>
      <main id="management-main" className="mg-content" tabIndex={-1}>{pageAllowed?children:<section className="mg-page"><h1>Không có quyền truy cập</h1><p>Tài khoản chưa được phân quyền cho chức năng này.</p><Link className="mg-button" href={visibleNavigation[0]?.href||'/login'}>Mở chức năng được phân quyền</Link></section>}</main>
      <footer className="mg-app-footer"><span>HIMOTO <span className="mg-footer-dot">·</span> Quản lý vận hành</span><span>{callQueuePage?'Gọi khách hàng · Lưu kết quả trực tiếp vào hệ thống':gpsPage?'GPS · Tự đồng bộ mỗi phút':integrationPage?'GPS & Telegram · Cấu hình theo cơ sở':writableBattery ? 'Hợp đồng thuê pin · Ghi trực tiếp vào Supabase' : writableDuties ? 'Lịch trực theo tuần' : writableDrafts ? 'Lưu nháp · Lưu trên hệ thống' : writableCustomers ? 'Khách hàng · Ghi trực tiếp vào Supabase' : writableStores ? 'Cơ sở · Ghi trực tiếp vào Supabase' : writableVehicles ? 'Xe · Đồng bộ có sao lưu' : writableShifts ? 'Báo cáo ca · Lưu trên hệ thống' : 'Chế độ tra cứu · Không ghi dữ liệu'}</span></footer>
      <nav className="mg-mobile-bottom-nav" aria-label="Thao tác chính trên điện thoại">
        <button type="button" aria-label="Back — Quay lại" onClick={()=>{if(window.history.length>1)router.back();else router.push(homeHref);}}><ArrowLeft size={20}/><span>Back</span></button>
        <Link href={homeHref} aria-label="Home — Trang chủ" aria-current={pathname===homeHref?'page':undefined}><House size={20}/><span>Home</span></Link>
        <button type="button" aria-label="Load — Tải lại dữ liệu" disabled={refreshing} onClick={()=>{requestReload();void reload();router.refresh();}}><RotateCcw size={20} className={refreshing?'mg-spin':undefined}/><span>{refreshing?'Đang tải…':'Load'}</span></button>
      </nav>
      {changingPassword&&<ChangePasswordDialog onClose={()=>setChangingPassword(false)} onChanged={()=>{setChangingPassword(false);notify('Đã đổi mật khẩu.');window.dispatchEvent(new Event('himoto-account-password-changed'));router.refresh();}}/>}
    </div>
  </div>;
}

export function ManagementShell({ children, user = null }: { children: ReactNode; user?: SessionUser | null }) {
  return <ManagementProvider key={JSON.stringify(user)} user={user} canPayContracts={canRecordContractPayment(user)}><ContractTypesProvider canManage={hasPermission(user,'settings.write')}><Shell user={user}>{children}</Shell></ContractTypesProvider></ManagementProvider>;
}
