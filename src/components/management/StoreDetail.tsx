'use client';

import { ReactNode, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft, ChevronRight, FileSearch, LoaderCircle, RotateCcw, Search, X } from 'lucide-react';
import { Dialog } from './Dialog';
import { Cell } from './DataTable';
import { FilteredExcelButton } from './FilteredExcelButton';
import { managementExportRows } from '@/lib/management/management-export';
import { useManagement } from './ManagementProvider';
import { useManagementTable } from './useManagementTable';
import { CashbookAccounts } from './CashbookAccounts';
import { CashbookTable } from './CashbookTable';
import { ContractSectionTabs } from '@/components/contracts/ContractSectionTabs';
import { MANAGEMENT_CONFIG, optionLabel, statusTone } from '@/lib/management/config';
import { EMPTY_QUERY, formatValue } from '@/lib/management/table-utils';
import { CASHBOOK_COLUMNS, cashbookCell, CashbookFilters, EMPTY_CASHBOOK_FILTERS } from '@/lib/management/cashbook';
import { CashbookAccount, CashbookListResult, CashbookPagination, DEFAULT_CASHBOOK_PAGINATION, loadCashbookAccounts, loadCashbookExport, loadCashbookPage } from '@/lib/management/cashbook-repository';
import { ManagementRow } from '@/lib/management/types';
import { formatMoney } from '@/lib/formatters';
import { MobileDetailsCard } from './MobileDetailsCard';
import { StoreWorkShifts } from './StoreWorkShifts';

const SECTIONS = [
  { id: 'shifts', label: 'Ca làm việc' },
  { id: 'details', label: 'Chi tiết' },
  { id: 'staff', label: 'Nhân sự' },
  { id: 'vehicles', label: 'Xe' },
  { id: 'customers', label: 'Khách hàng' },
  { id: 'contracts', label: 'Hợp đồng' },
  { id: 'cashbook', label: 'Sổ két' },
] as const;
type StoreSection = (typeof SECTIONS)[number]['id'];
type ListSection = 'staff' | 'vehicles' | 'customers' | 'contracts';
const LIST_SECTIONS: readonly ListSection[] = ['staff', 'vehicles', 'customers', 'contracts'];
const LIST_PATHS: Record<ListSection | 'cashbook', string> = { staff: '/staff', vehicles: '/vehicles', customers: '/customers', contracts: '/contracts', cashbook: '/cashbook' };
const CASHBOOK_SECTIONS = [{ id: 'accounts', label: 'TK' }, { id: 'vouchers', label: 'Thu chi' }] as const;
type CashbookSection = (typeof CASHBOOK_SECTIONS)[number]['id'];
const EMPTY_ROWS: ManagementRow[] = [];

