import { randomUUID } from 'node:crypto';

type Step = 'auth' | 'body' | 'qr' | 'put' | 'head' | 'verify' | 'attach' | 'preview' | 'settle' | 'commit';
const shortId = (value: string | null) => value?.match(/^[0-9a-f]{8}(?:-[a-f0-9-]{27})?$/i)?.[0].slice(0,8);

// Only fixed labels, rounded durations and opaque correlation codes may reach the logs.
export function returnTiming(request: Request, operation: string) {
  const started = performance.now();
  let previous = started;
  const steps: Partial<Record<Step, number>> = {};
  const trace = shortId(request.headers.get('x-upload-id') || request.headers.get('idempotency-key') ||
    request.headers.get('x-return-trace')) || randomUUID().slice(0,8);
  const version = shortId(request.headers.get('x-return-build'));
  const net = request.headers.get('x-return-network') || '';
  const mark = (step: Step) => {
    const now = performance.now();
    steps[step] = Math.round(now - previous);
    previous = now;
  };
  function finish<T extends Response>(response:T) {
    const total = Math.round(performance.now() - started);
    response.headers.set('X-Return-Trace', trace);
    response.headers.set('Server-Timing', Object.entries({...steps,total}).map(([k,v])=>k+';dur='+v).join(', '));
    if (total >= 3000 || !response.ok || Math.random() < 0.02) {
      console.info('return_timing', { operation, trace, version, network: /^(wifi|cellular|offline|other)$/.test(net)?net:undefined,
        status:response.status, bytes:Number(request.headers.get('content-length')) || 0, total, steps });
    }
    return response;
  }
  return { mark, finish };
}
export type ReturnTiming = ReturnType<typeof returnTiming>;
