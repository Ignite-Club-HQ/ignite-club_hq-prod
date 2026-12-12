import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { readEventDisplayNames, useEventAttendanceNameDemand } from "./eventDisplayEnrichment";

describe("event display enrichment", () => {
  it("starts adult reads before private child names resolve", async () => {
    let release: ((names: Map<string, string>) => void) | undefined;
    let profilesStarted = false;
    const pending = readEventDisplayNames(
      () => new Promise<Map<string, string>>(resolve => { release = resolve; }),
      async () => { profilesStarted = true; return [{ id: "adult-1" }]; },
    );
    expect(profilesStarted).toBe(true);
    release?.(new Map([["child-1", "Alex"]]));
    expect((await pending).profiles).toEqual([{ id: "adult-1" }]);
  });
  it("keeps available adult names when child unlocking fails", async () => {
    const result = await readEventDisplayNames(async () => { throw new Error("denied"); }, async () => [{ id: "adult-1" }]);
    expect(result.children.size).toBe(0);
    expect(result.profiles).toEqual([{ id: "adult-1" }]);
  });
});
describe("event attendance name demand", () => {
  it("leaves hidden names locked until the attendance area is near, then resets for a different event", () => {
    const callbacks: IntersectionObserverCallback[] = [];
    const disconnect = vi.fn();
    class Observer {
      observe = vi.fn();
      disconnect = disconnect;
      constructor(callback: IntersectionObserverCallback) { callbacks.push(callback); }
    }
    vi.stubGlobal("IntersectionObserver", Observer);
    try {
      const { result, rerender } = renderHook(
        ({ scope, dialog }) => useEventAttendanceNameDemand(scope, true, dialog),
        { initialProps: { scope: "event-a", dialog: false } },
      );
      act(() => result.current.attendanceRef(document.createElement("div")));
      const report = (observer: number, isIntersecting: boolean) => act(() =>
        callbacks[observer]([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver));
      report(0, false);
      expect(result.current.attendanceNamesNeeded).toBe(false);
      report(0, true);
      expect(result.current.attendanceNamesNeeded).toBe(true);

      rerender({ scope: "event-b", dialog: false });
      report(0, true);
      expect(result.current.attendanceNamesNeeded).toBe(false);
      rerender({ scope: "event-b", dialog: true });
      expect(result.current.attendanceNamesNeeded).toBe(true);
      expect(disconnect).toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
