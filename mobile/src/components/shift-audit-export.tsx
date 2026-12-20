import {useEffect,useRef,useState} from 'react';
import {Text} from 'react-native';
import {auditComparisons,type AuditInput,type ShiftReport,type ShiftSnapshot} from '../../../shared/mobile-shift-reports';
import {mobileShiftAuditExport} from '../../../shared/mobile-shift-report-export';
import {useSession} from '@/providers/session';
import {useCsvExport} from '@/hooks/use-csv-export';
import {copyText} from '@/lib/copy-text';
import {useTheme} from '@/theme';
import {Button,Card,InlineError} from './ui';
import {FileExportButton} from './file-export-button';
export function ShiftAuditExport({report,liveInput,liveSnapshot,disabled=false}:{report:ShiftReport;liveInput?:AuditInput;liveSnapshot?:ShiftSnapshot;disabled?:boolean}){
  const theme=useTheme(),{api}=useSession(),download=useCsvExport(),[open,setOpen]=useState(false),[copying,setCopying]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),alive=useRef(true),running=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const activeInput=report.audit?.input??liveInput;
  const activeSnapshot=report.audit?.snapshot??liveSnapshot;
  if(!report.audit&&(!activeInput||!activeSnapshot))return null;
  const locked=disabled||copying||download.busy;
  const comparisons=activeInput&&activeSnapshot?auditComparisons(report.payload,activeInput,activeSnapshot):[];
  const file=report.audit?mobileShiftAuditExport(report):null;
  async function copy(){if(!file||running.current||locked)return;running.current=true;setCopying(true);setMessage('');setError('');try{await copyText(file.content);if(alive.current)setMessage('Đã chép đúng bản đối soát KTNB đã lưu.');}catch(cause){if(alive.current)setError((cause as Error).message);}finally{running.current=false;if(alive.current)setCopying(false);}}
  return <Card style={{gap:14}}><Text accessibilityRole="header" style={{color:theme.text,fontSize:20,fontWeight:'700'}}>Nội dung báo cáo KTNB</Text>
    <Text style={{color:theme.muted,lineHeight:24}}>{report.audit?`Dùng bản đã lưu · ${report.audit.status==='confirmed'?'Đã xác nhận':'Nháp'} · Phiên bản ${report.audit.revision}. Thay đổi đang nhập cần lưu trước khi chép hoặc xuất bản mới.`:'Chưa lưu bản đối soát KTNB — có thể tải Excel bảng so sánh hiện tại để kiểm tra trước.'}</Text>
    {file&&<>
      <Button secondary label={open?'Ẩn nội dung báo cáo KTNB':'Xem nội dung báo cáo KTNB'} disabled={locked} onPress={()=>setOpen(!open)}/>
      {open&&<Text selectable style={{color:theme.text,fontSize:16,lineHeight:26}}>{file.content}</Text>}
      <Button secondary label="Chép báo cáo KTNB" loading={copying} disabled={locked} onPress={()=>void copy()}/>
      <Button secondary label="Xuất báo cáo KTNB dạng văn bản" disabled={locked} loading={download.busy} onPress={()=>void download.run(async()=>file)}/>
    </>}
    {!!api&&comparisons.length>0&&<FileExportButton
      label="Tải Excel đối soát KTNB (.xlsx)"
      disabled={locked}
      load={signal=>api.exportWorkbook({
        filename:`himoto-doi-soat-ktnb-${report.id}`,
        headers:['Chỉ tiêu','PGD','App','Sổ','KTNB','KTNB - PGD','KTNB - Sổ','KTNB - App','Trạng thái','Giải trình'],
        rows:comparisons.map(row=>[
          row.label,
          row.pgd,
          row.app,
          row.book,
          row.actual,
          row.delta_pgd,
          row.delta,
          row.delta_app,
          row.unavailable?'Thiếu nguồn app':row.missing?'Chưa đủ':row.different?'Lệch':'Khớp',
          activeInput?.explanations[row.key]||'',
        ]),
      },signal)}
    />}
    {!!(error||download.error)&&<InlineError message={error||download.error}/>}
    {!!(message||download.message)&&<Text accessibilityLiveRegion="polite" style={{color:theme.muted,lineHeight:24}}>{message||download.message}</Text>}
  </Card>;
}
