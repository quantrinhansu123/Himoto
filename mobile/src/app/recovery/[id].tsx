import {useLocalSearchParams} from 'expo-router';
import {BadDebtRecoveryReceipt} from '@/components/bad-debt-recovery-receipt';
export default function RecoveryResult(){const {id,receiptKey}=useLocalSearchParams<{id:string;receiptKey?:string}>();return <BadDebtRecoveryReceipt id={id} receiptKey={receiptKey}/>;}
