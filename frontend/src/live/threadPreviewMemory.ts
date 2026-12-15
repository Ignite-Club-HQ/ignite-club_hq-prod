import type { FeatureBackendContext } from "./featureRouter";
import { onPrivateProfileSessionRetired } from "./privateProfileSession";

export type ThreadPreviewRef = Readonly<{ scope: string; sequence: string; revision: string; cacheOnly?: true }>;
type MessageVersion = { conversation_id: string; sequence: bigint; edited_at_ms?: [] | [bigint] };

const previews = new Map<string, string>();
const visibleUnlocks = new Map<string, () => Promise<void>>();
const queuedUnlocks = new Set<string>();
let activeUnlocks = 0;

function drainVisibleUnlocks() {
  while (activeUnlocks < 2 && queuedUnlocks.size) {
    const key = queuedUnlocks.values().next().value!;
    queuedUnlocks.delete(key);
    const unlock = visibleUnlocks.get(key);
    if (!unlock || previews.has(key)) continue;
    visibleUnlocks.delete(key);
    activeUnlocks++;
    void unlock().catch(() => undefined).finally(() => {
      activeUnlocks--;
      drainVisibleUnlocks();
    });
  }
}

export function rememberVisibleThreadUnlock(ref: ThreadPreviewRef, unlock: () => Promise<void>) {
  const key = previewKey(ref);
  if (visibleUnlocks.has(key)) return;
  visibleUnlocks.set(key, unlock);
  if (visibleUnlocks.size > 100) visibleUnlocks.delete(visibleUnlocks.keys().next().value!);
  drainVisibleUnlocks();
}

export function requestVisibleThreadUnlock(ref: ThreadPreviewRef) {
  const key = previewKey(ref);
  if (queuedUnlocks.size < 100 && !previews.has(key)) queuedUnlocks.add(key);
  drainVisibleUnlocks();
}
const listeners = new Set<() => void>();
const notify = () => { for (const listener of listeners) listener(); };

onPrivateProfileSessionRetired(() => {
  previews.clear();
  visibleUnlocks.clear();
  queuedUnlocks.clear();
  notify();
});

export function subscribeThreadPreviews(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function threadPreviewRef(ctx: FeatureBackendContext, row: MessageVersion): ThreadPreviewRef {
  const { host, canisterIds } = ctx.target;
  return {
    scope: JSON.stringify([ctx.identity.getPrincipal().toText(), host, canisterIds.identity_access,
      canisterIds.messaging_domain, canisterIds.pii_access_control, row.conversation_id]),
    sequence: row.sequence.toString(),
    revision: (row.edited_at_ms?.[0] ?? 0n).toString(),
  };
}

export function readThreadPreview(ref?: ThreadPreviewRef): string | undefined {
  return ref ? previews.get(previewKey(ref)) : undefined;
}

const previewKey = (ref: ThreadPreviewRef) => JSON.stringify([ref.scope, ref.sequence, ref.revision]);

export function rememberThreadPreview(ctx: FeatureBackendContext, row: MessageVersion, body: string) {
  const text = body.trim().slice(0, 300);
  if (!text) return;
  const key = previewKey(threadPreviewRef(ctx, row));
  if (previews.get(key) === text) return;
  previews.delete(key);
  previews.set(key, text);
  if (previews.size > 100) previews.delete(previews.keys().next().value!);
  notify();
}
