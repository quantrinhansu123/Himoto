import type { MobileContractDetail } from '../../../shared/mobile-contract';
import { VEHICLE_TYPES } from './config';
import type { ContractDraft } from './contract-document';
import type { ManagementRow } from './types';

const text = (value: unknown) => value == null ? '' : String(value).trim();
const nameKey = (value: unknown) => text(value).normalize('NFC').replace(/\s+/g, ' ').toLocaleUpperCase('vi-VN');

/** Display the driver tied to each live rental line. The signed document stays intact. */
export function contractVehicleDisplay(row: ManagementRow, draft: ContractDraft): MobileContractDetail['vehicles'] {
  const lines: Record<string, unknown>[] = JSON.parse(String(row.vehicles_json || '[]'));
  const issued = row.status !== 'draft' && lines.length > 0;
  const linkedName = text(row.linked_customer_name);
  const customerName = linkedName || text(row.customer_name) || draft.customer.name;
  const registered = linkedName ? {
    number: text(row.linked_customer_driver_license_number),
    date: text(row.linked_customer_driver_license_issued_on),
  } : {
    number: text(row.customer_driver_license_number) || draft.customer.driver_license_number,
    date: text(row.customer_driver_license_issued_on) || draft.customer.driver_license_issued_on,
  };
  const knownBuyerNames = new Set([customerName, row.customer_name, row.original_customer_name, row.signed_customer_name].map(nameKey).filter(Boolean));

  if (!issued) {
    return draft.vehicles.map(vehicle => ({
      id: vehicle.id, name: vehicle.name, license: vehicle.license, stockStoreName: vehicle.stock_store_name || '',
      color: vehicle.color, typeText: vehicle.type_text, brand: vehicle.brand, year: vehicle.year,
      driverName: vehicle.driver_name, driverLicenseNumber: vehicle.driver_license_number, driverLicenseIssuedOn: vehicle.driver_license_issued_on,
      borrowHats: vehicle.borrow_hats, borrowRaincoats: vehicle.borrow_raincoats, rentAt: vehicle.rent_at || draft.start_date,
      returnAt: vehicle.return_at || draft.end_date, completedAt: '',
    }));
  }

  return lines.map(line => {
    const id = text(line.vehicle_id ?? line.id);
    const savedName = text(line.driver_name);
    const copiedFromBuyer = !savedName || knownBuyerNames.has(nameKey(savedName));
    const buyerNameCorrected = copiedFromBuyer && nameKey(savedName) !== nameKey(customerName);
    const type = line.type === 'electric' ? 'xe_dien' : text(line.type);
    return {
      id, name: text(line.name), license: text(line.license), stockStoreName: text(line.stock_store_name),
      color: text(line.color), typeText: VEHICLE_TYPES.find(value => value.value === type)?.label || type,
      brand: text(line.brand), year: text(line.year),
      driverName: copiedFromBuyer ? customerName || savedName : savedName,
      driverLicenseNumber: buyerNameCorrected ? registered.number : text(line.driver_license_number) || (copiedFromBuyer ? registered.number : ''),
      driverLicenseIssuedOn: buyerNameCorrected ? registered.date : text(line.driver_license_issued_on) || (copiedFromBuyer ? registered.date : ''),
      borrowHats: text(line.borrow_hats), borrowRaincoats: text(line.borrow_raincoats),
      rentAt: text(line.rent_at) || draft.start_date, returnAt: text(line.return_at) || draft.end_date,
      completedAt: text(line.completed_at),
    };
  });
}
