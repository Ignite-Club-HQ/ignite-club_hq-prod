import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { usePitchSubAlertRun } from "./usePitchSubAlertRun";

const savedId = "12345678-1234-1234-1234-123456789abc";

describe("substitution alert plan identity", () => {
  it("retains the server plan ID when a shared match restores after the board opens", () => {
    const { result, rerender } = renderHook(({ active }) => usePitchSubAlertRun(active), {
      initialProps: { active: false },
    });
    const temporary = result.current.run.current.id;
    expect(temporary).not.toBe(savedId);
    act(() => result.current.restoreRun(true, savedId));
    rerender({ active: true });
    expect(result.current.run.current.id).toBe(savedId);
  });

  it("gives a genuinely new plan a fresh ID after the prior plan ends", () => {
    const { result, rerender } = renderHook(({ active }) => usePitchSubAlertRun(active, savedId), {
      initialProps: { active: true },
    });
    expect(result.current.run.current.id).toBe(savedId);
    rerender({ active: false });
    rerender({ active: true });
    expect(result.current.run.current.id).not.toBe(savedId);
  });
});
