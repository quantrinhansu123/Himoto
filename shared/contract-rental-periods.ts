import { formatDateTime } from './vietnam-format-date';

export const CONTRACT_RENTAL_PERIOD_HEADERS = ['Xe', 'Thuê lúc', 'Hẹn trả / Đã trả', 'Số ngày thuê', 'Trạng thái'] as const;
export type ContractRentalPeriod = [string, string, string, string, string];

function millis(value: unknown) {
  const raw = value == null ? '' : String(value);
  return raw ? new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? `${raw}:00+07:00` : raw).getTime() : NaN;
}

export function rentalDays(start: unknown, end: unknown) {
  const from = millis(start), to = millis(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return '—';
  const minutes = Math.round((to - from) / 60_000);
  const days = Math.floor(minutes / 1440), hours = Math.ceil((minutes % 1440) / 60);
  return hours === 24 ? `${days + 1} ngày` : `${days} ngày${hours ? ` ${hours} giờ` : ''}`;
}

export function contractRentalPeriods(row: {status?: unknown; vehicles_json?: unknown; legacy_items_json?: unknown}): ContractRentalPeriod[] {
  const legacy: Record<string, unknown>[] = JSON.parse(String(row.legacy_items_json || '[]'));
  const live: Record<string, unknown>[] = JSON.parse(String(row.vehicles_json || '[]'));
  const vehicles = row.status !== 'draft' && live.length ? live : legacy.length ? legacy : live;
  if (!vehicles.some(vehicle => vehicle.rent_at)) return [];
  const date = (value: unknown) => value ? formatDateTime(String(value)) : '—';
  return vehicles.map(vehicle => {
    const end = vehicle.completed_at || vehicle.return_at;
    return [
      String(vehicle.license || vehicle.name || '—'),
      date(vehicle.rent_at),
      date(end),
      rentalDays(vehicle.rent_at, end),
      vehicle.completed_at ? 'Đã trả' : 'Đang thuê',
    ];
  });
}
