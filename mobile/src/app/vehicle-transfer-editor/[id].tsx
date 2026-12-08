import {useLocalSearchParams} from 'expo-router';
import {VehicleTransferEditor} from '@/components/vehicle-transfer-editor';
export default function VehicleTransferEntry() {
  const { id, eventId } = useLocalSearchParams<{ id: string; eventId?: string }>();
  return <VehicleTransferEditor id={id} eventId={eventId}/>;
}
