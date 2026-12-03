import { useEffect, useRef, useState } from "react";

const NAME_LOAD_LIMIT_MS = 8_000;

/** Hold the first transcript paint for the first viewport's speakers.
 * Later scroll windows and background renewals never replace the transcript. */
export function useInitialChatNames({
  enabled, scope, hasMessages, senderIds, isResolved,
}: {
  enabled: boolean;
  scope: string;
  hasMessages: boolean;
  senderIds: readonly string[];
  isResolved: (id: string) => boolean;
}) {
  const openedScope = useRef<string>();
  const [expiredScope, setExpiredScope] = useState<string>();
  const namesPending = senderIds.some(id => !isResolved(id));
  const waiting = enabled && hasMessages && namesPending && openedScope.current !== scope && expiredScope !== scope;

  useEffect(() => {
    if (!enabled || !hasMessages || openedScope.current === scope) return;
    if (!waiting) {
      openedScope.current = scope;
      return;
    }
    const timer = setTimeout(() => setExpiredScope(scope), NAME_LOAD_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [enabled, hasMessages, scope, waiting]);
  return waiting;
}
