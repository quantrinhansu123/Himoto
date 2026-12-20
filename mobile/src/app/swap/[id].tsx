import {useLocalSearchParams} from 'expo-router';
import {SwapRecovery} from '@/components/swap-recovery';
export default function SwapResult(){const {id,receiptKey}=useLocalSearchParams<{id:string;receiptKey?:string}>();return <SwapRecovery id={id} receiptKey={receiptKey}/>;}
