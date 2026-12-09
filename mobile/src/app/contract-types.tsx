import { SafeAreaView } from 'react-native-safe-area-context';
import { ContractTypeManager } from '@/components/contract-type-manager';
import { useSession } from '@/providers/session';
import { useTheme } from '@/theme';
import { StateView } from '@/components/ui';
export default function Route(){const{api,session}=useSession(),theme=useTheme();if(!api||!session)return <StateView title="Chưa mở được loại hợp đồng" />;return <SafeAreaView edges={['bottom','left','right']} style={{flex:1,backgroundColor:theme.background}}><ContractTypeManager key={`${api.origin}:${session.token}:${session.user.storeId}:${session.user.allStores}:${session.user.permissions.join(',')}`} /></SafeAreaView>;}
