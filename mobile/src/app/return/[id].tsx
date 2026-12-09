import {useLocalSearchParams} from 'expo-router';
import {ReturnRecovery} from '@/components/return-recovery';
export default function ReturnResult(){const {id,receiptKey}=useLocalSearchParams<{id:string;receiptKey?:string}>();return <ReturnRecovery id={id} receiptKey={receiptKey}/>;}
