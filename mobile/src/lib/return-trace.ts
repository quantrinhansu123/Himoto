// No background transport. Only fixed labels and short opaque codes travel on existing requests.
let network = 'other', build = '';
let newId: (() => string) | undefined;
export function configureReturnTrace(version: string | null, id: () => string) {
  build = version?.slice(0,8) || '';
  newId = id;
}
export function setReturnNetwork(type: string) {
  network = ['wifi','cellular','offline'].includes(type) ? type : 'other';
}
export function returnTrace(path: string, options: RequestInit) {
  const step = /\/returns\/settlement-preview$/.test(path) ? 'Đối chiếu thu chi' :
    /\/returns\/preview$/.test(path) ? 'Đối chiếu phí' :
    /\/returns$/.test(path) ? options.method==='POST' ? 'Xác nhận trả xe' : 'Tải lượt trả' :
    /^\/record-media\/contracts\/\d+\/return\//.test(path) ? options.method==='PUT' ? 'Lưu ảnh' : 'Tải hồ sơ ảnh' : '';
  if (!step || !newId) return null;
  const start = network, time = Date.now();
  const key = ((options.headers as Record<string,string>)?.['Idempotency-Key'] || newId()).slice(0,8);
  return {
    headers:{'X-Return-Trace':key,'X-Return-Build':build,'X-Return-Network':start},
    issue:()=>step+' · Mã '+key+' · '+Math.round((Date.now()-time)/1000)+'s · '+start+(start!==network?' → '+network:'')
  };
}