function StoreRelatedList({ kind, storeId, onOpenList, onClose }: { kind: ListSection; storeId: number; onOpenList: () => void; onClose: () => void }) {
  const { dataset, resources } = useManagement();
  const config = MANAGEMENT_CONFIG[kind];
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const ownershipStores = useMemo(
    () => (dataset?.stores || []).filter(s => s.store_kind === 'ownership').map(s => Number(s.id)),
    [dataset?.stores],
  );
  const tableRevision = useMemo(() => ({ revision: resources[kind].revision }), [resources, kind]);
  const tableInput = useMemo(() => ({
    kind,
    page,
    size: pageSize,
    sort: kind === 'contracts' ? 'id' : 'code',
    direction: 'desc' as const,
    scope: kind === 'contracts' ? 'backfill' : '',
    store: String(storeId),
    query: { ...EMPTY_QUERY, search },
  }), [kind, page, storeId, search]);
  const table = useManagementTable(tableInput, true, tableRevision, ownershipStores);
  const loading = table.loading;
  const visible = table.data?.rows || EMPTY_ROWS;
  const total = table.data?.total ?? 0;
  const pages = Math.max(1, table.data?.pages ?? Math.ceil(total / pageSize));
  const columns = config.columns.filter(column => !column.hidden && column.key !== 'store_name');
  const statusCounts = useMemo(
    () => (table.data?.statusCounts || []).filter(([, count]) => count > 0),
    [table.data?.statusCounts],
  );
  const summary = table.data?.summary;

  return <>
    <div className="mg-contract-history-toolbar">
      <p>{loading || table.error ? `${config.title} của cơ sở đang xem.` : <><strong>{total}</strong> {config.singular}{statusCounts.length > 0 && ' · '}{statusCounts.map(([status, count]) => `${optionLabel(config, 'status', status)} ${count}`).join(' · ')}</>}</p>
      <div><FilteredExcelButton filename={`himoto-${kind}-co-so-${storeId}`} disabled={loading || Boolean(table.error) || !total} headers={columns.map(column=>column.label)} getRows={async()=>managementExportRows(config,columns,(await table.exportAll()).rows)}/><button type="button" className="mg-button" disabled={table.refreshing} onClick={() => table.refresh()}>
        {table.refreshing ? <LoaderCircle size={15} className="mg-spin" /> : <RotateCcw size={15} />}Làm mới</button></div>
    </div>
    {kind === 'contracts' && !loading && !table.error && !table.statisticsLoading && summary && <dl className="mg-payment-totals"><div><dt>Số hợp đồng</dt><dd>{summary.contractCount}</dd></div><div><dt>Tổng tiền hợp đồng</dt><dd>{summary.totalAmount === null ? '—' : formatMoney(summary.totalAmount)}</dd></div><div><dt>Còn phải thu{summary.badDebtAmount ? ' / Nợ xấu' : ''}</dt><dd>{summary.receivableAmount === null ? '—' : formatMoney(summary.receivableAmount)}{summary.badDebtAmount ? ` / ${formatMoney(summary.badDebtAmount)}` : ''}</dd></div></dl>}
    <label className="mg-search mg-store-detail-search"><Search size={17} /><span className="mg-sr-only">Tìm {config.title.toLowerCase()} của cơ sở</span>
      <input type="search" placeholder={config.searchPlaceholder} value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
      {search && <button type="button" aria-label="Xóa từ khóa" onClick={() => { setSearch(''); setPage(1); }}><X size={15} /></button>}</label>
    <div className="mg-mobile-records" aria-busy={loading}>
      {loading ? <p className="mg-contract-history-state" role="status">Đang tải {config.title.toLowerCase()}…</p>
        : table.error ? <div className="mg-table-state mg-table-error" role="alert"><p>{table.error}</p><button type="button" className="mg-button" onClick={() => table.refresh()}>Thử lại</button></div>
        : !visible.length ? <p>{search ? 'Không tìm thấy kết quả' : `Cơ sở chưa có ${config.singular}`}</p>
        : <ul className="mg-mobile-card-list">{visible.map(row => <MobileDetailsCard key={row.id} title={String(kind === 'contracts' ? row.customer_name || row.code : row.name)}
          summary={<><span>{String(row.license || row.phone || row.code || '—')}</span><span>{optionLabel(config, 'status', row.status)}</span></>}
          fields={columns.map(column => [column.label, kind === 'contracts' && column.key === 'code' ? <Link href={`/contracts?contract_id=${row.id}`} onClick={onClose}>{row.code || '—'}</Link> : <Cell row={row} column={column} config={config} />] as const)} />)}</ul>}
    </div>
    <div className="mg-table-scroll mg-store-detail-table mg-desktop-records" tabIndex={0} role="region" aria-label={`Bảng ${config.title.toLowerCase()} của cơ sở`}>
      <table className={`mg-table mg-table-${kind}`} aria-busy={loading}><caption className="mg-sr-only">{config.title} của cơ sở</caption>
        <thead><tr><th scope="col" className="mg-index">STT</th>{columns.map(column => <th key={column.key} scope="col" data-column={column.key} data-format={column.format} className={column.align === 'right' ? 'mg-align-right' : ''}>{column.label}</th>)}</tr></thead>
        <tbody>{loading ? <tr><td colSpan={columns.length + 1}><div className="mg-table-state" role="status"><LoaderCircle size={25} className="mg-spin" /><strong>Đang tải {config.title.toLowerCase()}…</strong></div></td></tr>
          : table.error ? <tr><td colSpan={columns.length + 1}><div className="mg-table-state mg-table-error" role="alert"><FileSearch size={28} /><strong>Không tải được {config.title.toLowerCase()}</strong><p>{table.error}</p><button type="button" className="mg-button" onClick={() => table.refresh()}><RotateCcw size={15} />Thử lại</button></div></td></tr>
          : !visible.length ? <tr><td colSpan={columns.length + 1}><div className="mg-table-state"><FileSearch size={28} /><strong>{search ? 'Không tìm thấy kết quả' : `Cơ sở chưa có ${config.singular}`}</strong></div></td></tr>
          : visible.map((row, index) => <tr key={row.id}><td className="mg-index">{(page - 1) * pageSize + index + 1}</td>{columns.map(column => <td key={column.key} data-column={column.key} data-format={column.format} className={column.align === 'right' ? 'mg-align-right' : ''}>
            {kind === 'contracts' && column.key === 'code' ? <Link className="mg-cashbook-contract-link" href={`/contracts?contract_id=${row.id}`} onClick={onClose}>{row.code || '—'}</Link> : <Cell row={row} column={column} config={config} />}</td>)}</tr>)}</tbody>
      </table>
    </div>
    {pages > 1 && <div className="mg-pagination">
      <button type="button" className="mg-button" disabled={page <= 1 || table.refreshing} onClick={() => setPage(p => Math.max(1, p - 1))}><ChevronLeft size={15} />Trước</button>
      <span>Trang {page} / {pages}</span>
      <button type="button" className="mg-button" disabled={page >= pages || table.refreshing} onClick={() => setPage(p => Math.min(pages, p + 1))}>Sau<ChevronRight size={15} /></button>
    </div>}
    <button type="button" className="mg-button mg-related-link" onClick={onOpenList}>Mở {config.title.toLowerCase()} của cơ sở <ChevronRight size={15} /></button>
  </>;
}

