import { useEffect, useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { Eye, FilePenLine, Plus, Printer, RotateCcw, Wallet } from 'lucide-react-native';
import type { MobileContractDetail, MobileDraftRelative } from '../../../shared/mobile-contract';
import type { MobileContractHistory, MobileHistoryCashflow } from '../../../shared/mobile-contract-history';
import type { MobilePaymentPurpose } from '../../../shared/mobile-finance';
import type { MobileLifecycleAction } from '../../../shared/mobile-contract-lifecycle';
import { CONTRACT_RENTAL_PERIOD_HEADERS, rentalDays } from '../../../shared/contract-rental-periods';
import { formatDate, formatDateTime } from '../../../shared/vietnam-format-date';
import { formatMoney as money } from '../../../shared/vietnam-format-money';
import { batteryStatusLabel, type BatteryContract } from '../../../shared/mobile-battery';
import { paymentMethodLabel, type PaymentMethod } from '../../../shared/payment-methods';
import { useContractOperation } from '@/hooks/use-contract-operation';
import { useSession } from '@/providers/session';
import { contextualStatusLabel } from '@/lib/catalogue-config';
import { useTheme } from '@/theme';
import { Button, Card, InlineError } from './ui';
import { ChoiceField } from './form-fields';
import { CollapsibleList } from './collapsible-list';
import { FileExportButton } from './file-export-button';

const show = (value: string | number | null | undefined) => value == null || value === '' ? '—' : String(value);
const currency = (value?: number | null) => value == null ? '—' : money(value);
const date = (value?: string | null) => value ? formatDate(value) : '—';
const time = (value?: string | null) => value ? formatDateTime(value) : '—';
const startAligned = { alignItems: 'flex-start' as const, gap: 6 };
const actions = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 6 };

function Heading({ title }: { title: string }) {
  const theme = useTheme();
  return <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 15, fontWeight: '700' }}>{title}</Text>;
}

function DetailText({ value, strong = false }: { value: string; strong?: boolean }) {
  const theme = useTheme();
  return <Text style={{ color: strong ? theme.text : theme.muted, fontSize: 13, lineHeight: 19, fontWeight: strong ? '700' : '400' }}>{value}</Text>;
}

function DetailFields({ rows, wide = [] }: { rows: [string, string, string?][]; wide?: string[] }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 9 }}>
    {rows.map(([label, value, note], index) => <View key={`${label}:${index}`} style={{ width: wide.includes(label) ? '100%' : '50%', paddingRight: 10, gap: 2 }}>
      <DetailText value={label} />
      <DetailText strong value={value} />
      {!!note && <DetailText value={note} />}
    </View>)}
  </View>;
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  const theme = useTheme();
  return <View style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.border }}>
    <Heading title={title} />
    {children}
  </View>;
}

function relativeText(person?: MobileDraftRelative) {
  return person ? `${person.name}${person.relationship ? ` (${person.relationship})` : ''}${person.phone ? `: ${person.phone}` : ''}` : '';
}

export function ContractCustomerPanel({ detail }: { detail: MobileContractDetail }) {
  const { customer } = detail;
  return <Card style={{ gap: 10 }}>
    <Heading title={"Thông tin khách hàng (Bên B)"} />
    <DetailFields rows={[
      ['Cửa hàng xe', show(detail.vehicleStoreName)], ['Cơ sở nguồn khách / doanh thu', show(detail.storeName)],
      ['Đại diện ủy quyền Bên A (Nhân viên làm hợp đồng)', show(detail.staffName)],
      ['Tên khách hàng', show(customer.name)], ['SĐT', show(customer.phone)], ['Số CMTND/CCCD', show(customer.idCard)],
      ['Ngày cấp CCCD', date(customer.idCardIssuedOn)], ['Nơi cấp CCCD', show(customer.idCardIssuedBy)],
      ['Số giấy phép lái xe', show(customer.driverLicenseNumber)], ['Ngày cấp GPLX', date(customer.driverLicenseIssuedOn)],
      ['Nơi ở hiện tại', show(customer.address)], ['Người thân 1', show(relativeText(customer.relatives[0]))],
      ['Người thân 2', show(relativeText(customer.relatives[1]))],
    ]} />
  </Card>;
}

export function ContractSigningPanel({ detail, photos }: { detail: MobileContractDetail; photos: ReactNode }) {
  const collateral = 'Tài sản thế chấp / Đặt cọc tài sản';
  return <Card style={{ gap: 10 }}>
    <Heading title="Ký kết & Ghi chú" />
    <DetailFields wide={[collateral, 'Ghi chú hợp đồng', 'Cảnh báo']} rows={[
      [collateral, show(detail.collateralDescription)],
      ['Người ký Bên A (Himoto)', show(detail.staffName)],
      ['Người ký Bên B (Khách thuê)', show(detail.customer.name)],
      ['Ghi chú hợp đồng', show(detail.notes)],
      ['Cảnh báo', show(detail.customer.customerNote)],
    ]} />
    {photos}
  </Card>;
}

