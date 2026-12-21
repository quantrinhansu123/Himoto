import { headquartersText } from './headquarters-shift';
import { ownershipReportText, type OwnershipReport } from './ownership-report';
import { shiftReportTypeLabel, type ShiftInput } from './shift-reports';
import type { ShiftTransfer } from './shift-autofill';

const TEXT_LIMIT = 3900;
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
export const OWNERSHIP_SHIFT_HEADING = 'Thuê sở hữu:';
const OWNERSHIP_TRANSFER_BRANCHES = new Map([
  ['thuê sở hữu', 'TSH'],
  ['trụ sở chính', 'TSC'],
  ['nguyễn hoàng', 'NH'],
]);

function ownershipBranchLabel(value: string) {
  const name = oneLine(value);
  return OWNERSHIP_TRANSFER_BRANCHES.get(name.toLowerCase().replace(/^(?:cs|pgd|cơ sở) /, '')) ?? name;
}

function detailSection(title: string, rows: string[], limit: number) {
  if (!rows.length) return '';
  const selected = [title];
  let length = title.length;
  let included = 0;
  for (const row of rows) {
    if (length + row.length + 1 > limit - 70) break;
    selected.push(row);
    length += row.length + 1;
    included++;
  }
  if (included < rows.length) selected.push(`… còn ${rows.length - included} dòng, xem trong báo cáo ca trên web.`);
  return selected.join('\n');
}

export function shiftTelegramText(input: ShiftInput, transfers: ShiftTransfer[] = []) {
  const endShift = input.report_type !== 'mid_shift';
  if(endShift&&input.headquarters_inventory)return headquartersText(input);
  const activeTransfers = endShift ? transfers.filter(row => !['cancelled', 'rejected'].includes(row.status)) : [];
  if (endShift && input.ownership_report) return ownershipShiftText(input, input.ownership_report, activeTransfers);
  const summary = input.ownership_report ? ownershipReportText(input.date, input.ownership_report, input.transfers) : [
    `BÁO CÁO ${shiftReportTypeLabel(input.report_type).toUpperCase()} · PGD #${input.store_id}`,
    `Ngày: ${input.date}`,
    `Nhân sự: ${input.staff}`,
    `Xe tại cơ sở: ${input.vehicles}`,
    `Xe điều chuyển: ${input.transfers}`,
    `Pin: ${input.batteries}`,
    `Tiền mặt: ${input.cash.toLocaleString('vi-VN')} đ`,
    `TK cá nhân: ${input.personal.toLocaleString('vi-VN')} đ`,
    `TK công ty: ${input.company.toLocaleString('vi-VN')} đ`,
    ...(input.summary?.income_outside ? [`Thu ngoài của khách: ${input.summary.income_outside.toLocaleString('vi-VN')} đ`] : []),
  ].join('\n');
  const routes = activeTransfers.map(row => {
    const route = `${oneLine(row.from)} → ${oneLine(row.to)}`;
    const plate = oneLine(row.plate || 'Chưa có biển số');
    return `• ${route}: ${plate}${row.status === 'pending' ? ' (Chờ nhận)' : ''}`;
  });
  const outside = endShift ? (input.external_vehicles ?? []).map(row => `• ${oneLine(row.plate)}: ${oneLine(row.reason)}`) : [];
  const limit = TEXT_LIMIT - summary.length - 6;
  const outsideDetails = detailSection('Ghi chú xe ngoài PGD', outside, routes.length ? Math.floor(limit / 2) : limit);
  const routeDetails = detailSection('Chi tiết điều chuyển trong ngày', routes, limit - outsideDetails.length);
  const text = [summary, routeDetails, outsideDetails].filter(Boolean).join('\n\n');
  const notes = input.ownership_report ? '' : input.notes.trim().slice(0, Math.max(0, TEXT_LIMIT - text.length - 2));
  return notes ? `${text}\n\n${notes}` : text;
}

function ownershipShiftText(input: ShiftInput, report: OwnershipReport, transfers: ShiftTransfer[]) {
  const [year, month, day] = input.date.split('-');
  const date = input.date ? `${Number(day)}/${Number(month)}/${year}` : 'Chưa chọn';
  const formatNumber = (value: number | null, fallback = 'Chưa nhập') => value?.toLocaleString('en-US') ?? fallback;
  const inventory = [
    OWNERSHIP_SHIFT_HEADING,
    `BÁO CÁO KIỂM KÊ PGD THUÊ SỞ HỮU - NGÀY ${date}`,
    `1: Xe đang thuê : ${formatNumber(report.values.running)}`,
    `Đang cho thuê app : ${formatNumber(report.app.running, 'Chưa có nguồn')}`,
  ].join('\n');
  const accounts = [
    '3: TK Cá nhân:',
    formatNumber(report.values.thu_actual),
    'TK Công ty mới :',
    formatNumber(report.values.company_actual),
    '',
    `Nhân sự kiểm kê: ${oneLine(input.staff) || 'Chưa nhập'}`,
  ].join('\n');
  const routes = transfers.map(row => {
    const plate = oneLine(row.plate) || 'Chưa có biển số';
    return `${plate} ${ownershipBranchLabel(row.from)} -> ${ownershipBranchLabel(row.to)}${row.status === 'pending' ? ' (Chờ nhận)' : ''}`;
  });
  const transferSection = detailSection('2: Xe điều chuyển:\n', routes.length ? routes : ['Không có xe điều chuyển'], TEXT_LIMIT - inventory.length - accounts.length - 4);
  return [inventory, transferSection, accounts].join('\n\n');
}