function StoreCashbook({ storeId, onOpenCashbook }: { storeId: number; onOpenCashbook: () => void }) {
  const [section, setSection] = useState<CashbookSection>('accounts');
  const [accounts, setAccounts] = useState<CashbookAccount[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountsError, setAccountsError] = useState('');
  const [accountsRetry, setAccountsRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); let current = true;
    setAccountsLoading(true); setAccountsError('');
    void loadCashbookAccounts('/api', controller.signal).then(rows => { if (current) setAccounts(rows); }).catch(cause => {
      if (current) setAccountsError(cause instanceof Error ? cause.message : 'Không tải được danh sách tài khoản.');
    }).finally(() => { if (current) setAccountsLoading(false); });
    return () => { current = false; controller.abort(); };
  }, [accountsRetry]);
  const storeAccounts = useMemo(() => accounts.filter(account => account.store_id === String(storeId)), [accounts, storeId]);

  const [query, setQuery] = useState<CashbookFilters>(EMPTY_CASHBOOK_FILTERS);
  const [incomePaging, setIncomePaging] = useState<CashbookPagination>(DEFAULT_CASHBOOK_PAGINATION);
  const [expensePaging, setExpensePaging] = useState<CashbookPagination>(DEFAULT_CASHBOOK_PAGINATION);
  const [list, setList] = useState<CashbookListResult | null>(null);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsError, setRecordsError] = useState('');
  const [recordsRetry, setRecordsRetry] = useState(0);
  const update = (next: Partial<CashbookFilters>) => {
    setQuery(current => ({ ...current, ...next }));
    setIncomePaging(p => ({ ...p, page: 1 }));
    setExpensePaging(p => ({ ...p, page: 1 }));
  };
  const invalidDate = Boolean(query.startDate && query.endDate && query.startDate > query.endDate);
  const isFiltered = Boolean(query.search || query.startDate || query.endDate);
  useEffect(() => {
    if (section !== 'vouchers' || invalidDate) return;
    const controller = new AbortController(); let current = true;
    const timer = setTimeout(() => {
      setRecordsLoading(true); setRecordsError('');
      void loadCashbookPage(query, String(storeId), incomePaging, expensePaging, controller.signal)
        .then(result => { if (current) setList(result); })
        .catch(cause => { if (current && !controller.signal.aborted) setRecordsError(cause instanceof Error ? cause.message : 'Không tải được phiếu thu chi.'); })
        .finally(() => { if (current && !controller.signal.aborted) setRecordsLoading(false); });
    }, query.search ? 250 : 0);
    return () => { current = false; clearTimeout(timer); controller.abort(); };
  }, [section, invalidDate, query, storeId, incomePaging, expensePaging, recordsRetry]);
  const income = list?.income.rows || [];
  const expense = list?.expense.rows || [];
  const incomeCount = list?.income.total ?? 0;
  const expenseCount = list?.expense.total ?? 0;
  const incomeTotal = list?.income.amount ?? 0;
  const expenseTotal = list?.expense.amount ?? 0;

  return <>
    <ContractSectionTabs prefix="store-cashbook" label="Sổ két" sections={CASHBOOK_SECTIONS} active={section} onChange={setSection} />
    <section id="store-cashbook-panel-accounts" role="tabpanel" aria-labelledby="store-cashbook-tab-accounts" hidden={section !== 'accounts'}>
      <CashbookAccounts accounts={storeAccounts} loading={accountsLoading} error={accountsError} onRetry={() => setAccountsRetry(value => value + 1)} />
    </section>
    <section id="store-cashbook-panel-vouchers" role="tabpanel" aria-labelledby="store-cashbook-tab-vouchers" hidden={section !== 'vouchers'} className="mg-store-cashbook-vouchers">
      <div className="mg-contract-history-toolbar"><label className="mg-search mg-store-detail-search"><Search size={17} /><span className="mg-sr-only">Tìm phiếu thu chi của cơ sở</span>
        <input type="search" placeholder="Tìm ID, người thực hiện, lý do, nội dung…" value={query.search} onChange={event => update({ search: event.target.value })} />
        {query.search && <button type="button" aria-label="Xóa từ khóa" onClick={() => update({ search: '' })}><X size={15} /></button>}</label>
        <div><FilteredExcelButton disabled={recordsLoading || Boolean(recordsError) || invalidDate} filename={`himoto-so-ket-co-so-${storeId}`}
          headers={['Loại phiếu',...CASHBOOK_COLUMNS.map(c=>c.label)]}
          getRows={async ()=>(await loadCashbookExport(query,String(storeId))).map(row=>[
            row.type==='income'?'Thu':'Chi',...CASHBOOK_COLUMNS.map(c=>c.key==='amount'?row.amount:cashbookCell(row,c.key)),
          ])}/>
          <button type="button" className="mg-button" disabled={recordsLoading} onClick={() => setRecordsRetry(value => value + 1)}>{recordsLoading ? <LoaderCircle size={15} className="mg-spin" /> : <RotateCcw size={15} />}Tải lại</button></div></div>
      <div className="mg-date-filters"><span>Ngày phát sinh</span><label htmlFor="store-cashbook-start">Từ ngày <input id="store-cashbook-start" type="date" value={query.startDate} aria-invalid={invalidDate} onChange={event => update({ startDate: event.target.value })} /></label>
        <label htmlFor="store-cashbook-end">Đến ngày <input id="store-cashbook-end" type="date" value={query.endDate} aria-invalid={invalidDate} onChange={event => update({ endDate: event.target.value })} /></label>
        {invalidDate && <span className="mg-field-error" role="alert">Đến ngày phải bằng hoặc sau Từ ngày.</span>}{isFiltered && <button type="button" className="mg-button" onClick={() => update(EMPTY_CASHBOOK_FILTERS)}><RotateCcw size={14} />Xóa bộ lọc</button>}</div>
      {!recordsLoading && !recordsError && list && <dl className="mg-payment-totals"><div><dt>Tổng thu ({incomeCount} phiếu)</dt><dd>{formatMoney(incomeTotal)}</dd></div><div><dt>Tổng chi ({expenseCount} phiếu)</dt><dd>{formatMoney(expenseTotal)}</dd></div><div><dt>Chênh lệch</dt><dd>{formatMoney(incomeTotal - expenseTotal)}</dd></div></dl>}
      <div className="mg-cashbook-tables">
        <CashbookTable type="income" rows={income} total={incomeCount} amount={incomeTotal} pagination={incomePaging} onPaginationChange={setIncomePaging} loading={recordsLoading && !list} error={recordsError} filtered={isFiltered} onReset={() => update(EMPTY_CASHBOOK_FILTERS)} onRetry={() => setRecordsRetry(value => value + 1)} />
        <CashbookTable type="expense" rows={expense} total={expenseCount} amount={expenseTotal} pagination={expensePaging} onPaginationChange={setExpensePaging} loading={recordsLoading && !list} error={recordsError} filtered={isFiltered} onReset={() => update(EMPTY_CASHBOOK_FILTERS)} onRetry={() => setRecordsRetry(value => value + 1)} />
      </div>
    </section>
    <button type="button" className="mg-button mg-related-link" onClick={onOpenCashbook}>Mở Sổ quỹ / Sổ két của cơ sở <ChevronRight size={15} /></button>
  </>;
}

