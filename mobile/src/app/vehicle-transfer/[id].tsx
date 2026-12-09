import {useLocalSearchParams} from 'expo-router';
import {VehicleTransferRecovery} from '@/components/vehicle-transfer-recovery';
import {VehicleTransferNotice} from '@/components/vehicle-transfer-notice';

export default function VehicleTransferResult() {
  const { id, action, eventId, notificationId, receiptKey } = useLocalSearchParams<{
    id: string; action?: string; receiptKey?: string; eventId?: string; notificationId?: string;
  }>();
  if (action) return <VehicleTransferRecovery id={id} action={action} receiptKey={receiptKey}/>;
  return <VehicleTransferNotice id={id} eventId={eventId} notificationId={notificationId}/>;
}
