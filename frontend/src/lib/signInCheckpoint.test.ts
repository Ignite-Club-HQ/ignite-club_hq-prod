import { afterEach, expect, it, vi } from "vitest";
import { setSignInCheckpoint, signInCheckpoint } from "./signInCheckpoint";

afterEach(() => { vi.useRealTimers(); sessionStorage.clear(); });
it("only reports known stages, expires and clears on success", () => {
  vi.useFakeTimers();
  sessionStorage.setItem("ignite.ii.checkpoint", JSON.stringify(["unknown", Date.now()]));
  expect(signInCheckpoint()).toBeNull();
  setSignInCheckpoint("callback");
  expect(signInCheckpoint()).toContain("II-2");
  vi.advanceTimersByTime(600001);
  expect(signInCheckpoint()).toBeNull();
  setSignInCheckpoint("account");
  expect(signInCheckpoint()).toContain("II-3");
  setSignInCheckpoint(null);
  expect(signInCheckpoint()).toBeNull();
});