export function StoreDetail({ row, canEdit, onEdit, onClose }: { row: ManagementRow; canEdit: boolean; onEdit: () => void; onClose: () => void }) {
  const config = MANAGEMENT_CONFIG.stores;
  const { selectStore } = useManagement();
  const router = useRouter();
  const [section, setSection] = useState<StoreSection>('details');
  function openList(target: ListSection | 'cashbook') {
    selectStore(String(row.id)); onClose(); router.push(LIST_PATHS[target]);
  }
  function panel(id: StoreSection, children: ReactNode) {
    return <section key={id} id={`store-detail-panel-${id}`} role="tabpanel" aria-labelledby={`store-detail-tab-${id}`} hidden={section !== id} className="mg-contract-panel">{children}</section>;
  }

  return <Dialog title={String(row.name)} subtitle={`${row.code} · ${config.title}`} className="mg-store-detail" onClose={onClose}>
    <div className="mg-dialog-body">
      <ContractSectionTabs prefix="store-detail" label={config.title} sections={SECTIONS} active={section} onChange={setSection} />
      {panel('details', <>
        <span className={`mg-status mg-status-${statusTone(row.status)}`}><span />{optionLabel(config, 'status', row.status)}</span>
        <dl className="mg-detail-grid">{config.columns.filter(column => column.key !== 'name' && column.key !== 'status').map(column => <div key={column.key} data-detail-field={column.key}><dt>{column.label}</dt><dd>{optionLabel(config, column.key, formatValue(row[column.key], column.format))}</dd></div>)}
          {config.fields.filter(field => !config.columns.some(column => column.key === field.key)).map(field => <div key={field.key} data-detail-field={field.key}><dt>{field.label}</dt><dd>{row[field.key] || '—'}</dd></div>)}</dl>
      </>)}
      {panel('shifts', section === 'shifts' && <StoreWorkShifts storeId={row.id} onClose={onClose} />)}
      {LIST_SECTIONS.map(kind => panel(kind, section === kind && <StoreRelatedList kind={kind} storeId={row.id} onOpenList={() => openList(kind)} onClose={onClose} />))}
      {panel('cashbook', section === 'cashbook' && <StoreCashbook storeId={row.id} onOpenCashbook={() => openList('cashbook')} />)}
    </div>
    <div className="mg-dialog-footer"><button type="button" className="mg-button" onClick={onClose}>Đóng</button>{canEdit && <button type="button" className="mg-button mg-button-primary" onClick={onEdit}>Chỉnh sửa thông tin</button>}</div>
  </Dialog>;
}