export function ContractLifecyclePanel({ id, status, detail, canPay }: {
  id: string; status: string; detail?: MobileContractDetail; canPay: boolean;
}) {
  const { api, session } = useSession();
  const query = useQuery({
    queryKey: ['contract-detail-lifecycle', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id],
    queryFn: ({ signal }) => api!.contractLifecycle(id, signal), enabled: !!api && status !== 'draft', retry: false,
  });
  const context = query.data;
  const forReview = (value: number | null) => value === null ? 'Cần đối chiếu' : money(value);
  const hasReconciled = context?.items.some(item => item.reconciled);
  const rentalType = context?.rentalType || detail?.rentalType;
  const typeName = context?.contractTypeName || detail?.contractTypeName || (rentalType
    ? ({ daily: 'Thuê theo ngày', monthly: 'Thuê theo tháng', ownership: 'Thuê sở hữu', ownership_cd: 'Thuê sở hữu' }[rentalType] || rentalType)
    : context?.ownership ? 'Thuê sở hữu' : 'Thuê xe');
  const actionButton = (action: MobileLifecycleAction) => {
    const row = context?.actions.find(item => item.action === action);
    return row && <Button key={action} size="sm" label={row.label} secondary={action !== 'close_bad_debt' && action !== 'resume'}
      disabled={action !== 'close_bad_debt' && !row.enabled}
      onPress={() => router.push({ pathname: '/contract-lifecycle/[id]', params: { id, action } })} />;
  };
  return <Card style={{ gap: 10 }}>
    <Heading title={"Nợ xấu / bảo lưu"} />
    {status === 'draft' ? <>
      <DetailText value={"Hợp đồng này đang Lưu nháp, chưa thể bảo lưu hoặc xử lý nợ xấu."} />
      <DetailText value={"Để bảo lưu, chọn hợp đồng thuê sở hữu đã phát hành ở trạng thái Đang thuê hoặc Quá hạn. Mở Xem chi tiết → Nợ xấu / bảo lưu → Bảo lưu hợp đồng."} />
    </> : query.isPending && !context ? <DetailText value={"Đang đối chiếu xe, công nợ và tiền cọc…"} /> : context && <>
      <DetailText strong value={`${contextualStatusLabel('contracts', context.status === 'renting' && context.overdue ? 'overdue' : context.status)} · ${typeName}`} />
      <DetailFields rows={[
        ['Trả / thu hồi xe', hasReconciled ? `Đã đóng ${context.returnedCount}/${context.items.length} lượt xe; có lượt gỡ giữ chờ đối chiếu ngày thu hồi`
          : context.allReturned ? 'Đã trả tất cả xe' : `Đã trả ${context.returnedCount}/${context.items.length} lượt xe`],
        context.completedFromHold
          ? ['Hoàn thành sau bảo lưu', 'Đã đóng hợp đồng', 'Dừng theo dõi công nợ và hủy các kỳ chưa phát sinh. Tiền đã thu/hoàn, cọc và lịch sử được giữ nguyên.']
          : ['Tất toán', context.settled ? 'Đã xác nhận tất toán' : 'Chưa tất toán', context.settlementNote],
        ...(context.completedFromHold ? [['Tổn thất công nợ', forReview(context.waivedAmount ?? 0), 'Khoản đã phát sinh không thu hồi; không tính vào doanh thu đã thu và không tạo phiếu chi.'] as [string, string, string]] : []),
        ['Tiền thuê / phí còn phải đối chiếu', forReview(context.remaining)],
        ['Cọc còn giữ / tiền thu dư', `${forReview(context.depositHeld)} / ${forReview(context.overpayment)}`],
      ]} />
      {context.status === 'bad_debt' && <DetailText value={"Sau khi trả/thu hồi tất cả xe, chỉ quản trị viên được đóng hợp đồng; khoản chưa thanh toán tiếp tục được theo dõi trong Công nợ. Xe thu hồi xong được cho thuê lại khi Lưu kho và không có hợp đồng khác giữ."} />}
      {!!context.badDebtClosedAt && <DetailText value={`Đã đóng hợp đồng nợ xấu. Công nợ còn lại: ${forReview(context.remaining)}; tiếp tục thu hồi theo thực tế. Tiền cọc và lịch sử thu/chi được giữ nguyên.`} />}
      {context.status === 'reserved' && <>
        <DetailText value={`Đang bảo lưu từ ${time(context.heldAt)} đến ${context.holdUntil ? time(context.holdUntil) : 'chưa nhập'}. Không phát sinh tiền thuê hoặc phí quá hạn trong bảo lưu; tiền đã phát sinh trước đó và cọc giữ nguyên.`} />
        {context.holdExpired && <DetailText strong value={"Hết hạn bảo lưu. Hợp đồng vẫn ở Bảo lưu, chờ nhân viên xác nhận tiếp tục thuê hoặc hoàn thành."} />}
        {!context.holdUntil && <DetailText value={"Hồ sơ cũ chưa có ngày kết thúc bảo lưu. Có thể chọn Tiếp tục thuê và nhập hạn trả mới."} />}
      </>}
      {context.ownership && ['renting', 'overdue', 'wait_payment'].includes(context.status) && <DetailText value={"Có thể bảo lưu hợp đồng thuê sở hữu, kể cả hợp đồng quá hạn. Nhập ngày bắt đầu và kết thúc; hết bảo lưu chỉ báo đỏ, chờ nhân viên xử lý."} />}
      {hasReconciled && <DetailText value={"Hồ sơ cũ có xe đã gỡ giữ khi đối chiếu kho, chưa xác định ngày thu hồi thực tế. Bảo lưu giữ nguyên mốc cũ và kho xe hiện tại; không thu hồi xe lần nữa hoặc tự điều chỉnh tiền thuê, tiền đã thu và cọc. Chọn Tiếp tục thuê để bàn giao xe khi khách quay lại."} />}
      <View style={actions}>
        {actionButton('mark_bad_debt')}
        {session?.user.permissions.includes('contracts.return') && (context.status === 'bad_debt' || context.status === 'completed' && !!context.badDebtClosedAt) && !context.allReturned &&
          <Button size="sm" secondary label="Thu hồi xe nợ xấu" onPress={() => router.push({ pathname: '/recovery-editor/[id]', params: { id } })} />}
        {actionButton('close_bad_debt')}
        {actionButton('settle')}
        {canPay && ['bad_debt', 'reserved'].includes(context.status) && <Button size="sm" secondary label="Thanh toán / xử lý cọc"
          onPress={() => router.push({ pathname: '/payment/[id]', params: { id, purpose: Number(context.remaining) > 0 ? 'debt' : context.depositHeld > 0 ? 'deposit_refund' : 'extra' } })} />}
        {actionButton('hold')}
        {actionButton('update_hold')}
        {actionButton('resume')}
        {actionButton('complete_hold')}
        <Button size="sm" secondary label="Làm mới tình trạng" loading={query.isFetching} onPress={() => void query.refetch()} />
      </View>
      <Heading title={"Tình trạng từng xe"} />
      {context.items.map(item => <DetailText key={item.id} value={`${item.license || item.name} · ${item.reconciled
        ? 'Đã gỡ giữ xe; chưa có ngày thu hồi thực tế' : item.completedAt ? `Đã trả/thu hồi ${time(item.completedAt)}` : 'Chưa trả xe'}`} />)}
      <Heading title={"Lịch sử trạng thái"} />
      {context.events.length > 0 ? context.events.map((event, index) => <View key={`${event.recordedAt}:${index}`} style={{ gap: 2 }}>
        <DetailText value={`${time(event.at)} · ${event.actorName || `#${event.actorId}`} · ${event.action === 'closed' ? 'Đóng hợp đồng' : event.label}`} />
        {!!event.note && <DetailText value={event.note} />}
      </View>) : <DetailText value={"Chưa có thao tác trạng thái mới."} />}
    </>}
    {query.isError && <View style={startAligned}><InlineError message={query.error.message} />
      <Button size="sm" secondary label="Thử lại" onPress={() => void query.refetch()} /></View>}
  </Card>;
}

function CostVouchers({ rows }: { rows: MobileHistoryCashflow[] }) {
  const theme = useTheme();
  return <View style={{ gap: 8 }}>
    {(['income', 'expense'] as const).map(type => {
      const vouchers = rows.filter(row => row.type === type);
      const total = vouchers.reduce((sum, row) => sum + (row.status === 'Đã duyệt' ? row.amount ?? 0 : 0), 0);
      const title = type === 'income' ? 'Phiếu thu' : 'Phiếu chi';
      const sign = type === 'income' ? '+' : '−';
      const color = type === 'income' ? theme.warning : theme.danger;
      return <View key={type} style={{ borderWidth: 1, borderColor: theme.border, borderTopWidth: 2, borderTopColor: color, borderRadius: 6 }}>
        <View style={{ padding: 8, flexDirection: 'row', justifyContent: 'space-between' }}>
          <Heading title={`${title} (${vouchers.length})`} />
          <Text style={{ color, fontWeight: '700' }}>{sign}{money(total)}</Text>
        </View>
        {vouchers.length > 0 ? vouchers.map(row => <View key={row.id} style={{ padding: 8, gap: 2, borderTopWidth: 1, borderTopColor: theme.border }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 4 }}>
            <DetailText value={`#${row.id} · ${time(row.at)}`} />
            <Text style={{ color, fontWeight: '700' }}>{sign}{currency(row.amount)}</Text>
          </View>
          <DetailText strong value={row.reason} />
          {!!row.note && <DetailText value={row.note} />}
          <DetailText value={`${row.method} · ${row.account}`} />
          <DetailText value={`${row.actor} · ${row.status}`} />
        </View>) : <View style={{ padding: 8, borderTopWidth: 1, borderTopColor: theme.border }}><DetailText value={`Chưa có ${title.toLocaleLowerCase('vi')}.`} /></View>}
      </View>;
    })}
  </View>;
}

