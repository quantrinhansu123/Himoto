'use client';
import { ContractApprovalStatus } from './ContractApproval';

import { ArrowDown, ArrowUp, FileSearch, LoaderCircle, RotateCcw, TriangleAlert } from 'lucide-react';
import { ManagementColumn, ManagementConfig, ManagementKind, ManagementRow } from '@/lib/management/types';
import { optionLabel, statusTone } from '@/lib/management/config';
import { formatValue } from '@/lib/management/table-utils';
import { RowAction, RowActionsMenu } from './RowActionsMenu';
import { vehicleTransferRoute } from '@/lib/management/vehicle-history';
import { GpsEvidence } from './GpsEvidence';
import { ContractDepositAmount,ContractMonitoringAmount,ContractGpsIndicator } from './ContractMonitoringCells';
import { ContractRentalPeriod } from './ContractRentalPeriod';
import { ContractHoldStatus } from './ContractHoldStatus';
import { ContractCollectionNote } from './ContractCollectionNotes';
import {ContractBranches,VehicleOwnerBranch} from './ContractBranches';
import { vehicleHolderLabel, vehicleMissingOpenContract } from '@/lib/management/vehicle-holder';
import { VehicleThumbnail } from './VehicleThumbnail';

const SUMMARY_KEYS: Record<ManagementKind, string[]> = {
  vehicles: ['license', 'store_name', 'overdue_days'],
  contracts: ['code', 'customer_phone', 'license', 'end_date'],
  customers: ['phone', 'id_card', 'store_name'],
  staff: ['phone', 'position', 'store_name'],
  stores: ['phone', 'address', 'manager_name'],
};

interface Props {
  config: ManagementConfig;
  columns?:ManagementColumn[];
  rows: ManagementRow[];
  sortKey: string;
  sortDirection: 'asc' | 'desc';
  onSort: (key: string) => void;
  onView: (row: ManagementRow) => void;
  actions: (row: ManagementRow) => RowAction[];
  busyId?: number | null;
  loading: boolean;
  error: string;
  isFiltered: boolean;
  onReset: () => void;
  onRetry: () => void;
  selectedIds?: ReadonlySet<number>;
  onSelectionChange?: (ids: number[], selected: boolean) => void;
}

