import { SafeAreaView } from 'react-native-safe-area-context';
import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, usePreventRemove } from 'expo-router';
import { uuid } from 'expo';
import { Check, Square } from 'lucide-react-native';
import { useSession } from '@/providers/session';
import { pendingWrites } from '@/lib/pending-writes';
import { useTheme } from '@/theme';
import { KeyboardFormScrollView } from './keyboard-form-scroll-view';
import { Button, Card, InlineError, SegmentedBar } from './ui';
import { CheckboxField, ChoiceField, FormField } from './form-fields';
import { ConfirmEdit } from './editor-sheet';
import { AccountIssuedCredentials } from './account-issued-credentials';
import { CollapsibleList } from './collapsible-list';
import {
  newManagedAccount,
  managedAccountInput,
  changeManagedAccountRole,
  parseAccountValues,
  ACCESS_ROLES,
  BASE_WORKSPACE_PERMISSIONS,
  ACCESS_PERMISSION_LABELS,
  canGrantRevenuePermission,
  branchGrantRoles,
  ACCOUNT_PERMISSION_GROUPS,
  isOwnershipManager,
  accountWriteOperations,
  type ManagedAccount,
  type ManagedAccountOptions,
  type ManagedAccountInput,
  type AccessRole,
  type MobileStaffCredentials,
} from '../../../shared/mobile-managed-accounts';

