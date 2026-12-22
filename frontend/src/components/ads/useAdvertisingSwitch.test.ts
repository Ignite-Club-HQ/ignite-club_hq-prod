import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ADVERTISING_KEY, ANDROID_AU_ADVERTISING, useAdvertisingSwitch } from "./useAdvertisingSwitch";

const read = vi.hoisted(() => vi.fn());
const on = JSON.stringify(ANDROID_AU_ADVERTISING);
vi.mock("@/live/appConfig", () => ({ readLiveAppConfig: read }));
beforeEach(() => { vi.useFakeTimers(); read.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("ignores a true value stored for older clients", async () => {
  read.mockImplementation(async (key: string) => key === "commercial_ads_enabled_v1" ? "true" : null);
  const hook = renderHook(() => useAdvertisingSwitch(true, "android"));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read).toHaveBeenCalledExactlyOnceWith("commercial_ads_enabled_v2");
  expect(hook.result.current).toBe(false);
});

it.each([null, "false", "true", '"true"', "android-au", '"ios-au"', "{}"])("rejects setting %j outside the Android rollout", async value => {
  read.mockResolvedValue(value);
  const hook = renderHook(() => useAdvertisingSwitch(true, "android"));
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read).toHaveBeenCalledWith(ADVERTISING_KEY);
  expect(hook.result.current).toBe(false);
});

it("requires a fresh response on foreground and ignores late replies", async () => {
  let finish!: (v: string) => void;
  read.mockResolvedValueOnce(on).mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(null);
  const hook = renderHook((active: boolean) => useAdvertisingSwitch(active, "android"), { initialProps: false });
  expect(read).not.toHaveBeenCalled();
  hook.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(hook.result.current).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(35_000));
  expect(hook.result.current).toBe(false);
  await act(async () => finish(on));
  expect(hook.result.current).toBe(false);
  hook.rerender(false);
  hook.rerender(true);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(read).toHaveBeenCalledTimes(3);
  expect(hook.result.current).toBe(false);
});

it("removes permission on remote stop or network failure", async () => {
  read.mockResolvedValueOnce(on).mockResolvedValueOnce("false")
    .mockResolvedValueOnce(on).mockRejectedValueOnce(new Error("offline"));
  const hook = renderHook(() => useAdvertisingSwitch(true, "android"));
  for (const [delay, expected] of [[1, true], [30_000, false], [30_000, true], [30_000, false]] as const) {
    await act(() => vi.advanceTimersByTimeAsync(delay));
    expect(hook.result.current).toBe(expected);
  }
});

it("requires the combined scope for iPhone and revokes it on an Android-only reply", async () => {
  read.mockResolvedValueOnce(on).mockResolvedValueOnce('"android-ios-au"').mockResolvedValueOnce(on);
  const hook = renderHook(() => useAdvertisingSwitch(true, "ios"));
  for (const [delay, expected] of [[1, false], [30_000, true], [30_000, false]] as const) {
    await act(() => vi.advanceTimersByTimeAsync(delay));
    expect(hook.result.current).toBe(expected);
  }
  expect(read.mock.calls).toEqual(Array.from({ length: 3 }, () => ["commercial_ads_scope_v3"]));
});
