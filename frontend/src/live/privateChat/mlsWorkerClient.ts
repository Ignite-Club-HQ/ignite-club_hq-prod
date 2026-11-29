import { PrivateChatError } from './scope';
import type { MlsWorkerOperation, MlsWorkerPort, MlsWorkerReply } from './workerProtocol';

const REQUEST_TIMEOUT_MS = 10_000;
const ENGINE_URL = '/wasm/ignite-dev-private-chat-948326ee25ba5f17.wasm';
let compiled: Promise<WebAssembly.Module | undefined> | undefined;
let compiledModule: WebAssembly.Module | undefined;

/** Compile the pinned engine once per app session; every fresh worker reuses it. */
export function prewarmPrivateChatEngine(): Promise<WebAssembly.Module | undefined> {
  compiled ??= (typeof WebAssembly === 'undefined' ? Promise.resolve(undefined)
    : WebAssembly.compileStreaming(fetch(ENGINE_URL)).then(module => (compiledModule = module), () => undefined));
  return compiled;
}

// Not imported by application code while the server/acceptance hold is active.
export class BrowserMlsWorker implements MlsWorkerPort {
  private readonly worker: Worker;
  private nextId = 0;
  private closed = false;
  private pending?: { id: number; resolve: (bytes: Uint8Array) => void; reject: (error: PrivateChatError) => void; cleanup: () => void };

  constructor() {
    this.worker = new Worker(new URL('../../../private-chat-mls/worker.mjs', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }: MessageEvent<MlsWorkerReply>) => {
      const pending = this.pending;
      if (!pending || data?.id !== pending.id) { this.dispose(new PrivateChatError('worker')); return; }
      if (!data.ok || !(data.bytes instanceof Uint8Array)) { this.dispose(new PrivateChatError('worker')); return; }
      this.pending = undefined;
      pending.cleanup();
      pending.resolve(data.bytes);
    };
    this.worker.onerror = () => this.dispose(new PrivateChatError('worker'));
    this.worker.onmessageerror = () => this.dispose(new PrivateChatError('worker'));
  }

  request(operation: MlsWorkerOperation, signal: AbortSignal): Promise<Uint8Array> {
    if (this.closed || signal.aborted) return Promise.reject(new PrivateChatError('session'));
    if (this.pending) { this.dispose(); return Promise.reject(new PrivateChatError('conflict')); }
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const abort = () => this.dispose();
      const timer = setTimeout(() => this.dispose(new PrivateChatError('worker')), REQUEST_TIMEOUT_MS);
      this.pending = { id, resolve, reject,
        cleanup: () => { clearTimeout(timer); signal.removeEventListener('abort', abort); } };
      signal.addEventListener('abort', abort, { once: true });
      // Already-compiled engine skips per-worker compilation; otherwise the worker fetches it.
      try { this.worker.postMessage({ id, operation, module: compiledModule }); } catch { this.dispose(new PrivateChatError('worker')); }

    });
  }

  dispose(reason = new PrivateChatError('session')): void {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    const pending = this.pending;
    this.pending = undefined;
    pending?.cleanup();
    pending?.reject(reason);
  }
}