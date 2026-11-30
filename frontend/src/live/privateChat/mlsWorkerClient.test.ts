import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserMlsWorker } from './mlsWorkerClient';
import { PrivateChatError } from './scope';

class WorkerFixture {
  static instances: WorkerFixture[] = [];
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() { WorkerFixture.instances.push(this); }
}
beforeEach(() => { WorkerFixture.instances.length = 0; vi.stubGlobal('Worker', WorkerFixture); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('bounded disposable MLS worker client', () => {
  it('worker startup failure is not misclassified as an ended sign-in session', async () => {
    const client = new BrowserMlsWorker();
    const work = client.request({ kind: 'snapshot' }, new AbortController().signal);
    const rejection = expect(work).rejects.toMatchObject({ stage: 'worker' });
    WorkerFixture.instances[0].onerror?.();
    await rejection;
    expect(WorkerFixture.instances[0].terminate).toHaveBeenCalledTimes(1);
  });

  it('accepts only the exact pending response and returns isolated worker bytes', async () => {
    const client = new BrowserMlsWorker();
    const work = client.request({ kind: 'snapshot' }, new AbortController().signal);
    const worker = WorkerFixture.instances[0];
    expect(worker.postMessage).toHaveBeenCalledWith({ id: 1, operation: { kind: 'snapshot' } });
    worker.onmessage?.({ data: { id: 1, ok: true, bytes: new Uint8Array([1, 2]) } });
    await expect(work).resolves.toEqual(new Uint8Array([1, 2]));
    client.dispose();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('cancellation terminates the worker and rejects pending/late operations', async () => {
    const client = new BrowserMlsWorker(); const abort = new AbortController();
    const work = client.request({ kind: 'snapshot' }, abort.signal);
    const rejection = expect(work).rejects.toThrow(PrivateChatError);
    abort.abort(); await rejection;
    expect(WorkerFixture.instances[0].terminate).toHaveBeenCalledTimes(1);
    await expect(client.request({ kind: 'snapshot' }, new AbortController().signal)).rejects.toThrow();
  });

  it('unexpected response IDs discard the entire worker rather than exposing unbound output', async () => {
    const client = new BrowserMlsWorker();
    const work = client.request({ kind: 'snapshot' }, new AbortController().signal);
    const rejection = expect(work).rejects.toThrow();
    WorkerFixture.instances[0].onmessage?.({ data: { id: 2, ok: true, bytes: new Uint8Array([1]) } });
    await rejection;
    expect(WorkerFixture.instances[0].terminate).toHaveBeenCalledTimes(1);
  });

  it('hung requests close at ten seconds without an automatic worker retry', async () => {
    vi.useFakeTimers();
    const client = new BrowserMlsWorker();
    const work = client.request({ kind: 'snapshot' }, new AbortController().signal);
    const rejection = expect(work).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000); await rejection;
    expect(WorkerFixture.instances).toHaveLength(1);
    expect(WorkerFixture.instances[0].terminate).toHaveBeenCalledTimes(1);
  });

  it('concurrent mutation requests cannot share one mutable worker candidate', async () => {
    const client = new BrowserMlsWorker(); const signal = new AbortController().signal;
    const first = client.request({ kind: 'snapshot' }, signal);
    const rejection = expect(first).rejects.toThrow();
    await expect(client.request({ kind: 'snapshot' }, signal)).rejects.toThrow(); await rejection;
    expect(WorkerFixture.instances[0].postMessage).toHaveBeenCalledTimes(1);
    expect(WorkerFixture.instances[0].terminate).toHaveBeenCalledTimes(1);
  });
});