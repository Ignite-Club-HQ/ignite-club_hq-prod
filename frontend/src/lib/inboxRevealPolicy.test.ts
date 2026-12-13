import { describe, expect, it } from "vitest";
import { inboxDirectoriesPending, shouldBlockInboxReveal, shouldShowIcpInboxSkeleton } from "./inboxRevealPolicy";

describe("quiet cached inbox reveal", () => {
  it("shows existing ICP rows while fresh ordering is pending", () => {
    expect(shouldBlockInboxReveal({ online: true, icp: true, hasRows: true, loading: false, orderReady: false })).toBe(false);
  });
  it("does not turn a cold pending inbox into an empty result", () => {
    expect(shouldBlockInboxReveal({ online: true, icp: true, hasRows: false, loading: true, orderReady: false })).toBe(true);
  });
  it("preserves Supabase first-order readiness", () => {
    expect(shouldBlockInboxReveal({ online: true, icp: false, hasRows: true, loading: false, orderReady: false })).toBe(true);
  });
  it("shows offline saved rows without awaiting a network", () => {
    expect(shouldBlockInboxReveal({ online: false, icp: true, hasRows: true, loading: true, orderReady: false })).toBe(false);
  });
});
describe("progressive ICP inbox reveal", () => {
  const pending = { online: true, accountReady: true, directoriesPending: true, hasError: false };

  it("shows a confirmed thread while other directories and previews are still pending", () => {
    const directoriesPending = inboxDirectoriesPending(true, [true, false, false, false, false]);
    expect(directoriesPending).toBe(true);
    expect(shouldShowIcpInboxSkeleton({ ...pending, directoriesPending, hasVisibleThreads: true })).toBe(false);
  });

  it("continues loading when the current filter has no matching threads yet", () => {
    expect(shouldShowIcpInboxSkeleton({ ...pending, hasVisibleThreads: false })).toBe(true);
    expect(shouldShowIcpInboxSkeleton({
      ...pending,
      directoriesPending: inboxDirectoriesPending(true, [true, true, true, true, true]),
      hasVisibleThreads: false,
    })).toBe(false);
  });

  it("waits for account initialization and permits offline rows and online error recovery", () => {
    expect(shouldShowIcpInboxSkeleton({ ...pending, accountReady: false, hasVisibleThreads: true })).toBe(true);
    expect(shouldShowIcpInboxSkeleton({ ...pending, online: false, hasVisibleThreads: true })).toBe(false);
    expect(shouldShowIcpInboxSkeleton({ ...pending, hasError: true, hasVisibleThreads: false })).toBe(false);
  });
});
