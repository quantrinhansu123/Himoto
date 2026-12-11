import { useLocalSearchParams } from 'expo-router';
import { StateView } from '@/components/ui';
import { ContractEditEditor } from '@/components/contract-edit-editor';
import { useSession } from '@/providers/session';
import { contractIssuedEditBlockReason } from '../../../../shared/access-permissions';

export default function ContractEditScreen() {
  const { id, mode } = useLocalSearchParams<{ id: string; mode?: string }>(), { api, session } = useSession();
  const initialMode = mode === 'print' ? 'print' : mode === 'profile' ? 'profile' : 'full';
  if (!api || !session || !/^[1-9]\d{0,14}$/.test(id) || !session.user.permissions.includes('contracts.read') || initialMode !== 'print' && contractIssuedEditBlockReason(session.user)) return <StateView title="Không mở được biểu mẫu hợp đồng" />;
  return <ContractEditEditor key={`${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(',')}:${id}:${initialMode}`} id={id} initialMode={initialMode} />;
}