const CHANGE_LABELS: Record<string, string> = {
  created: 'Tạo hợp đồng', renewal: 'Gia hạn', extra: 'Thu thêm', swap: 'Đổi xe', return: 'Trả xe',
  reservation_release: 'Gỡ giữ xe', lifecycle: 'Nợ xấu / bảo lưu', edit: 'Sửa hợp đồng',
};

function useDetailHistory(id: string, tab: MobileContractHistory['tab'], enabled = true) {
  const { api, session } = useSession();
  return useQuery({
    queryKey: ['contract-history', 'detail', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id, tab],
    enabled: !!api && enabled,
    staleTime: 15_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const load = (page: number) => api!.contractHistory(id, new URLSearchParams({ tab, page: String(page) }), signal);
      const first = await load(1);
      const changes = [...first.changes];
      const cashflow = [...first.cashflow];
      for (let page = 2; page <= first.pages; page++) {
        const next = await load(page);
        if (next.page !== page || next.tab !== tab || next.total !== first.total) {
          throw Error('Lịch sử vừa thay đổi. Bấm Làm mới để tải lại.');
        }
        changes.push(...next.changes);
        cashflow.push(...next.cashflow);
      }
      if (first.page !== 1 || first.tab !== tab ||
        new Set(changes.map(change => change.id)).size + new Set(cashflow.map(voucher => voucher.id)).size !== first.total) {
        throw Error('Lịch sử vừa thay đổi. Bấm Làm mới để tải lại.');
      }
      return { ...first, changes, cashflow };
    },
  });
}