export function ManagementMobileList({ config, columns=config.columns.filter(column=>!column.hidden), rows, sortKey, sortDirection, onSort, onView, actions, busyId, loading, error, isFiltered, onReset, onRetry, selectedIds, onSelectionChange }: Props) {
  const selectable = Boolean(selectedIds && onSelectionChange);
  const compact=config.kind==='contracts'&&config.columns.some(column=>column.key==='rental_period'||column.key==='contract_signed_at'||column.key==='monitoring_amount');
  const monitoring=config.columns.some(column=>column.key==='monitoring_amount');
  const visible=(key:string)=>columns.some(column=>column.key===key);
  const showOverdue=config.kind==='contracts'&&config.columns.some(column=>column.key==='overdue_minutes');
  const ids = rows.map(row => row.id);
  const selected = ids.filter(id => selectedIds?.has(id)).length;
  return <div className="mg-mobile-records" aria-busy={loading}>
    {compact && selectable && <div className="mg-mobile-list-controls"><label className="mg-mobile-select-all"><input type="checkbox" aria-label="Chọn tất cả hợp đồng trên trang này" disabled={loading || Boolean(error) || !rows.length} checked={rows.length > 0 && selected === rows.length} ref={input => { if(input) input.indeterminate = selected > 0 && selected < rows.length; }} onChange={event => onSelectionChange?.(ids,event.target.checked)}/><span>Chọn tất cả trên trang</span></label><span className="mg-selection-page-count">{selected}/{rows.length}</span></div>}
    {!compact&&<div className="mg-mobile-list-controls">
      {selectable && <label className="mg-mobile-select-all"><input type="checkbox" aria-label="Chọn tất cả thẻ trên trang này"
        disabled={loading || Boolean(error) || !rows.length} checked={rows.length > 0 && selected === rows.length}
        ref={input => { if (input) input.indeterminate = selected > 0 && selected < rows.length; }}
        onChange={event => onSelectionChange?.(ids, event.target.checked)} /><span>Chọn tất cả</span></label>}
      <label className="mg-mobile-sort"><span className="mg-sr-only">Sắp xếp danh sách</span><select aria-label="Sắp xếp danh sách" value={sortKey} onChange={event => onSort(event.target.value)}>
        {config.columns.filter(column=>column.sortable!==false).map(column => <option key={column.key} value={column.key}>{column.label}</option>)}
      </select></label>
      <button type="button" className="mg-icon-button" aria-label={sortDirection === 'asc' ? 'Đang tăng dần, đổi sang giảm dần' : 'Đang giảm dần, đổi sang tăng dần'} onClick={() => onSort(sortKey)}>
        {sortDirection === 'asc' ? <ArrowUp size={17} /> : <ArrowDown size={17} />}
      </button>
    </div>}
    {loading ? <div className="mg-table-state" role="status"><LoaderCircle className="mg-spin" size={26} /><strong>Đang tải danh sách…</strong></div>
      : error ? <div className="mg-table-state mg-table-error" role="alert"><FileSearch size={30} /><strong>Không tải được dữ liệu</strong><p>{error}</p><button type="button" className="mg-button" onClick={onRetry}><RotateCcw size={15} />Thử lại</button></div>
      : !rows.length ? <div className="mg-table-state"><FileSearch size={32} /><strong>{isFiltered ? 'Không tìm thấy kết quả' : 'Danh sách đang trống'}</strong><p>{isFiltered ? 'Thử từ khóa khác hoặc bỏ bớt bộ lọc.' : 'Chưa có bản ghi để hiển thị.'}</p>{isFiltered && <button type="button" className="mg-button" onClick={onReset}>Xóa bộ lọc</button>}</div>
      : <ul className="mg-mobile-card-list" aria-label={config.title}>{rows.map(row => {
        const title = String((config.kind === 'contracts' ? row.customer_name : row.name) || row.code || `#${row.id}`);
        const label = String((config.kind === 'vehicles' ? row.license : row.code) || row.code || title);
        const receive=config.kind==='vehicles'&&row.status==='in_transit'?actions(row).find(item=>item.key==='receive'):undefined;
        const reject=config.kind==='vehicles'&&row.status==='in_transit'?actions(row).find(item=>item.key==='reject'):undefined;
        const cancel=config.kind==='vehicles'&&row.status==='in_transit'?actions(row).find(item=>item.key==='cancel'):undefined;
        const contractAction=config.kind==='contracts'?actions(row).find(item=>item.key===(row.status==='draft'?'delete':'telegram')):undefined;
        const approval=config.kind==='contracts'?actions(row).find(item=>item.key==='approve'):undefined;
        if(compact)return <li key={row.id} data-status={row.status} className={`mg-mobile-record-card mg-mobile-monitoring-card${!monitoring ? ' mg-contract-two-row' : ''}`}>
          {selectable&&<label className="mg-mobile-card-select"><input type="checkbox" aria-label={`Chọn ${label}`} checked={Boolean(selectedIds?.has(row.id))} onChange={event=>onSelectionChange?.([row.id],event.target.checked)}/></label>}
          <button type="button" className="mg-mobile-card-main" aria-label={`Xem chi tiết ${title}`} onClick={()=>onView(row)}>
            {!monitoring ? <>
              <span className="mg-contract-card-top"><strong className="mg-mobile-card-title"><span className="mg-contract-card-code">{row.code}</span><span className="mg-contract-card-name">{title}</span></strong>{visible('status') && (row.status === 'reserved' ? <ContractHoldStatus row={row} label={optionLabel(config,'status',row.status)}/> : <span className={`mg-status mg-status-${statusTone(row.status)}`}><span/>{optionLabel(config,'status',row.status)}</span>)}</span>
              <span className="mg-contract-card-bottom">
                {visible('license') && <span title="Biển số">{row.license || '—'}</span>}
                {visible('total_amount') && <strong title="Tiền thuê">{formatValue(row.total_amount,'money')}</strong>}
                {visible('rental_period') && <span title={'Dự kiến trả: ' + formatValue(row.end_date,'datetime')}>Trả: {formatValue(row.end_date,'date')}</span>}
              </span>
              <ContractApprovalStatus row={row}/>
            </> : <>
            <strong className="mg-mobile-card-title">{row.code} · {title}</strong>
            {config.kind==='contracts'&&<ContractBranches row={row}/>}
            {row.status==='reserved'&&<ContractHoldStatus row={row} label={optionLabel(config,'status',row.status)}/>}
            <span className="mg-monitoring-card-meta">{visible('license')&&<span className="mg-plate-cell"><span>{row.license||'—'}</span><VehicleOwnerBranch row={row}/></span>}{visible('contract_signed_at')&&<span>Ký: {formatValue(row.contract_signed_at,'date')}</span>}{visible('deposit_amount')&&<span>Cọc: <ContractDepositAmount row={row}/></span>}</span>
            {visible('rental_period')&&<ContractRentalPeriod row={row}/>}
            <span className="mg-monitoring-card-amounts">{monitoring?<>{visible('overdue_minutes')&&<strong>Quá hạn: {formatValue(row.overdue_minutes,'duration')}</strong>}{visible('monitoring_amount')&&<ContractMonitoringAmount row={row}/>}</>:columns.filter(column=>['total_amount','billing_next_due_at','billing_due_amount'].includes(column.key)).map(column=><span key={column.key}>{column.label}: <strong>{formatValue(row[column.key],column.format)}</strong></span>)}</span>
            {columns.filter(column=>!['rental_period','code','customer_name','license','contract_signed_at','deposit_amount','start_date','end_date','total_amount','billing_next_due_at','billing_due_amount','overdue_minutes','monitoring_amount','status','contract_gps_status','collection_notes'].includes(column.key)).map(column=><span className="mg-mobile-card-extra" key={column.key}>{column.label}: {optionLabel(config,column.key,formatValue(row[column.key],column.format))}</span>)}
            {visible('status')&&row.status!=='reserved'&&<span className={`mg-status mg-status-${statusTone(row.status)}`}><span/>{optionLabel(config,'status',row.status)}</span>}
            <ContractApprovalStatus row={row}/>
            {visible('contract_gps_status')&&<ContractGpsIndicator row={row}/>}
            </>}
          </button>
          {(approval||visible('collection_notes'))&&<div className="mg-mobile-collection-note">{approval&&<button type="button" className="mg-button mg-button-primary mg-contract-approve" onClick={approval.onSelect}>{approval.icon}Duyệt hợp đồng</button>}{visible('collection_notes')&&<details className="mg-card-note-disclosure"><summary><span>Ghi chú tình trạng khách</span></summary><ContractCollectionNote row={row}/></details>}</div>}
          <div className="mg-mobile-card-actions"><RowActionsMenu label={`Thao tác ${label}`} actions={actions(row)} busy={busyId===row.id}/></div>
        </li>;
        const summary = SUMMARY_KEYS[config.kind].filter(key => row[key] !== undefined && row[key] !== '').map(key => {
          const column = config.columns.find(item => item.key === key);
          const value = optionLabel(config, key, formatValue(row[key], column?.format));
          return { key, label: column?.label || (key === 'customer_phone' ? 'Số điện thoại' : 'Biển số'), value };
        });
        return <li key={row.id} className={`mg-mobile-record-card${config.kind==="vehicles"?" mg-mobile-vehicle-card":""}${receive?' mg-mobile-card-receive':''}${showOverdue?' mg-mobile-card-overdue':''}${selectedIds?.has(row.id) ? ' is-selected' : ''}`}>
          {selectable && <label className="mg-mobile-card-select"><input type="checkbox" aria-label={`Chọn ${label}`} checked={Boolean(selectedIds?.has(row.id))}
            onChange={event => onSelectionChange?.([row.id], event.target.checked)} /></label>}
          <button type="button" className="mg-mobile-card-main" aria-label={`Xem chi tiết ${title}`} onClick={() => onView(row)}>
            {config.kind !== "vehicles" && <strong className="mg-mobile-card-title">{title}</strong>}
            {config.kind !== 'vehicles' && <span className="mg-mobile-card-summary">{summary.slice(0, 2).map(item => <span key={item.key} title={`${item.label}: ${item.value}`}>{item.value}</span>)}</span>}
             {config.kind==='vehicles'&&<>
              <span className="mg-mobile-vehicle-heading">
                <span className="mg-mobile-vehicle-identity">
                  <strong>{row.license||'Chưa có biển số'}</strong>
                  <span>{title}{visible('year')&&row.year ? ` · ${row.year}` : ''}</span>
                </span>
                {row.photo_revision!=='none'&&row.photo_revision!==''&&
                  <VehicleThumbnail id={row.id} revision={row.vehicle_revision} photoRevision={row.photo_revision} className="mg-mobile-vehicle-photo"/>}
              </span>
              <span className="mg-mobile-vehicle-branches">
                <span>Kho quản lý: {row.store_name||'—'}</span>
                {String(row.owner_store_name||'').trim()===String(row.store_name||'').trim()&&row.owner_store_name
                  ? <span>Xe thuộc kho này</span>
                  : <VehicleOwnerBranch row={row}/>}
              </span>
              {(()=>{const holder=vehicleHolderLabel(row.status,row.holder_name);return holder&&holder!=='—'&&holder!=='Chưa xác định khách'&&holder!=='Lưu kho'?<><span className="mg-mobile-card-extra">{holder}</span><ContractBranches row={{...row,store_name:row.beneficiary_store_name}}/></>:null;})()}
            </>}
            {config.kind === 'contracts' && row.billing_overdue_at && Number(row.billing_due_amount) > 0 && <span className="mg-mobile-card-billing">
              <span>Hẹn đóng: {formatValue(row.billing_overdue_at, 'date')} {String(row.billing_overdue_at).slice(11, 16)}</span>
              <strong>Còn thiếu đến hạn: {formatValue(row.billing_due_amount, 'money')}</strong>
            </span>}
            {showOverdue&&<span className="mg-mobile-card-billing">
              <strong>Quá hạn: {formatValue(row.overdue_minutes,'duration')}</strong>
              <span>Phí quá hạn (tạm tính): {row.overdue_fee_estimate===undefined?'Cần đối chiếu':formatValue(row.overdue_fee_estimate,'money')}</span>
              <span>Tiền thuê còn thiếu: {formatValue(row.rental_debt_amount,'money')}</span>
            </span>}
            <span className="mg-mobile-card-footer">{config.kind==='contracts'&&row.status==='reserved'?<ContractHoldStatus row={row} label={optionLabel(config,'status',row.status)}/>:<span className={`mg-status mg-status-${vehicleMissingOpenContract(row)?'yellow':statusTone(row.status)}`}><span />{optionLabel(config, 'status', row.status)}</span>}
              {config.kind === 'vehicles' && row.location_status && <span className={`mg-status mg-status-${statusTone(String(row.location_status))}`}><span />{optionLabel(config, 'location_status', String(row.location_status))}</span>}
              {config.kind==='vehicles'&&vehicleMissingOpenContract(row)&&<span className="mg-vehicle-badge is-warn" role="status"><TriangleAlert size={12} aria-hidden="true"/> Không có HĐ</span>}
              {config.kind==='vehicles' ? Number(row.overdue_days)>0&&<span className="mg-mobile-card-extra">Quá hạn: {row.overdue_days} ngày</span> : summary[2] && <span className="mg-mobile-card-extra" title={`${summary[2].label}: ${summary[2].value}`}>{summary[2].value}{summary[3] && ` · ${summary[3].value}`}</span>}
            </span>
            {(receive||cancel)&&vehicleTransferRoute(row)&&<span className="mg-transfer-direction">{vehicleTransferRoute(row)}</span>}
            {config.kind==='vehicles'&&<GpsEvidence compact syncedAt={String(row.gps_last_sync||'')} heartbeatAt={String(row.gps_heartbeat_at||'')} positionAt={String(row.gps_position_at||'')}/>}
          </button>
          {receive&&<button type="button" className="mg-button mg-button-primary mg-mobile-receive" disabled={busyId===row.id} onClick={receive.onSelect}>Nhận xe</button>}
          {reject&&<button type="button" className="mg-button" disabled={busyId===row.id} onClick={reject.onSelect}>Từ chối điều chuyển</button>}
          {cancel&&<button type="button" className="mg-button mg-button-danger mg-mobile-receive" disabled={busyId===row.id} onClick={cancel.onSelect}>Huỷ điều chuyển</button>}
          {contractAction&&<button type="button" className={`mg-button${contractAction.danger?' mg-button-danger':''}`} onClick={contractAction.onSelect}>{contractAction.icon}{contractAction.label}</button>}
          <div className="mg-mobile-card-actions"><RowActionsMenu label={`Thao tác ${label}`} actions={actions(row)} busy={busyId === row.id} /></div>
        </li>;
      })}</ul>}
  </div>;
}
