'use client';
import { FormEvent,useCallback,useEffect,useState } from 'react';
import { Search, X } from 'lucide-react';
import { ADMIN_PERMISSIONS,ACCESS_PERMISSION_LABELS,ACCESS_ROLES,BASE_WORKSPACE_PERMISSIONS,canGrantRevenuePermission,canManageAccounts,canRecoverAccountPasswords,isAdminAccount,type AccessRole,type AccessPermission } from '@/lib/management/permissions';
import { formatDateTime } from '@/lib/formatters';
import type { IssuedAccountCredentials } from '@/lib/management/accounts';
import { AccountCredentialsDialog } from './AccountCredentialsDialog';
import {ACCOUNT_EXPORT_HEADERS,accountExportRows} from '@/lib/management/filtered-list-export';
import { FilteredExcelButton } from './FilteredExcelButton';
import { useManagement } from './ManagementProvider';
import { useReloadAction } from './ReloadButton';
import { Dialog } from './Dialog';
import { branchGrantRoles,type BranchGrants } from '../../../shared/account-management';
type AccountRow={id:number;name:string;email:string;login_name:string|null;access_role:AccessRole|null;store_id:number|null;scope_all:boolean;scope_all_revenue?:boolean;store_grants?:BranchGrants|null;permissions:string[]|null;enabled:boolean|null;status:string;store_name:string|null;revision:string;staff_id?:number;staff_code?:string;can_edit?:boolean;can_delete?:boolean;password_available?:boolean;password_changed_at?:string|null};
const empty=()=>({name:'',login_name:'',password:'',access_role:'branch_staff' as AccessRole,store_id:'',scope_all:false,scope_all_revenue:false,store_grants:{} as BranchGrants,permissions:[...ACCESS_ROLES.branch_staff.permissions] as string[],enabled:true});
const permissionGroups = [
  {title:'Hợp đồng',permissions:['contracts.read','contracts.draft','contracts.finalize','contracts.renew','contracts.return','contracts.delete']},
  {title:'Khách hàng',permissions:['customers.read','customers.write']},
  {title:'Gọi khách & Telesale',permissions:['calls.work','calls.due','calls.manage']},
  {title:'Xe & kho',permissions:['vehicles.read','vehicles.transfer','vehicles.receive','vehicles.write']},
  {title:'Nhân sự',permissions:['hr.read','hr.write']},
  {title:'Tài chính & đối soát',permissions:['finance.read','finance.write','revenue.read','shift.review']},
  {title:'Hệ thống',permissions:['settings.write']},
] as const;
const displayedPermissions: AccessPermission[] = permissionGroups.flatMap(group=>[...group.permissions]);
function accountMatchesSearch(row:AccountRow,search:string){
  const q=search.trim().toLowerCase();
  if(!q)return true;
  return [row.name,row.login_name,row.email,row.staff_code].some(value=>String(value||'').toLowerCase().includes(q));
}
export function AccountsPage(){
  const {dataset,notify,accessUser,selectedStore}=useManagement();const allowed=canManageAccounts(accessUser),admin=isAdminAccount(accessUser),recovery=canRecoverAccountPasswords(accessUser);const [rows,setRows]=useState<AccountRow[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[revision,setRevision]=useState(0);
  const [search,setSearch]=useState('');
  const [revealed,setRevealed]=useState<Record<number,{password:string;revision:string}>>({}),[passwordBusy,setPasswordBusy]=useState<number|null>(null),[passwordError,setPasswordError]=useState('');
  const [issued,setIssued]=useState<IssuedAccountCredentials|null>(null),[deleting,setDeleting]=useState<AccountRow|null>(null),[deleteError,setDeleteError]=useState('');
  useReloadAction(useCallback(()=>setRevision(value=>value+1),[]));
  const [editing,setEditing]=useState<AccountRow|null>(null),[open,setOpen]=useState(false),[form,setForm]=useState(empty),[saving,setSaving]=useState(false),[formError,setFormError]=useState('');
  useEffect(()=>{
  if(!allowed)return;const controller=new AbortController();let running=false;
    setLoading(true);setError('');
    const read=async(initial=false)=>{if(running||controller.signal.aborted)return;running=true;
      try{const response=await fetch(`/api/auth/accounts${selectedStore==='all'?'':`?store_id=${encodeURIComponent(selectedStore)}`}`,{cache:'no-store',signal:controller.signal});const data=await response.json();if(!response.ok||data.status!=='success'||!Array.isArray(data.data))throw Error(data.message||'Không tải được tài khoản.');if(!controller.signal.aborted){setRows(data.data);setError('');}}
      catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'Không tải được tài khoản.');}
      finally{running=false;if(initial&&!controller.signal.aborted)setLoading(false);}
    };
    void read(true);const refresh=()=>{if(document.visibilityState==='visible')void read();},timer=setInterval(refresh,15000);
    window.addEventListener('focus',refresh);window.addEventListener('himoto-account-password-changed',refresh);
    return()=>{controller.abort();clearInterval(timer);window.removeEventListener('focus',refresh);window.removeEventListener('himoto-account-password-changed',refresh);};
  },[revision,allowed,selectedStore]);
  useEffect(()=>{setRevealed({});setPasswordError('');setSearch('');},[selectedStore,recovery]);
  useEffect(()=>{if(!Object.keys(revealed).length)return;const hide=()=>setRevealed({}),timer=setTimeout(hide,60000);window.addEventListener('blur',hide);return()=>{clearTimeout(timer);window.removeEventListener('blur',hide);};},[revealed]);
  const scopedRows=selectedStore==='all'?rows:rows.filter(row=>!row.scope_all&&(Number(row.store_id)===Number(selectedStore)||Boolean(row.store_grants&&Object.hasOwn(row.store_grants,selectedStore))));
  const visibleRows=scopedRows.filter(row=>accountMatchesSearch(row,search));
  const restrictedCallRole=form.access_role==='telesale_queue';
  const canEditAllRevenue=admin&&!restrictedCallRole&&form.access_role!=='admin';
  const [grantStore,setGrantStore]=useState('');
  const grantIds=Object.keys(form.store_grants);
  const grantSelection=form.store_grants[grantStore] ? grantStore : grantIds[0];
  const permissions=grantSelection?form.store_grants[grantSelection]:form.permissions;
  const grantOptions=dataset?.stores.filter(store=>form.access_role!=='branch_manager'||store.kind!=='lease_to_own')||[];
  const enabledPermissions=restrictedCallRole?new Set<string>(['calls.work',...form.permissions.filter(permission=>permission==='calls.due')]):new Set([...permissions,...BASE_WORKSPACE_PERMISSIONS]);
  function edit(row:AccountRow|null){setEditing(row);setGrantStore('');setForm(row?{name:row.name,login_name:row.login_name||row.email.split('@')[0],password:'',access_role:row.access_role||'admin',store_id:String(row.store_id||''),scope_all:row.scope_all??true,scope_all_revenue:row.scope_all_revenue===true,store_grants:row.store_grants||{},permissions:row.access_role==='admin'?[...ADMIN_PERMISSIONS]:row.permissions||[...ADMIN_PERMISSIONS],enabled:row.enabled??row.status==='active'}:{...empty(),store_id:admin?(selectedStore==='all'?'':selectedStore):String(accessUser?.store_id||'')});setFormError('');setOpen(true);}
  function role(value:AccessRole){setForm(current=>{
    const next=value==='branch_manager'&&dataset?.stores.some(store=>String(store.id)===current.store_id&&store.kind==='lease_to_own')?'ownership_manager':value;
    return {...current,access_role:next,store_grants:{},permissions:[...ACCESS_ROLES[next].permissions],scope_all:admin&&['admin','hr','accounting','internal_control','headquarters_sales','headquarters_debt'].includes(next),store_id:current.store_id};
  });}
  function changeStore(value:string){setForm(current=>{
    const ownership=current.access_role==='branch_manager'&&dataset?.stores.some(store=>String(store.id)===value&&store.kind==='lease_to_own');
    return {...current,scope_all:value==='all',store_id:value==='all'?'':value,
      store_grants:value==='all'||ownership||!value?{}:Object.keys(current.store_grants).length?{...current.store_grants,[value]:current.store_grants[value]||current.permissions}:current.store_grants,...(ownership?{access_role:'ownership_manager' as const,scope_all:false,store_grants:{} as BranchGrants,permissions:[...ACCESS_ROLES.ownership_manager.permissions]}:{})};
  });}
  function toggleGrantStore(id:string,checked:boolean){
    setForm(current=>{
      const grants=Object.keys(current.store_grants).length?{...current.store_grants}:current.store_id?{[current.store_id]:current.permissions}:{};
      if(checked)grants[id]=grants[id]||permissions;
      else delete grants[id];
      return {...current,scope_all:false,store_id:grants[current.store_id]?current.store_id:Object.keys(grants)[0]||'',store_grants:grants};
    });
  }
  function changePermission(permission:AccessPermission,checked:boolean){
    const next=checked?[...permissions,permission]:permissions.filter(item=>item!==permission);
    setForm(current=>grantSelection?{...current,store_grants:{...current.store_grants,[grantSelection]:next}}:{...current,permissions:next});
  }
  async function save(event:FormEvent){event.preventDefault();if(saving)return;setSaving(true);setFormError('');try{const response=await fetch('/api/auth/accounts',{method:editing?'PATCH':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...form,scope_all_revenue:canEditAllRevenue?form.scope_all_revenue:undefined,permissions:form.store_grants[form.store_id]||form.permissions,store_id:form.scope_all||!form.store_id?null:Number(form.store_id),...(editing?{id:editing.id,revision:editing.revision}:{})})});const body=await response.json();if(!response.ok||body.status!=='success')throw Error(body.message||'Không lưu được tài khoản.');setOpen(false);setIssued(body.data?.credentials||null);setRevision(value=>value+1);notify('Đã lưu tài khoản và phân quyền.');}catch(cause){setFormError(cause instanceof Error?cause.message:'Không lưu được tài khoản.');}finally{setSaving(false);}}
  async function reveal(row:AccountRow){
    const id=Number(row.id);if(passwordBusy!==null||!Number.isSafeInteger(id))return;setPasswordBusy(id);setPasswordError('');
    try{const response=await fetch('/api/auth/accounts/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'reveal',id})});const body=await response.json();if(!response.ok||body.status!=='success'||typeof body.data?.password!=='string')throw Error(body.message||'Không xem được mật khẩu.');setRevealed(current=>({...current,[id]:{password:body.data.password,revision:String(body.data.revision)}}));if(String(body.data.revision)!==String(row.revision))setRevision(value=>value+1);}
    catch(cause){setPasswordError(cause instanceof Error?cause.message:'Không xem được mật khẩu.');}finally{setPasswordBusy(null);}
  }
  const passwordValue=(row:AccountRow)=>{const id=Number(row.id),shown=revealed[id]?.revision===String(row.revision);return row.password_available?<div className="mg-account-password"><code>{shown?revealed[id].password:'••••••••'}</code><button type="button" className="mg-button" disabled={passwordBusy!==null} aria-label={`${shown?'Ẩn':'Hiện'} mật khẩu ${row.login_name||row.email}`} onClick={()=>{if(shown)setRevealed(current=>{const next={...current};delete next[id];return next;});else void reveal(row);}}>{passwordBusy===id?'Đang tải…':shown?'Ẩn':'Hiện'}</button></div>:<small>Chưa có bản lưu · chờ nhân viên đổi mật khẩu</small>;};
  const accountActions=(row:AccountRow)=><div className="mg-heading-actions"><button className="mg-button" disabled={row.can_edit===false} onClick={()=>edit(row)}>Phân quyền</button>{row.can_delete!==false&&<button className="mg-button mg-button-danger" onClick={()=>{setDeleting(row);setDeleteError('');}}>Xóa tài khoản</button>}</div>;
  if(!allowed)return <section className="mg-page"><p role="alert">Chỉ quản trị viên được quản lý tài khoản và phân quyền.</p></section>;
  const emptyMessage=search.trim()?'Không có tài khoản khớp từ khóa tìm kiếm.':'Không có tài khoản trong cơ sở đã chọn.';
  return <section className="mg-page"><div className="mg-page-content"><div className="mg-page-heading"><div><h1>Tài khoản & Phân quyền</h1><p>Gắn cơ sở, vai trò và quyền thao tác. Thay đổi có hiệu lực ở các yêu cầu tiếp theo.</p></div><div className="mg-heading-actions"><FilteredExcelButton disabled={loading || Boolean(error) || !visibleRows.length} filename="himoto-tai-khoan" headers={ACCOUNT_EXPORT_HEADERS} getRows={() => accountExportRows(visibleRows)}/><button className="mg-button" onClick={()=>setRevision(value=>value+1)}>Làm mới</button><button className="mg-button mg-button-primary" onClick={()=>edit(null)}>Tạo tài khoản</button></div></div>
    <div className="mg-toolbar"><label className="mg-search"><Search size={17}/><span className="mg-sr-only">Tìm kiếm tài khoản</span><input type="search" placeholder="Tìm theo tên hiển thị hoặc tên đăng nhập…" value={search} onChange={event=>setSearch(event.target.value)}/>{search&&<button type="button" aria-label="Xóa từ khóa" onClick={()=>setSearch('')}><X size={15}/></button>}</label></div>
    {!loading&&!error&&<p role="status">{visibleRows.length} tài khoản{search.trim()?` khớp “${search.trim()}”`:''}{selectedStore!=='all'?` tại ${dataset?.stores.find(store=>String(store.id)===selectedStore)?.name||'cơ sở đã chọn'}`:admin?' trong hệ thống':' trong cơ sở được quản lý'} · {visibleRows.filter(row=>row.staff_id).length} tài khoản cá nhân.</p>}
    {passwordError&&<p role="alert" className="mg-field-error">{passwordError}</p>}
    {loading?<p role="status">Đang tải tài khoản…</p>:error?<p role="alert">{error}</p>:<div className="mg-data-panel mg-accounts-desktop"><div className="mg-table-scroll" tabIndex={0} role="region" aria-label="Danh sách tài khoản"><table className="mg-table"><thead><tr>{['Nhân sự','Đăng nhập','Vai trò','Cơ sở','Trạng thái','Đổi mật khẩu gần nhất',...(recovery?['Mật khẩu']:[]),'Thao tác'].map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{visibleRows.map(row=><tr key={row.id}><td>{row.name}{row.staff_code&&<small> · {row.staff_code}</small>}</td><td>{row.login_name||row.email}</td><td>{row.access_role?ACCESS_ROLES[row.access_role].label:'Tài khoản hiện có'}</td><td>{row.scope_all||!row.access_role?'Toàn hệ thống':row.store_name||'Chờ phân cơ sở'}</td><td>{(row.enabled??row.status==='active')?'Hoạt động':'Đã khóa'}</td><td>{row.password_changed_at?formatDateTime(row.password_changed_at):'Chưa ghi nhận'}</td>{recovery&&<td>{passwordValue(row)}</td>}<td>{accountActions(row)}</td></tr>)}{!visibleRows.length&&<tr><td colSpan={recovery?8:7}>{emptyMessage}</td></tr>}</tbody></table></div></div>}
    {!loading&&!error&&<ul className="mg-accounts-mobile mg-mobile-card-list" aria-label="Danh sách tài khoản trên điện thoại">{visibleRows.map(row=><li className="mg-reminder-card" key={row.id}>
      <strong>{row.name}</strong><p>{row.login_name||row.email}{row.staff_code&&` · ${row.staff_code}`}</p>
      <dl><div><dt>Vai trò</dt><dd>{row.access_role?ACCESS_ROLES[row.access_role].label:'Tài khoản hiện có'}</dd></div><div><dt>Cơ sở</dt><dd>{row.scope_all||!row.access_role?'Toàn hệ thống':row.store_name||'Chờ phân cơ sở'}</dd></div><div><dt>Trạng thái</dt><dd>{(row.enabled??row.status==='active')?'Hoạt động':'Đã khóa'}</dd></div><div><dt>Đổi mật khẩu gần nhất</dt><dd>{row.password_changed_at?formatDateTime(row.password_changed_at):'Chưa ghi nhận'}</dd></div></dl>
      {recovery&&<div className="mg-account-mobile-password"><p>Mật khẩu</p>{passwordValue(row)}</div>}{accountActions(row)}
    </li>)}{!visibleRows.length&&<li className="mg-reminder-card">{emptyMessage}</li>}</ul>}
    {recovery&&<p className="mg-reminder-help">Chỉ quanlyvanhanh, quantri và quanlyvanhanhhimoto được xem mật khẩu. Bảng tự cập nhật mỗi 15 giây khi nhân viên đổi mật khẩu của mình. Mật khẩu đang xem tự ẩn sau 1 phút hoặc khi rời cửa sổ.</p>}
    {open&&<Dialog className="mg-account-editor-dialog" title={editing?'Cập nhật tài khoản':'Tạo tài khoản'} subtitle="Thông tin đăng nhập, phạm vi cơ sở và quyền thao tác." onClose={()=>{if(!saving)setOpen(false);}}><form className="mg-account-form" onSubmit={save}><div className="mg-dialog-body">
      <section className="mg-account-section" aria-labelledby="account-identity-title"><h3 id="account-identity-title">Thông tin tài khoản</h3><div className="mg-form-grid">
        <div className="mg-field"><label htmlFor="account-name">Tên hiển thị</label><input id="account-name" value={form.name} required maxLength={191} onChange={e=>setForm({...form,name:e.target.value})}/></div>
        <div className="mg-field"><label htmlFor="account-login">Tên đăng nhập</label><input id="account-login" value={form.login_name} required={Boolean(editing)} placeholder={editing?'':'Để trống để tự sinh'} minLength={3} maxLength={80} pattern="[a-z0-9._-]+" autoCapitalize="none" onChange={e=>setForm({...form,login_name:e.target.value.toLowerCase()})}/></div>
        {!editing&&<div className="mg-field mg-field-wide"><label htmlFor="account-password">Mật khẩu ban đầu</label><input id="account-password" type="password" placeholder="Để trống để tự sinh mật khẩu" value={form.password} minLength={8} maxLength={72} autoComplete="new-password" onChange={e=>setForm({...form,password:e.target.value})}/></div>}
      </div></section>
      <section className="mg-account-section" aria-labelledby="account-scope-title"><h3 id="account-scope-title">Vai trò & phạm vi</h3><div className="mg-form-grid">
        <div className="mg-field"><label htmlFor="account-role">Vai trò</label><select id="account-role" value={form.access_role} onChange={e=>role(e.target.value as AccessRole)}>{Object.entries(ACCESS_ROLES).filter(([value])=>admin||!['admin','headquarters_sales','headquarters_debt'].includes(value)).map(([value,item])=><option value={value} key={value}>{item.label}</option>)}</select></div>
        <div className="mg-field"><label htmlFor="account-store">{grantIds.length?"Cơ sở mặc định":"Cơ sở được phân quyền"}</label><select id="account-store" required={form.enabled||form.access_role==='ownership_manager'} disabled={form.access_role==='admin'||!admin&&!accessUser?.scope_all} value={form.scope_all?'all':form.store_id} aria-describedby="account-scope-help" onChange={e=>changeStore(e.target.value)}><option value="">Chọn cơ sở</option>{admin&&form.access_role!=='ownership_manager'&&<option value="all">Tất cả cơ sở</option>}{dataset?.stores.filter(store=>(admin||accessUser?.scope_all||store.id===accessUser?.store_id)&&(form.access_role!=='ownership_manager'||store.kind==='lease_to_own')).map(store=><option value={store.id} key={store.id}>{store.name}</option>)}</select><small id="account-scope-help">{form.access_role==='ownership_manager'?'Tự động có toàn quyền tại cơ sở Thuê sở hữu đã chọn, áp dụng cả tài khoản hiện có.':form.scope_all?'Được truy cập tất cả cơ sở theo các quyền thao tác đã chọn bên dưới.':'Chỉ truy cập cơ sở đã chọn theo quyền được cấp.'}</small></div>
        {admin&&branchGrantRoles.some(role=>role===form.access_role)&&!form.scope_all&&<fieldset className="mg-field-wide mg-account-permission-group">
          <legend>Cơ sở được cấp quyền</legend>
          <div className="mg-account-permissions">{grantOptions.map(store=><label key={store.id}>
            <input type="checkbox" checked={grantIds.length?grantIds.includes(String(store.id)):form.store_id===String(store.id)} onChange={e=>toggleGrantStore(String(store.id),e.target.checked)}/>{store.name}
          </label>)}</div>
        </fieldset>}
        <div className="mg-account-toggles mg-field-wide">
          {canEditAllRevenue&&<label className="mg-account-toggle">
            <input type="checkbox" checked={form.scope_all_revenue} onChange={e=>setForm({...form,scope_all_revenue:e.target.checked})} aria-describedby="account-all-revenue-help"/>
            <span><strong>Cấp thêm quyền xem doanh thu tất cả cơ sở</strong><small id="account-all-revenue-help">Áp dụng cho Dashboard, báo cáo và file xuất trên web.</small></span>
          </label>}
          <label className="mg-account-toggle"><input type="checkbox" checked={form.enabled} onChange={e=>setForm({...form,enabled:e.target.checked})}/><span><strong>Cho phép đăng nhập</strong><small>Bật để tài khoản được truy cập.</small></span></label>
        </div>
      </div></section>
      <section className="mg-account-section" aria-labelledby="account-permissions-title"><div className="mg-account-section-heading"><h3 id="account-permissions-title">Quyền thao tác</h3><span>{displayedPermissions.filter(permission=>enabledPermissions.has(permission)).length}/{displayedPermissions.length} quyền</span></div>
        <p className="mg-reminder-help">{restrictedCallRole?'Vai trò Telesale giới hạn chỉ vào đúng màn hình Gọi khách được giao; không xem được danh sách khách hàng tổng và không xuất được file.':'Quản lý Thuê sở hữu có toàn quyền tại cơ sở của mình. Quyền thanh toán/đóng hợp đồng không được sao chép khi tạo Admin mới.'}</p>
        {grantSelection&&<div className="mg-field">
          <label htmlFor="account-grant-store">Đang chỉnh quyền của cơ sở</label>
          <select id="account-grant-store" value={grantSelection} onChange={e=>setGrantStore(e.target.value)}>
            {grantOptions.filter(store=>grantIds.includes(String(store.id))).map(store=><option key={store.id} value={store.id}>{store.name}</option>)}
          </select>
          {grantIds.length>1&&<button type="button" className="mg-button" onClick={()=>setForm({...form,store_grants:Object.fromEntries(grantIds.map(id=>[id,permissions]))})}>Áp bộ quyền này cho tất cả cơ sở đã chọn</button>}
        </div>}
        {!admin&&!restrictedCallRole&&editing?.scope_all_revenue&&<p className="mg-reminder-help">Tài khoản có quyền xem doanh thu của tất cả cơ sở trên web.</p>}
        <div className="mg-account-permission-groups">{permissionGroups.map(group=><fieldset className="mg-account-permission-group" key={group.title}><legend>{group.title}</legend><div className="mg-account-permissions">{group.permissions.map(permission=>{
          const isBase=!restrictedCallRole&&BASE_WORKSPACE_PERMISSIONS.includes(permission);
          if(permission==='revenue.read'&&(!canGrantRevenuePermission(form.access_role)||form.access_role==='accounting'&&form.scope_all))return null;
          return <label key={permission}><input type="checkbox" checked={enabledPermissions.has(permission)} disabled={restrictedCallRole&&permission!=='calls.due'||isBase||form.access_role==='admin'||form.access_role==='ownership_manager'||permission==='contracts.delete'&&!['admin','accounting'].includes(form.access_role)||!admin&&!accessUser?.permissions?.includes(permission)} onChange={e=>changePermission(permission,e.target.checked)}/><span>{ACCESS_PERMISSION_LABELS[permission]}{isBase?' (mặc định)':''}</span></label>;
        })}</div></fieldset>)}</div>
      </section>
      {formError&&<p role="alert" className="mg-field-error">{formError}</p>}
    </div><div className="mg-dialog-footer"><button className="mg-button" type="button" disabled={saving} onClick={()=>setOpen(false)}>Hủy</button><button className="mg-button mg-button-primary" disabled={saving}>{saving?'Đang lưu…':'Lưu tài khoản'}</button></div></form></Dialog>}
    {issued&&<AccountCredentialsDialog value={issued} onClose={()=>setIssued(null)}/>}
    {deleting&&<Dialog title="Xóa tài khoản?" subtitle={`${deleting.name} · ${deleting.login_name||deleting.email}`} onClose={()=>{if(!saving)setDeleting(null);}}><div className="mg-dialog-body"><p>Tài khoản sẽ bị ngừng đăng nhập và ẩn khỏi danh sách. Lịch sử hợp đồng, phiếu tiền và người thực hiện vẫn được giữ.</p>{deleteError&&<p role="alert" className="mg-field-error">{deleteError}</p>}</div><div className="mg-dialog-footer"><button type="button" className="mg-button" disabled={saving} onClick={()=>setDeleting(null)}>Hủy</button><button type="button" className="mg-button mg-button-danger" disabled={saving} onClick={async()=>{setSaving(true);setDeleteError('');try{const response=await fetch('/api/auth/accounts',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:deleting.id,revision:deleting.revision})});const body=await response.json();if(!response.ok||body.status!=='success')throw Error(body.message||'Không xóa được tài khoản.');setDeleting(null);setRevision(value=>value+1);notify('Đã xóa quyền đăng nhập; lịch sử nghiệp vụ được giữ.');}catch(cause){setDeleteError(cause instanceof Error?cause.message:'Không xóa được tài khoản.');}finally{setSaving(false);}}}>{saving?'Đang xóa…':'Xác nhận xóa tài khoản'}</button></div></Dialog>}
  </div></section>;
}