function HistoryState({ query, empty, message }: {
  query: ReturnType<typeof useDetailHistory>; empty: boolean; message: string;
}) {
  if (query.isError) return <InlineError message={query.error.message} />;
  if (query.isPending) return <DetailText value="Đang tải lịch sử…" />;
  return empty ? <DetailText value={message} /> : null;
}

export function ContractChangesPanel({ id, detail }: { id: string; detail?: MobileContractDetail }) {
  const theme = useTheme();
  const [expanded, setExpanded] = useState('');
  const history = useDetailHistory(id, 'changes');
  const payments = useDetailHistory(id, 'cashflow', !!expanded);
  const changes = history.data?.changes ?? [];
  const versionTimes = changes.filter(change => change.kind === 'created' || change.version)
    .map(change => Date.parse(change.at)).sort((a, b) => a - b);
  return <Card style={{ gap: 10 }}>
    <Heading title="Danh sách chỉnh sửa hợp đồng" />
    <View style={startAligned}>
      <DetailText value="Ghi nhận tạo hợp đồng, gia hạn, thu thêm, đổi xe và trả xe." />
      <Button size="sm" secondary label="Làm mới" icon={<RotateCcw size={14} color={theme.text} />}
        loading={history.isFetching || !!expanded && payments.isFetching} onPress={() => {
          void history.refetch();
          if (expanded) void payments.refetch();
        }} />
    </View>
    <HistoryState query={history} empty={!changes.length} message="Chưa có lần chỉnh sửa nào." />
    {changes.map(change => {
      const printable = change.kind === 'created' || change.kind === 'swap' || !!change.version;
      const open = expanded === change.id;
      const cutoff = versionTimes.find(at => at > Date.parse(change.at)) ?? Infinity;
      const receipts = open ? payments.data?.cashflow.filter(row => Date.parse(row.at) < cutoff) ?? [] : [];
      const due = change.version?.return_at || detail?.endDate;
      return <View key={change.id} style={{ gap: 6, paddingTop: 9, borderTopWidth: 1, borderTopColor: theme.border }}>
        <Text style={{ color: theme.muted, fontSize: 12, alignSelf: 'flex-start', backgroundColor: theme.background, borderRadius: 4, paddingHorizontal: 6 }}>{CHANGE_LABELS[change.kind] || change.kind}</Text>
        <DetailText strong value={change.title + (change.amount ? ` · ${change.amount < 0 ? '−' : ''}${money(Math.abs(change.amount))}` : '')} />
        {!!change.detail && <DetailText value={change.detail} />}
        <DetailText value={`${time(change.at)} · ${change.actor}`} />
        {printable && <View style={actions}>
          {change.kind !== 'swap' && <Button size="sm" secondary label={open ? 'Ẩn' : 'Xem'}
            icon={<Eye size={14} color={theme.text} />}
            onPress={() => setExpanded(open ? '' : change.id)} />}
          <Button size="sm" secondary label="In" icon={<Printer size={14} color={theme.text} />}
            onPress={() => change.version
              ? router.push({ pathname: '/print/[kind]/[id]', params: { kind: 'contracts', id, version: change.id } })
              : router.push({ pathname: '/contract-edit/[id]', params: { id, mode: 'print' } })} />
        </View>}
        {open && <View style={{ backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border, borderRadius: 6, padding: 8, gap: 8 }}>
          <DetailFields rows={[
            ['Phiên bản', change.version?.label || 'Hợp đồng hiện tại'],
            ['Thuê lúc', time(detail?.startDate)],
            ['Hẹn trả', time(due)],
            ['Tiền thuê', currency(change.version ? change.version.total : detail?.totalAmount)],
            ['Số ngày thuê', rentalDays(detail?.startDate, due)],
            ['Xe', show(detail?.vehicles.map(vehicle => vehicle.license || vehicle.name).filter(Boolean).join(', '))],
          ]} />
          <Heading title="Lịch sử thanh toán đến thời điểm này" />
          <HistoryState query={payments} empty={!receipts.length} message="Chưa có phiếu thu / chi." />
          {receipts.length > 0 && <CostVouchers rows={receipts} />}
        </View>}
      </View>;
    })}
  </Card>;
}

