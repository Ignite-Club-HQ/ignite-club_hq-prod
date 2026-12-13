import { useEffect, useRef, useState } from "react";

const NAME_LOAD_LIMIT_MS = 8_000;

/** Wait for named senders on the first page. Later scroll windows and
 * background renewals never replace the transcript. */
export function useInitialChatNames({
  enabled, scope, hasMessages, senderIds, isResolved, onRetry,
}: {
  enabled: boolean;
  scope: string;
  hasMessages: boolean;
  senderIds: readonly string[];
  isResolved: (id: string) => boolean;
  onRetry: () => void;
}) {
  const openedScope = useRef<string>();
  const [expiredScope, setExpiredScope] = useState<string>();
  const namesPending = senderIds.some(id => !isResolved(id));
  const waiting = enabled && hasMessages && namesPending && openedScope.current !== scope;
  const timedOut = waiting && expiredScope === scope;

  useEffect(() => {
    if (!enabled || !hasMessages || openedScope.current === scope) return;
    if (!waiting) {
      openedScope.current = scope;
      return;
    }
    if (timedOut) return;
    const timer = setTimeout(() => setExpiredScope(scope), NAME_LOAD_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [enabled, hasMessages, scope, waiting, timedOut]);

  return {
    waiting,
    timedOut,
    retry: () => {
      setExpiredScope(undefined);
      onRetry();
    },
  };
}
