type Progress = (text: string) => void;
type Receipt = { id: string };

export function explanationPage(status: string, cursor: string) {
  const params = new URLSearchParams({ paged: '1' });
  if (status) params.set('status', status);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}

// Native fetch and browser fetch don't expose upload progress. Preserve the API client's
// authorization, timeout and refresh handling and let the platform build the multipart boundary.
export function uploadExplanation(progress: Progress) {
  return (url: string, init: RequestInit): Promise<Response> => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const failed = () => reject(Object.assign(new Error('Kết nối bị gián đoạn khi gửi giải trình.'), { status: 0 }));
    if (init.signal?.aborted) return failed();
    xhr.open('POST', url);
    xhr.withCredentials = false;
    xhr.timeout = 60000;
    new Headers(init.headers).forEach((value, name) => xhr.setRequestHeader(name, value));
    xhr.upload.onprogress = event => {
      if (event.total > 0) progress(event.loaded >= event.total ? 'Đang chờ máy chủ xác nhận…'
        : `Đang tải lên ${Math.floor(event.loaded * 100 / event.total)}%`);
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = failed;
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status > 599) return failed();
      resolve(new Response(xhr.responseText || null, { status: xhr.status, headers: { 'Content-Type': 'application/json' } }));
    };
    xhr.onloadend = () => init.signal?.removeEventListener('abort', abort);
    init.signal?.addEventListener('abort', abort, { once: true });
    xhr.send(init.body as FormData);
  });
}

export async function deliverExplanation(
  send: () => Promise<Receipt>, lookup: () => Promise<Receipt | null>, progress: Progress,
  retrying = false, signal?: AbortSignal,
) {
  async function check() {
    progress('Đang kiểm tra máy chủ đã nhận giải trình chưa…');
    try { return await lookup(); }
    catch (error) {
      if ([401, 403].includes((error as {status?: number})?.status ?? 0)) throw error;
      return null;
    }
  }
  if (retrying) {
    const receipt = await check();
    if (receipt) return receipt;
  }
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new Error('Đã dừng gửi giải trình.');
    progress(attempt ? 'Đang gửi lại lần 2/2…' : 'Đang gửi giải trình…');
    try { return await send(); }
    catch (error) {
      const status = (error as {status?: number})?.status;
      if (signal?.aborted || status == null || (status !== 0 && status !== 408 && status < 500)) throw error;
      if (!attempt) await new Promise(resolve => setTimeout(resolve, 1000));
      if (signal?.aborted) throw error;
      const receipt = await check();
      if (receipt) return receipt;
      if (attempt) throw error;
    }
  }
}