export function ContractCashflowPanel({ id, status, canPay, remaining, depositHeld }: {
  id: string; status: string; canPay: boolean; remaining: number | null; depositHeld: number | null;
}) {
  const theme = useTheme();
  const query = useDetailHistory(id, 'cashflow');
  const rows = query.data?.cashflow ?? [];
  const deposit = query.data?.receipts.deposit_held ?? depositHeld;
  const approved = rows.filter(row => row.status === 'Đã duyệt');
  const income = approved.filter(row => row.type === 'income').reduce((sum, row) => sum + (row.amount ?? 0), 0);
  const expense = approved.filter(row => row.type === 'expense').reduce((sum, row) => sum + (row.amount ?? 0), 0);
  const payment = (purpose: MobilePaymentPurpose) => router.push({ pathname: '/payment/[id]', params: { id, purpose, cashbook: '1' } });
  const wallet = <Wallet size={14} color={theme.text} />;
  return <Card style={{ gap: 10 }}>
    <Heading title="Lịch sử thu chi" />
    <DetailText value="Tất cả phiếu thu / chi gắn với hợp đồng trong Sổ quỹ / Sổ két. Nút điền sổ quỹ mở phiếu đã gắn hợp đồng, nghiệp vụ và số tiền theo cấu trúc." />
    <View style={actions}>
      {status !== 'cancelled' && <Button size="sm" secondary label="QR thu tiền" icon={wallet}
        onPress={() => router.push({ pathname: '/contract-qr/[id]', params: { id } })} />}
      {canPay && <Button size="sm" label="Điền phiếu thu" icon={<Plus size={14} color={theme.primaryText} />}
        onPress={() => payment(remaining != null && remaining > 0 ? 'debt' : 'extra')} />}
      <Button size="sm" secondary label="Làm mới" icon={<RotateCcw size={14} color={theme.text} />} loading={query.isFetching}
        onPress={() => void query.refetch()} />
      {canPay && <>
        <Button size="sm" secondary icon={wallet} label={`Thu công nợ${remaining != null && remaining > 0 ? ` (${money(remaining)})` : ''}`}
          disabled={remaining === 0} onPress={() => payment('debt')} />
        {['renting', 'overdue', 'wait_payment'].includes(status) && <Button size="sm" secondary icon={wallet} label="Thu gia hạn" onPress={() => payment('renewal')} />}
        <Button size="sm" secondary icon={wallet} label="Thu thêm" onPress={() => payment('extra')} />
        <Button size="sm" secondary icon={wallet} label={`Trả cọc${deposit != null && deposit > 0 ? ` (${money(deposit)})` : ''}`}
          disabled={deposit == null || deposit <= 0} onPress={() => payment('deposit_refund')} />
      </>}
    </View>
    {rows.length > 0 && <View style={{ backgroundColor: theme.background, borderWidth: 1, borderColor: theme.border, borderRadius: 6, padding: 8 }}>
      <DetailFields rows={[[ 'Tổng thu (đã duyệt)', money(income) ], [ 'Tổng chi (đã duyệt)', money(expense) ], [ 'Chênh lệch', money(income - expense) ]]} />
    </View>}
    <HistoryState query={query} empty={!rows.length} message="Chưa có phiếu thu / chi nào cho hợp đồng này." />
    {rows.length > 0 && <CostVouchers rows={rows} />}
  </Card>;
}

