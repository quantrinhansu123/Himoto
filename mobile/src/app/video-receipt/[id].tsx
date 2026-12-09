import {useLocalSearchParams} from 'expo-router';
import {RecordVideoReceipt} from '@/components/record-video-receipt';
export default function Screen(){const p=useLocalSearchParams<{id:string;receiptKey?:string}>();return <RecordVideoReceipt id={typeof p.id==='string'?p.id:''} receiptKey={p.receiptKey}/>;}
