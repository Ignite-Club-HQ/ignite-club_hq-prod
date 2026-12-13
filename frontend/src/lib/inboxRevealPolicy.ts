/** Display readiness only: cached rows never authorize destination reads. */
export function shouldBlockInboxReveal({
  online, icp, hasRows, loading, orderReady,
}: { online: boolean; icp: boolean; hasRows: boolean; loading: boolean; orderReady: boolean }) {
  if (!online || (icp && hasRows)) return false;
  return loading || !orderReady;
}

export function inboxDirectoriesPending(accountReady: boolean, directories: readonly boolean[]) {
  return !accountReady || directories.some(ready => !ready);
}

/** Authorised threads can appear before the rest of the inbox settles. */
export function shouldShowIcpInboxSkeleton({
  online, accountReady, hasVisibleThreads, directoriesPending, hasError,
}: { online: boolean; accountReady: boolean; hasVisibleThreads: boolean; directoriesPending: boolean; hasError: boolean }) {
  return online && (!accountReady || (!hasVisibleThreads && directoriesPending && !hasError));
}