export function ContractCostsPanel({ id, detail, canEditRentalTerms, photos }: {
  id: string; detail: MobileContractDetail; canEditRentalTerms: boolean; photos: ReactNode;
}) {
  const { api, session } = useSession();
  const theme = useTheme();
  const query = useQuery({
    queryKey: ['contract-detail', session?.user.id, id, 'costs', api?.origin, session?.user.storeId, session?.user.allStores],
    queryFn: ({ signal }) => api!.contractDetail(id, signal, true), enabled: !!api && detail.status !== 'draft', retry: false,
  });
  const current = query.data ?? detail;
  const { receipts, rentalPeriods = [], costCashflow = [], startDate, endDate, paymentMismatch } = current;
  const issued = current.status !== 'draft';
  return <Card style={{ gap: 10 }}>
    <Heading title={"Chi phí"} />
    {issued && <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}><DetailText value={"Đối chiếu toàn bộ tiền đã thu của khách theo hợp đồng này."} /></View>
        <Button size="sm" secondary label="Làm mới" icon={<RotateCcw size={14} color={theme.text} />} loading={query.isFetching} onPress={() => void query.refetch()} />
      </View>
      {query.isPending && <DetailText value={"Đang tải lịch sử…"} />}
      {query.isError && <InlineError message={query.error.message} />}
      {!query.isError && receipts && <DetailSection title="Thu chi theo phiếu của hợp đồng">
        {receipts.receiptCount !== undefined && <DetailText value={`${receipts.receiptCount} phiếu thu đã duyệt · Bao gồm phiếu cũ và các lần gia hạn. Tiền cọc được tách riêng bên dưới.`} />}
        <DetailFields rows={[
          ['Tổng tiền đã thu (gồm cọc)', money(receipts.received)], ['Đã thu thuê / phí', money(receipts.rentalReceived)],
          ['Đã thu gia hạn', money(receipts.renewalReceived)], ['Đã thu cọc', money(receipts.depositReceived)],
          ['Khoản thu khác', money(receipts.otherReceived)], ['Tổng đã chi / hoàn', money(receipts.spent)],
          ['Đã hoàn cọc', money(receipts.depositRefunded)], ['Cọc đang giữ', money(receipts.depositHeld)],
          ['Đã hoàn tiền thuê', money(receipts.rentalRefunded)], ['Thu trừ chi / hoàn', money(receipts.net)],
        ]} />
      </DetailSection>}
      {!query.isError && paymentMismatch && <InlineError message={`Số thu thuê / phí theo phiếu (sau hoàn tiền thuê) là ${currency(current.receiptsPaid)}, khác số tổng hợp ${currency(current.paidAmount)} đang lưu trên hợp đồng. Cần đối chiếu trước khi quyết toán.`} />}
    </>}
    <DetailSection title="Thời gian thuê">
      <DetailFields rows={[
        ['Thuê lúc', time(startDate)], ['Hẹn trả', time(endDate)], ['Số ngày thuê', rentalDays(startDate, endDate)],
      ]} />
      {rentalPeriods.length > 0 && api && <>
        <View style={startAligned}><FileExportButton label="Tải Excel theo bộ lọc" disabled={query.isFetching} load={signal =>
          api.exportWorkbook({ filename: `himoto-thoi-gian-thue-${id}`, headers: [...CONTRACT_RENTAL_PERIOD_HEADERS], rows: rentalPeriods }, signal)} /></View>
        {rentalPeriods.map(([vehicle, start, end, days, status], index) => <View key={`${vehicle}:${index}`} style={{ gap: 5, padding: 8, borderWidth: 1, borderColor: theme.border, borderRadius: 6 }}>
          <DetailText strong value={`${vehicle} · ${days} · ${status}`} />
          <DetailFields rows={[
            ['Thuê lúc', start], ['Hẹn trả / Đã trả', end], ['Số ngày thuê', days],
          ]} />
        </View>)}
      </>}
    </DetailSection>
    <DetailSection title="Tiền cọc (tách riêng, không trừ vào tiền thuê)">
      <DetailFields rows={[
        ['Số tiền đặt cọc', currency(current.depositAmount)], ['Hình thức đặt cọc', show(current.depositPaymentMethod)],
        ['Cọc đã thu', currency(current.depositPaid)], ['Đã trả cọc', currency(current.depositRefunded)], ['Cọc đang giữ', currency(current.depositHeld)],
      ]} />
    </DetailSection>
    <DetailSection title="Phí thuê xe">
      {(current.canEditRentalTerms ?? canEditRentalTerms) && <View style={startAligned}>
        <Button size="sm" secondary label="Sửa giá thuê" icon={<FilePenLine color={theme.text} size={14} />}
          onPress={() => router.push({ pathname: '/rental-terms/[id]', params: { id } })} />
      </View>}
      <DetailFields rows={[
        ['Gói thuê', show(current.packageName)], ['Đơn giá áp dụng', currency(current.unitPrice)],
        [paymentMismatch ? 'Tiền hợp đồng đang lưu' : 'Tổng phí thuê xe', currency(current.rentalFee ?? current.totalAmount)],
        ['Phát sinh trả xe (+ trễ / − trả sớm)', currency(current.returnAdjustmentAmount)],
        [paymentMismatch ? 'Đã thu theo số tổng hợp hợp đồng' : 'Đã thu tiền thuê', currency(current.paidAmount)],
        [paymentMismatch ? 'Còn thiếu tiền thuê (cần đối chiếu)' : 'Còn thiếu tiền thuê', current.totalAmount == null || current.paidAmount == null || paymentMismatch ? '—' : money(Math.max(current.totalAmount - current.paidAmount, 0))],
        ['Hình thức thanh toán', show(current.paymentMethod)],
      ]} />
    </DetailSection>
    {current.hasBillingPlan && <DetailSection title="Lịch đóng tiền thuê sở hữu">
      <DetailFields rows={[
        ['Tiền thuê theo lịch (cọc riêng)', currency(current.billingExpectedTotal)], ['Đã đóng đủ kỳ', `${show(current.billingPaidPeriods)} / ${show(current.billingPeriodCount)}`],
        ['Ngày hẹn cần đóng tiếp theo', current.billingNextDueAt ? time(current.billingNextDueAt) : 'Không còn khoản đến hẹn'],
        ['Tiền đến hạn còn thiếu', currency(current.billingDueAmount)],
      ]} />
    </DetailSection>}
    {current.extraCharges.length > 0 && <DetailSection title="Phí khác trong hợp đồng (đã tính trong tổng phí)">
      <DetailFields rows={current.extraCharges.filter(item => Number(item.amount) > 0).map(item => [item.name,
        item.method ? `${money(Number(item.amount))} · ${paymentMethodLabel(item.method as PaymentMethod)}` : money(Number(item.amount))])} />
    </DetailSection>}
    {issued && <DetailSection title="Chi tiết từng phiếu thu / chi">
      {query.isPending ? <DetailText value={"Đang tải lịch sử…"} /> : !query.isError && (costCashflow.length > 0
        ? <CostVouchers rows={costCashflow} /> : <DetailText value={"Chưa có phiếu thu / chi nào cho hợp đồng này."} />)}
    </DetailSection>}
    {photos}
  </Card>;
}

