import { PrivateChatError } from './scope';
import type { MlsWorkerOperation, MlsWorkerPort, MlsWorkerReply } from './workerProtocol';

const REQUEST_TIMEOUT_MS = 10_000;

// Not imported by application code while the server/acceptance hold is active.
export class BrowserMlsWorker implements MlsWorkerPort {
  private readonly worker: Worker;
  private nextId = 0;
  private closed = false;
  private pending?: { id: number; resolve: (bytes: Uint8Array) => void; reject: () => void; cleanup: () => void };

  constructor() {
    this.worker = new Worker(new URL('../../../private-chat-mls/worker.mjs', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }: MessageEvent<MlsWorkerReply>) => {
      const pending = this.pending;
      if (!pending || data?.id !== pending.id) { this.dispose(); return; }
      if (!data.ok || !(data.bytes instanceof Uint8Array)) { this.dispose(); return; }
      this.pending = undefined;
      pending.cleanup();
      pending.resolve(data.bytes);
    };
    this.worker.onerror = () => this.dispose();
    this.worker.onmessageerror = () => this.dispose();
  }

  request(operation: MlsWorkerOperation, signal: AbortSignal): Promise<Uint8Array> {
    if (this.closed || signal.aborted) return Promise.reject(new PrivateChatError('session'));
    if (this.pending) { this.dispose(); return Promise.reject(new PrivateChatError('conflict')); }
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const abort = () => this.dispose();
      const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
      this.pending = { id, resolve, reject: () => reject(new PrivateChatError('session')),
        cleanup: () => { clearTimeout(timer); signal.removeEventListener('abort', abort); } };
      signal.addEventListener('abort', abort, { once: true });
      try { this.worker.postMessage({ id, operation }); } catch { this.dispose(); }
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    const pending = this.pending;
    this.pending = undefined;
    pending?.cleanup();
    pending?.reject();
  }
}