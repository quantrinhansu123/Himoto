import { ownershipReportText } from './ownership-report';
import { shiftReportTypeLabel, type ShiftInput } from './shift-reports';
import type { ShiftTransfer } from './shift-autofill';

const TEXT_LIMIT = 3900;
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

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
  const ownershipInventory = endShift && Boolean(input.ownership_report);
  const summary = input.ownership_report ? ownershipReportText(input.date, input.ownership_report, input.transfers, ownershipInventory ? oneLine(input.staff) : undefined) : [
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
  const routes = endShift ? transfers.filter(row => !['cancelled', 'rejected'].includes(row.status)).map(row => {
    const route = `${oneLine(row.from)} → ${oneLine(row.to)}`;
    const plate = oneLine(row.plate || 'Chưa có biển số');
    return `• ${ownershipInventory ? `${plate} ${route}` : `${route}: ${plate}`}${row.status === 'pending' ? ' (Chờ nhận)' : ''}`;
  }) : [];
  const outside = endShift ? (input.external_vehicles ?? []).map(row => `• ${oneLine(row.plate)}: ${oneLine(row.reason)}`) : [];
  const limit = TEXT_LIMIT - summary.length - 6;
  const outsideDetails = detailSection('Ghi chú xe ngoài PGD', outside, routes.length ? Math.floor(limit / 2) : limit);
  const routeDetails = detailSection('Chi tiết điều chuyển trong ngày', routes, limit - outsideDetails.length);
  const text = [summary, routeDetails, outsideDetails].filter(Boolean).join('\n\n');
  const notes = input.ownership_report ? '' : input.notes.trim().slice(0, Math.max(0, TEXT_LIMIT - text.length - 2));
  return notes ? `${text}\n\n${notes}` : text;
}