function BatterySwapSummary({ id }: { id: string }) {
  const write = useContractOperation(id, 'battery_swap');
  const [selected, setSelected] = useState('');
  const data = write.query.data?.action === 'battery_swap' ? write.query.data : null;
  const item = data?.items.find(row => String(row.id) === selected) ?? data?.items[0];
  const receiptId = write.receipt?.revision;
  useEffect(() => {
    if (!receiptId) return;
    router.push({ pathname: '/contract-operation/[action]/[id]', params: { id, action: 'battery_swap', swapId: receiptId } });
  }, [id, receiptId]);
  return <View style={{ gap: 8 }}>
    <Heading title={"Đổi pin theo hợp đồng xe"} />
    <CollapsibleList collapse count={2} title="Quy trình đổi pin" summary="">
      <DetailText value={"Ảnh biển số xe, ảnh phần trăm pin lúc nhận và video pin cửa hàng đã đổi cho khách."} />
      <DetailText value={"Đối chiếu pin giao / nhận. Pin xe dưới 20% phát sinh phí 100.000 đ mỗi lượt; chỉ ghi phiếu thu khi đã thực nhận."} />
    </CollapsibleList>
    {!!(write.error || write.query.error || write.pending.error) && <View style={startAligned}>
      <InlineError message={write.error || write.query.error?.message || write.pending.error?.message || 'Không tải được lượt đổi pin.'} />
      {write.query.isError && <Button size="sm" secondary label="Thử lại" onPress={() => void write.query.refetch()} />}
      {write.pending.isError && <Button size="sm" secondary label="Đối chiếu lại mã lần trước" onPress={() => void write.pending.refetch()} />}
    </View>}
    {!!write.pending.data && <View style={startAligned}><Button size="sm" secondary label="Đối chiếu với máy chủ" loading={write.busy} onPress={() => void write.resolve()} /></View>}
    {!!write.notice && <DetailText value={write.notice} />}
    {write.query.isPending && <DetailText value={"Đang tải lượt đổi pin…"} />}
    {data && <>
      {item && data.can_write && <View style={{ gap: 6 }}>
        <ChoiceField label="Xe cần đổi pin" value={String(item.id)} onChange={setSelected}
          disabled={write.locked} choices={data.items.map(row => ({ value: String(row.id), label: `${row.license} · ${row.name}` }))} />
        <View style={startAligned}><Button size="sm" secondary label="Ghi nhận lượt đổi pin" loading={write.busy} disabled={write.locked}
          onPress={() => void write.save({ action: 'prepare', item_id: item.id })} /></View>
      </View>}
      {!data.items.length && <DetailText value={"Chỉ đổi pin cho xe điện hoặc xe đang có hợp đồng pin liên kết, trong thời gian đang thuê."} />}
      {data.swaps.map(row => <View key={row.id} style={startAligned}>
        <DetailText value={`Lượt #${row.id} · ${row.status === 'confirmed' ? `${row.battery_percent}% · phí ${money(row.fee)} · ${time(row.confirmed_at)}` : 'Chưa xác nhận'}`} />
        {row.status === 'draft' && data.can_write && <Button size="sm" secondary label="Tiếp tục lượt đổi pin" disabled={write.busy}
          onPress={() => router.push({ pathname: '/contract-operation/[action]/[id]', params: { id, action: 'battery_swap', swapId: String(row.id) } })} />}
      </View>)}
    </>}
  </View>;
}

