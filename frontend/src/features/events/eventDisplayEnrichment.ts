import { useEffect, useState } from "react";

/** Display enrichment must never hold authorized attendance behind private names. */
export async function readEventDisplayNames<P>(
  readChildren: () => Promise<Map<string, string>>,
  readProfiles: () => Promise<P[]>,
): Promise<{ children: Map<string, string>; profiles: P[] }> {
  const [children, profiles] = await Promise.all([
    readChildren().catch(() => new Map<string, string>()),
    readProfiles().catch(() => [] as P[]),
  ]);
  return { children, profiles };
}

/** Start enrichment once the attendance area approaches the viewport or a
 * dialog asks for its names. A different event or account gets a fresh gate. */
export function useEventAttendanceNameDemand(scope: string, enabled: boolean, dialogOpen: boolean) {
  const [node, attendanceRef] = useState<HTMLDivElement | null>(null);
  const [visibleScope, setVisibleScope] = useState<string>();
  const hasBeenVisible = visibleScope === scope;
  useEffect(() => {
    if (!enabled || !node || hasBeenVisible) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisibleScope(scope);
      return;
    }
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (active && entries.some(entry => entry.isIntersecting)) {
        setVisibleScope(scope);
        observer.disconnect();
      }
    }, { rootMargin: "300px 0px" });
    observer.observe(node);
    return () => { active = false; observer.disconnect(); };
  }, [enabled, node, hasBeenVisible, scope]);
  return { attendanceRef, attendanceNamesNeeded: enabled && (hasBeenVisible || dialogOpen) };
}
