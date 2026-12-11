import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Text, View } from 'react-native';
import type { MobileDraftCustomer } from '../../../shared/mobile-contract';
import { validCustomerLookup } from '../../../shared/customer-lookup';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { FormField } from './form-fields';
import { Button, InlineError } from './ui';

export function ComposerCustomerLookup({ contractId, initial, customerId, branchName, disabled, onSearchChange, onPick, onCreate }: {
  contractId: string;
  initial: string;
  customerId: number | null;
  branchName: string;
  disabled: boolean;
  onSearchChange: (search: string) => void;
  onPick: (row: MobileDraftCustomer) => void;
  onCreate?: (search: string) => void;
}) {
  const { api, session } = useSession(), theme = useTheme();
  const [search, setSearch] = useState(initial);
  const [matches, setMatches] = useState<MobileDraftCustomer[]>([]);
  const [matched, setMatched] = useState<MobileDraftCustomer | null>(null);
  const [busy, setBusy] = useState(false), [missing, setMissing] = useState(false), [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const attempted = useRef('');
  const choose = useRef(onPick);
  useEffect(() => { choose.current = onPick; }, [onPick]);
  useEffect(() => () => request.current?.abort(), []);
  const canLookup = !!api && !!session?.user.permissions.includes('customers.read');
  const valid = validCustomerLookup(search);
  const select = useCallback((row: MobileDraftCustomer) => {
    choose.current(row);
    setMatched(row);
    setMatches([]);
  }, []);
  const lookup = useCallback(async (explicit: boolean) => {
    if (!api || !canLookup || disabled || request.current || !valid) return;
    if (!explicit && (customerId || attempted.current === search)) return;
    attempted.current = search;
    if (explicit) Keyboard.dismiss();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setMatches([]);
    setMissing(false);
    try {
      const result = await api.draftCustomer({ query: search.trim() }, controller.signal, contractId);
      if (controller.signal.aborted) return;
      if (result.rows.length === 1 && !result.hasMore) select(result.rows[0]);
      else if (result.rows.length) setMatches(result.rows);
      else setMissing(true);
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [api, canLookup, contractId, customerId, disabled, search, select, valid]);
  useEffect(() => {
    const timer = setTimeout(() => void lookup(false), 350);
    return () => clearTimeout(timer);
  }, [lookup]);
  const label = ['bad_debt', 'blacklist'].includes(matched?.status || '') ? 'Khách nằm trong danh sách đen'
    : matched?.status === 'warning' ? 'Có cảnh báo'
    : matched?.status === 'active' ? 'Đang hoạt động' : 'Chưa có trạng thái';
  return <View style={{ gap: 8 }}>
    <FormField label="Tra cứu theo CCCD / hộ chiếu / SĐT / liên hệ *" value={search} maxLength={100}
      editable={!disabled && canLookup && !busy} onSubmitEditing={() => void lookup(true)} returnKeyType="search"
      placeholder="CCCD, hộ chiếu, SĐT hoặc liên hệ"
      onChangeText={text => { attempted.current = ''; setSearch(text); setMatched(null); setMissing(false); setMatches([]); setError(''); onSearchChange(text); }} />
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Button size="sm" secondary label="Tra cứu" loading={busy} disabled={disabled || !canLookup || !valid} onPress={() => void lookup(true)} />
      {onCreate && <Button size="sm" secondary label="Thêm mới" disabled={disabled || busy} onPress={() => onCreate(search)} />}
    </View>
    {!!error && <InlineError message={error} />}
    {missing ? <Text style={{ color: theme.muted }}>{onCreate ? 'Chưa có khách trên hệ thống. Kiểm tra thông tin hoặc bấm Thêm mới.' : 'Chưa tìm thấy khách hàng trong phạm vi tra cứu.'}</Text>
      : !matches.length && !!customerId && <View style={{ gap: 4 }}>
        <Text accessibilityLiveRegion="polite" style={{ color: theme.warning }}>Đã tìm thấy khách hàng #{customerId} · Thông tin đã tự động điền</Text>
        {matched?.id === customerId && <>
          <Text style={{ color: theme.muted, fontSize: 12 }}>{label}</Text>
          <Text style={{ color: theme.muted, fontSize: 12 }}>Cơ sở nguồn khách (hồ sơ): {matched.storeName || 'Chưa xác định'}</Text>
          <Text style={{ color: theme.muted, fontSize: 12 }}>Cơ sở ghi nhận doanh thu hợp đồng: {branchName || 'Chưa chọn'}</Text>
          <Text style={{ color: theme.muted, fontSize: 12 }}>Thuê lần đầu tại: {matched.firstRentalStoreName || 'Chưa có lịch sử thuê'}</Text>
        </>}
      </View>}
    {matches.length > 1 && <Text accessibilityLiveRegion="polite" style={{ color: theme.muted }}>Chọn đúng khách hàng trong các hồ sơ tìm thấy.</Text>}
    {matches.map(row => <Button key={row.id} size="sm" secondary label={`${row.details.name} · ${row.details.phone || row.details.id_card}`}
      onPress={() => select(row)} />)}
  </View>;
}
