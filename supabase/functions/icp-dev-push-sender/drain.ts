import type { DeliveryReport } from './delivery.ts';

/** Continue bounded batches while there is work. A thrown reserve, send or
 * settlement stops the drain before it asks for a continuation.
 */
export async function drainNativePush(
  runBatch: () => Promise<DeliveryReport>,
  rescan: () => boolean,
  now: () => number = Date.now,
  budgetMs = 20_000,
): Promise<{ batches: number; complete: boolean }> {
  const deadline = now() + budgetMs;
  let batches = 0;
  do {
    const report = await runBatch();
    batches++;
    const again = rescan();
    if (report.complete && !again) return { batches, complete: true };
  } while (now() < deadline);
  return { batches, complete: false };
}

type Drain = Awaited<ReturnType<typeof drainNativePush>>;
type NativeQueueRun = {
  runBatch: () => Promise<DeliveryReport>;
  requestContinuation: () => Promise<void>;
  onDrain: (report: Drain) => void;
  onError: (phase: 'drain' | 'continuation', error: unknown) => void;
};

/** Release the sender before requesting another queue-owned wake. An early
 * wake would be acknowledged as busy by the invocation that just ran out of time.
 */
export async function runNativePushQueues(
  queues: NativeQueueRun[], rescan: () => boolean, release: () => void, now: () => number = Date.now,
): Promise<void> {
  const pending: NativeQueueRun[] = [];
  try {
    for (const queue of queues) {
      try {
        const report = await drainNativePush(queue.runBatch, rescan, now);
        if (!report.complete) pending.push(queue);
        queue.onDrain(report);
      } catch (error) {
        queue.onError('drain', error);
      }
    }
  } finally {
    release();
  }
  await Promise.allSettled(pending.map(async queue => {
    try { await queue.requestContinuation(); }
    catch (error) { queue.onError('continuation', error); }
  }));
}