export function ContractBatteryPanel({ id, draft, canCreate }: { id: string; draft: boolean; canCreate: boolean }) {
  const { api, session } = useSession();
  const list = useQuery({
    queryKey: ['batteries', 'contract-detail', api?.origin, session?.user.id, session?.user.storeId, session?.user.allStores, id],
    enabled: !!api && !draft, retry: false,
    queryFn: async ({ signal }) => {
      const rows: BatteryContract[] = [];
      for (let page = 1, pages = 1; page <= pages; page++) {
        const result = await api!.batteries(new URLSearchParams({ vehicle_contract_id: id, page: String(page) }).toString(), signal);
        if (result.page !== page || result.rows.some(row => String(row.vehicle_contract_id) !== id)) throw Error('Danh sách pin / sạc liên kết không hợp lệ.');
        pages = result.pages;
        rows.push(...result.rows);
      }
      return rows;
    },
  });
  return <Card style={{ gap: 10 }}>
    <Heading title={"Hợp đồng pin / sạc liên kết"} />
    {draft ? <DetailText value={"Phát hành hợp đồng xe trước khi liên kết hợp đồng pin / sạc."} /> : <>
      <BatterySwapSummary id={id} />
      {list.isPending ? <DetailText value={"Đang tải hợp đồng pin / sạc…"} /> : list.isError ? <View style={startAligned}>
        <InlineError message={list.error.message} /><Button size="sm" secondary label="Thử lại" onPress={() => void list.refetch()} />
      </View> : list.data.length > 0 ? list.data.map(row => <View key={row.id} style={{ gap: 2 }}>
        <DetailText value={`${row.code} · ${batteryStatusLabel(row.status)}`} />
        <DetailText strong value={`${row.battery_name} · ${row.vehicle_license || 'Chưa ghi biển số'}`} />
      </View>) : <DetailText value={"Chưa có hợp đồng thuê pin / sạc liên kết."} />}
      <View style={actions}>
        {canCreate && <Button size="sm" secondary label="Thêm hợp đồng thuê pin / sạc"
          onPress={() => router.push({ pathname: '/battery-editor/[id]', params: { id: 'new', source: id } })} />}
        <Button size="sm" secondary label="Mở danh sách pin / sạc liên kết" onPress={() => router.push({ pathname: '/battery-contracts', params: { source: id } })} />
      </View>
    </>}
  </Card>;
}
