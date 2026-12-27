// Use recent upload behaviour, not the radio type. Keep only a short-lived
// estimate in memory. No files, endpoints, credentials or record IDs are stored.
export interface TransferSample {
  loaded: number;
  total: number;
  speed: number;
  slow: boolean;
  waiting: boolean;
}
export type ReportTransfer = (sample: TransferSample) => void;
let slowUntil = 0;
export function slowUplink() { return Date.now() < slowUntil; }
export function photoDeadline(bytes: number) {
  // Allow a 128 Kbit/s link, plus time for signing/storage acknowledgement.
  return Math.min(180000, Math.max(90000, Math.ceil(bytes / 16000) * 1000 + 25000));
}
export function transferLabel(sample: TransferSample) {
  const rate = sample.speed ? ` · ${Math.max(1,Math.round(sample.speed / 1024))} KB/s` : '';
  if (sample.waiting) return sample.slow ? 'Mạng hoặc máy chủ phản hồi chậm · Đang chờ xác nhận, không cần gửi lại' : 'Đã chuyển dữ liệu · Chờ máy chủ xác nhận';
  const percent = Math.floor(100 * sample.loaded / sample.total);
  return `${sample.slow ? 'Đường truyền chậm · ' : ''}Đang tải ${percent}%${rate}`;
}

// Only for image bodies. A transfer completing never counts as a saved photo:
// the caller must still validate the response and commit its original receipt.
export function transferPhoto(url:string, init:RequestInit, bytes:number, report:ReportTransfer):Promise<Response> {
  if (typeof XMLHttpRequest === 'undefined') return fetch(url,init);
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest();
    let start=Date.now(),last=start,loaded=0,reported=0,finished=false;
    const sample=()=>{
      if(finished) return;
      const now=Date.now(),elapsed=now-start;
      const speed=elapsed>=700 && loaded ? Math.round(loaded*1000/elapsed) : 0;
      const waiting=loaded>=bytes;
      // Native sockets can buffer the entire body immediately on a slow link.
      // A stalled acknowledgement reduces concurrency too, without blaming the radio.
      const slow=now-last>=8000 || (!waiting && elapsed>4000 && speed>0 && speed<65536);
      if(slow) slowUntil=now+90000;
      reported=now;
      report({loaded,total:bytes,speed,slow,waiting});
    };
    const cleanup=()=>{
      finished=true;
      clearInterval(timer);
      init.signal?.removeEventListener('abort',abort);
    };
    const fail=(message='Chưa xác nhận tải ảnh. Kiểm tra kết nối mạng và thử lại.')=>{
      if(finished)return;
      cleanup();
      reject(new Error(message));
    };
    const abort=()=>{xhr.abort();fail('Đã dừng tải ảnh. Tệp vẫn được giữ để thử lại.');};
    const timer=setInterval(sample,2000);
    try{
      if(init.signal?.aborted){fail('Đã dừng tải ảnh. Tệp vẫn được giữ để thử lại.');return;}
      xhr.open(init.method || 'POST',url);
      xhr.withCredentials=init.credentials==='include';
      xhr.timeout=photoDeadline(bytes);
      new Headers(init.headers).forEach((value,key)=>xhr.setRequestHeader(key,value));
      xhr.upload.onprogress=e=>{
        if(finished || e.total<=0 || e.loaded<0)return;
        const next=Math.round(bytes*Math.min(1,e.loaded/e.total));
        if(next>loaded){last=Date.now();loaded=next;}
        if(last-reported>=200 || loaded>=bytes)sample();
      };
      xhr.onabort=()=>fail('Đã dừng tải ảnh. Tệp vẫn được giữ để thử lại.');
      xhr.onerror=()=>fail('Mất kết nối mạng khi tải ảnh. Tệp vẫn được giữ để thử lại khi có mạng.');
      xhr.ontimeout=()=>fail('Mạng hoặc kho ảnh phản hồi quá lâu. Đối chiếu lại ảnh đã lưu trước khi gửi lại.');
      xhr.onload=()=>{
        if(finished)return;
        if(xhr.status<200 || xhr.status>599 ||
          (init.redirect==='error' && xhr.responseURL && xhr.responseURL!==url)){fail();return;}
        cleanup();
        if(Date.now()-start>8000)slowUntil=Date.now()+90000;
        try {
          resolve(new Response(xhr.responseText || null,{status:xhr.status,headers:{'Content-Type':'application/json'}}));
        } catch(error) { reject(error); }
      };
      init.signal?.addEventListener('abort',abort,{once:true});
      start=last=Date.now();
      sample();
      xhr.send(init.body as XMLHttpRequestBodyInit);
    } catch(error){ cleanup();reject(error); }
  });
}