export function ManagedAccountForm({
  record,
  options,
  storeId,
}: {
  record: ManagedAccount | null;
  options: ManagedAccountOptions;
  storeId: number | null;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const scoped = isOwnershipManager(session?.user);
  const isAdminActor = session?.user.role === 'admin';
  const [form, setForm] = useState(() =>
    record ? managedAccountInput(record) : newManagedAccount(scoped ? session!.user.storeId : storeId),
  );
  const [baseline] = useState(() => JSON.stringify(form));
  const [part, setPart] = useState<'identity' | 'scope' | 'permissions'>('identity');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [exit, setExit] = useState<(() => void) | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [issued, setIssued] = useState<MobileStaffCredentials | null>(null);
  const [savedAccountId, setSavedAccountId] = useState<number | null>(null);
  const alive = useRef(true);
  const running = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const prevent = usePreventRemove(
    !leaving && (busy || pending || JSON.stringify(form) !== baseline),
    ({ repeat }) => {
      if (!busy && !issued) setExit(() => repeat);
    },
  );

  const update = <K extends keyof ManagedAccountInput>(k: K, v: ManagedAccountInput[K]) =>
    setForm((p) => ({ ...p, [k]: v }));

  const [grantStore,setGrantStore]=useState('');
  const grantIds=Object.keys(form.store_grants||{});
  const grantSelection=grantIds.includes(grantStore)?grantStore:grantIds[0];
  const permissions=form.store_grants?.[grantSelection]||form.permissions;
  const ownershipRole = form.access_role === 'ownership_manager';
  const availableStores = options.stores.filter(
    (s) => (!scoped || s.id === session!.user.storeId) && (!ownershipRole || s.kind === 'lease_to_own'),
  );
  const grantableStores = availableStores.filter(store => form.access_role !== 'branch_manager' || store.kind !== 'lease_to_own');

  function selectRole(nextRole: AccessRole) {
    setForm((p) => {
      const currentStore = options.stores.find((s) => s.id === p.store_id);
      const effectiveRole: AccessRole =
        nextRole === 'branch_manager' && currentStore?.kind === 'lease_to_own'
          ? 'ownership_manager'
          : nextRole;
      const next = changeManagedAccountRole(p, effectiveRole);
      if (scoped) return { ...next, scope_all: false, store_id: session!.user.storeId };
      if (effectiveRole === 'ownership_manager') {
        const leaseStore = options.stores.find((s) => s.id === next.store_id && s.kind === 'lease_to_own')
          ?? options.stores.find((s) => s.kind === 'lease_to_own');
        return { ...next, scope_all: false, store_id: leaseStore?.id ?? null };
      }
      return next;
    });
  }

  function selectStore(value: string) {
    const nextStoreId = value === 'all' || !value ? null : Number(value);
    const picked = options.stores.find((s) => s.id === nextStoreId);
    setForm((p) => {
      let nextRole = p.access_role;
      let nextPermissions = p.permissions;
      if (picked?.kind === 'lease_to_own' && p.access_role === 'branch_manager') {
        nextRole = 'ownership_manager';
        nextPermissions = [...ACCESS_ROLES.ownership_manager.permissions];
      } else if (picked && picked.kind !== 'lease_to_own' && p.access_role === 'ownership_manager') {
        nextRole = 'branch_manager';
        nextPermissions = [...ACCESS_ROLES.branch_manager.permissions];
      }
      if (value === 'all' && nextRole === 'accounting') {
        nextPermissions = nextPermissions.filter((perm) => perm !== 'revenue.read');
      }
      return {
        ...p,
        access_role: nextRole,
        permissions: nextPermissions,
        scope_all: value === 'all',
        store_id: nextStoreId,
        store_grants:nextRole!==p.access_role||nextStoreId===null?p.store_grants?{}:undefined:
          Object.keys(p.store_grants||{}).length?{...p.store_grants,[nextStoreId]:p.store_grants?.[nextStoreId]??p.permissions}:p.store_grants,
      };
    });
  }

  function toggleGrantStore(id:string,checked:boolean){
    setForm(p=>{
      const grants=Object.keys(p.store_grants||{}).length?{...p.store_grants}:p.store_id?{[p.store_id]:p.permissions}:{};
      if(checked)grants[id]=permissions;
      else delete grants[id];
      return {...p,scope_all:false,store_id:p.store_id&&grants[p.store_id]?p.store_id:Number(Object.keys(grants)[0])||null,store_grants:grants};
    });
  }
  function normalizedPayload(): ManagedAccountInput {
    const syncedPermissions = (form.store_id && form.store_grants?.[String(form.store_id)]) || form.permissions;
    return {
      ...form,
      permissions: syncedPermissions,
      ...(isAdminActor && !form.scope_all && form.access_role !== 'admin' && form.access_role !== 'telesale_queue'
        ? { scope_all_revenue: Boolean(form.scope_all_revenue) }
        : { scope_all_revenue: false }),
    };
  }
  function review() {
    try {
      parseAccountValues(normalizedPayload(), !record);
      setError('');
      setConfirm(true);
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  function finishToAccount(accountId: number) {
    setIssued(null);
    setLeaving(true);
    prevent();
    if (accountId > 0) {
      router.replace({ pathname: '/managed-account/[id]', params: { id: String(accountId), saved: '1' } });
    } else {
      router.replace('/managed-accounts');
    }
  }

  async function save() {
    if (!api || !session || running.current) return;
    running.current = true;
    setBusy(true);
    setConfirm(false);
    setError('');
    const scope = {
      origin: api.origin,
      userId: session.user.id,
      storeId: session.user.allStores ? null : session.user.storeId,
      allStores: session.user.allStores,
    };
    const operation = record ? `account.update:${record.id}` : 'account.create';
    const conflicts = record ? accountWriteOperations(record.id) : [operation];
    let activeKey = '';
    try {
      let intent = await pendingWrites.reserveExclusive(scope, operation, conflicts, () => uuid.v4().toLowerCase());
      if (!alive.current) return;
      if (!intent.created) {
        try {
          await api.resolveWrite(intent.key, intent.operation);
        } catch {
          await api.managedAccountResult(intent.key);
        }
        const original = await pendingWrites.entryScope(scope, intent.operation, intent.key);
        await pendingWrites.complete(original || scope, intent.operation, intent.key);
        intent = await pendingWrites.reserveExclusive(scope, operation, conflicts, () => uuid.v4().toLowerCase());
        if (!alive.current) return;
        if (!intent.created) {
          setPending(true);
          throw Error('Còn thay đổi tài khoản chưa đối chiếu. Mở Tài khoản để kiểm tra mã gốc.');
        }
      }
      activeKey = intent.key;
      setPending(true);
      const result = await api.saveManagedAccount(
        record ? String(record.id) : null,
        { ...normalizedPayload(), ...(record ? { revision: record.revision } : {}) },
        intent.key,
      );
      await pendingWrites.complete(scope, operation, intent.key).catch(() => {});
      activeKey = '';
      if (!alive.current) return;
      setPending(false);
      setForm((previous) => ({ ...previous, password: '' }));
      const nextId = result.id || record?.id || 0;
      if (result.credentials) {
        setSavedAccountId(nextId);
        setIssued(result.credentials);
      } else {
        finishToAccount(nextId);
      }
    } catch (cause) {
      const status = typeof (cause as { status?: unknown })?.status === 'number' ? (cause as { status: number }).status : 0;
      if (activeKey && status >= 400 && status < 500) {
        const resolved = await api.resolveWrite(activeKey, operation).catch(() => null);
        if (resolved && resolved.status === 'cancelled') {
          await pendingWrites.complete(scope, operation, activeKey).catch(() => {});
          if (alive.current) setPending(false);
        }
      }
      if (alive.current) setError((cause as Error).message);
    } finally {
      running.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const restrictedCallRole = form.access_role === 'telesale_queue';
  const displayedPermissions = ACCOUNT_PERMISSION_GROUPS.flatMap(group => [...group.permissions]);
  const enabledPermissions = restrictedCallRole ? new Set<string>(['calls.work',...form.permissions.filter(permission=>permission==='calls.due')]) : new Set([...permissions, ...BASE_WORKSPACE_PERMISSIONS]);
  const selectedPermCount = displayedPermissions.filter(permission => enabledPermissions.has(permission)).length;

  return (
    <SafeAreaView edges={['bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: theme.background }}>
      <KeyboardFormScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 14, maxWidth: 760, width: '100%', alignSelf: 'center' }}
      >
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 22, fontWeight: '800' }}>
            {record ? 'Cập nhật tài khoản' : 'Tạo tài khoản'}
          </Text>
          <SegmentedBar
            value={part}
            disabled={busy}
            options={[
              { value: 'identity', label: 'Đăng nhập' },
              { value: 'scope', label: 'Vai trò & Cơ sở' },
              { value: 'permissions', label: `Quyền (${selectedPermCount})` },
            ]}
            onChange={setPart}
          />
          {part === 'identity' && (
            <Card style={{ gap: 14 }}>
              <FormField label="Tên hiển thị tài khoản" value={form.name} onChangeText={(v) => update('name', v)} maxLength={191} editable={!busy && !pending} />
              <FormField
                label="Tên đăng nhập tài khoản"
                value={form.login_name}
                onChangeText={(v) => update('login_name', v.toLowerCase())}
                maxLength={80}
                autoCapitalize="none"
                editable={!busy && !pending}
                hint={record ? undefined : 'Để trống để tự sinh.'}
              />
              {!record && (
                <FormField
                  label="Mật khẩu ban đầu"
                  value={form.password}
                  onChangeText={(v) => update('password', v)}
                  secureTextEntry
                  autoCapitalize="none"
                  maxLength={72}
                  editable={!busy && !pending}
                  hint="Để trống để tự sinh mật khẩu."
                />
              )}
            </Card>
          )}
          {part === 'scope' && (
            <Card style={{ gap: 14 }}>
              <ChoiceField
                label="Vai trò tài khoản"
                value={form.access_role}
                choices={Object.entries(ACCESS_ROLES)
                  .filter(([value]) => !scoped || !['admin', 'headquarters_sales', 'headquarters_debt'].includes(value))
                  .map(([value, r]) => ({ value, label: r.label }))}
                disabled={busy || pending || record?.id === session!.user.id}
                onChange={(v) => selectRole(v as AccessRole)}
              />
              <ChoiceField
                label={grantIds.length?"Cơ sở mặc định":"Phạm vi cơ sở tài khoản"}
                value={form.scope_all ? 'all' : String(form.store_id || '')}
                choices={[
                  ...(!scoped && !ownershipRole ? [{ value: '', label: 'Chọn cơ sở' }, { value: 'all', label: 'Tất cả cơ sở' }] : !scoped ? [{ value: '', label: 'Chọn cơ sở thuê sở hữu' }] : []),
                  ...availableStores.map((s) => ({ value: String(s.id), label: s.name })),
                ]}
                searchable
                disabled={busy || pending || form.access_role === 'admin' || scoped}
                onChange={selectStore}
              />
              {isAdminActor&&!form.scope_all&&branchGrantRoles.some(role=>role===form.access_role)&&<View style={{gap:8}}>
                {grantableStores.length <= 4 && <Text style={{fontWeight:'700',color:theme.text}}>Cơ sở được cấp quyền</Text>}
                <CollapsibleList title="Cơ sở được cấp quyền" count={grantableStores.length}
                  summary={`${grantableStores.length} cơ sở · Đã chọn ${grantIds.length || (form.store_id ? 1 : 0)}`}>
                {grantableStores.map(s=>{
                  const checked=grantIds.length?grantIds.includes(String(s.id)):form.store_id===s.id;
                  return <Pressable key={s.id} accessibilityRole="checkbox" accessibilityState={{checked}} disabled={busy||pending}
                    onPress={()=>toggleGrantStore(String(s.id),!checked)} style={{minHeight:44,flexDirection:'row',alignItems:'center',gap:12}}>
                    {checked?<Check size={18} color={theme.primary}/>:<Square size={18} color={theme.muted}/>}
                    <Text style={{color:theme.text}}>{s.name}</Text>
                  </Pressable>;
                })}
                </CollapsibleList>
              </View>}
              {isAdminActor && !form.scope_all && form.access_role !== 'admin' && form.access_role !== 'telesale_queue' && (
                <CheckboxField
                  label="Cấp thêm quyền xem doanh thu tất cả cơ sở"
                  checked={Boolean(form.scope_all_revenue)}
                  disabled={busy || pending}
                  onChange={(checked) => update('scope_all_revenue', checked)}
                />
              )}
              <CheckboxField
                label="Cho phép tài khoản đăng nhập"
                checked={form.enabled}
                disabled={busy || pending || record?.id === session!.user.id}
                onChange={(checked) => update('enabled', checked)}
              />
              <Text style={{ color: theme.muted, fontSize: 13.5, lineHeight: 20 }}>
                {form.scope_all
                  ? 'Truy cập toàn bộ cơ sở theo quyền đã cấp.'
                  : ownershipRole
                    ? 'Quản lý thuê sở hữu chỉ gắn với cơ sở Thuê sở hữu và tự động đủ quyền vận hành cơ sở đó.'
                    : 'Chỉ truy cập cơ sở được phân công theo quyền đã cấp.'}
              </Text>
            </Card>
          )}
          {part === 'permissions' && (
            <>
              <Text style={{ color: theme.text, fontWeight: '600' }}>
                {selectedPermCount}/{displayedPermissions.length} quyền
              </Text>
              {!!grantSelection&&<ChoiceField label="Đang chỉnh quyền của cơ sở" value={grantSelection}
                choices={grantableStores.filter(s=>grantIds.includes(String(s.id))).map(s=>({value:String(s.id),label:s.name}))}
                disabled={busy||pending} onChange={setGrantStore}/>}
              {restrictedCallRole && (
                <Text style={{ color: theme.muted, fontSize: 13, lineHeight: 19 }}>
                  Vai trò Telesale chỉ gọi theo danh sách: mặc định có quyền Gọi khách hàng (calls.work) và tùy chọn cấp thêm quyền nhắc nợ đến hạn (calls.due). Không kế thừa quyền xem danh mục khách, xe hoặc hợp đồng.
                </Text>
              )}
              {grantIds.length>1&&<Button secondary label="Áp bộ quyền này cho tất cả cơ sở đã chọn" disabled={busy||pending}
                onPress={()=>update('store_grants',Object.fromEntries(grantIds.map(id=>[id,permissions])))}/>}
              {ACCOUNT_PERMISSION_GROUPS.map((g) => {
                const groupPermissions = g.permissions.filter(p => p !== 'revenue.read' ||
                  (canGrantRevenuePermission(form.access_role) && !(form.access_role === 'accounting' && form.scope_all)));
                if (!groupPermissions.length) return null;
                return (
                <Card key={g.title} style={{ gap: 6 }}>
                  {groupPermissions.length <= 4 && <Text style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>{g.title}</Text>}
                  <CollapsibleList title={g.title} count={groupPermissions.length}
                    summary={`${groupPermissions.filter(p => enabledPermissions.has(p)).length}/${groupPermissions.length} quyền đã chọn`}>
                  {groupPermissions.map((p) => {
                    const isBase = !restrictedCallRole && BASE_WORKSPACE_PERMISSIONS.includes(p);
                    const checked = enabledPermissions.has(p);
                    const restrictedDelete = p === 'contracts.delete' && !['admin', 'accounting'].includes(form.access_role);
                    const actorMissing = !isAdminActor && !session!.user.permissions.includes(p);
                    const permDisabled = (restrictedCallRole && p !== 'calls.due') || isBase || busy || pending || form.access_role === 'admin' || ownershipRole || restrictedDelete || actorMissing;
                    return (
                      <Pressable
                        key={p}
                        accessibilityRole="checkbox"
                        accessibilityLabel={ACCESS_PERMISSION_LABELS[p] + (isBase ? ' (mặc định)' : '')}
                        accessibilityState={{ checked, disabled: permDisabled }}
                        disabled={permDisabled}
                        onPress={() => {
                          const next=checked?permissions.filter(x=>x!==p):[...permissions,p];
                          if(grantSelection)update('store_grants',{...form.store_grants,[grantSelection]:next});
                          else update('permissions',next);
                        }}
                        style={{ minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 12, opacity: permDisabled ? 0.55 : 1 }}
                      >
                        <View
                          style={{
                            width: 24,
                            height: 24,
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderWidth: 1,
                            borderColor: theme.controlBorder,
                            borderRadius: 6,
                            backgroundColor: checked ? theme.primary : theme.surface,
                          }}
                        >
                          {checked ? <Check size={16} color="white" /> : <Square size={15} color={theme.muted} />}
                        </View>
                        <Text style={{ color: theme.text, flex: 1, fontSize: 14, lineHeight: 20 }}>
                          {ACCESS_PERMISSION_LABELS[p]}{isBase ? ' (mặc định)' : ''}
                        </Text>
                      </Pressable>
                    );
                  })}
                  </CollapsibleList>
                </Card>
                );
              })}
              <Text style={{ color: theme.muted, fontSize: 13 }}>
                Quản lý Thuê sở hữu được quản lý tài khoản và hợp đồng trong phạm vi cơ sở được giao.
              </Text>
            </>
          )}
          {!!error && <InlineError message={error} />}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button equalWidth secondary label="Hủy" disabled={busy} onPress={() => router.back()} />
            <Button equalWidth label="Rà soát lưu tài khoản" loading={busy} disabled={pending} onPress={review} />
          </View>
          {pending && !busy && (
            <Button
              secondary
              label="Đối chiếu tài khoản trong Tài khoản"
              onPress={() => {
                setLeaving(true);
                prevent();
                router.push('/(tabs)/account');
              }}
            />
          )}
          {confirm && (
            <ConfirmEdit
              title="Lưu tài khoản và phân quyền?"
              message={`${form.name} · ${form.login_name || 'Tự sinh tên đăng nhập'}\n${ACCESS_ROLES[form.access_role].label} · ${form.scope_all ? 'Toàn hệ thống' : options.stores.find((s) => s.id === form.store_id)?.name || 'Chưa phân cơ sở'}\n${form.enabled ? 'Cho phép đăng nhập' : 'Khóa đăng nhập'}`}
              confirmLabel="Xác nhận lưu tài khoản"
              onCancel={() => setConfirm(false)}
              onConfirm={() => {
                void save();
              }}
            />
          )}
          {exit && (
            <ConfirmEdit
              title="Rời phần tài khoản?"
              message={pending ? 'Mã gốc được giữ trong Tài khoản để đối chiếu.' : 'Các thay đổi chưa lưu sẽ bị bỏ.'}
              confirmLabel="Rời biểu mẫu tài khoản"
              onCancel={() => setExit(null)}
              onConfirm={() => {
                const repeat = exit;
                setExit(null);
                setLeaving(true);
                prevent();
                repeat();
              }}
            />
          )}
          {issued && <AccountIssuedCredentials value={issued} onClose={() => finishToAccount(savedAccountId || 0)} />}
        </KeyboardFormScrollView>
    </SafeAreaView>
  );
}
