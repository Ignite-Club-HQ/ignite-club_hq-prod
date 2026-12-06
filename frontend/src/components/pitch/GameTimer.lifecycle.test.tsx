import { act, createRef } from "react";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GameTimer, { type GameTimerRef } from "./GameTimer";
import type { ServerTimer, TimerReadResponse } from "@/lib/serverTimer";

const server = vi.hoisted(() => ({
  read: vi.fn<() => Promise<TimerReadResponse>>(),
  send: vi.fn(),
}));

vi.mock("@/lib/serverTimer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/serverTimer")>();
  return {
    ...actual,
    readServerTimer: server.read,
    sendTimerEvent: server.send,
  };
});

vi.mock("@/hooks/useWakeLock", () => ({ useWakeLock: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  requestNotificationPermission: vi.fn().mockResolvedValue(undefined),
  showBrowserNotification: vi.fn(),
}));
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  },
}));

const NOW = Date.UTC(2026, 6, 25, 10, 0, 0);
const icpMode = process.env.IGNITE_TEST_BACKEND_MODE === 'icp';
vi.mock('@/live/authBackendMode', () => ({ resolveAuthBackend: () => process.env.IGNITE_TEST_BACKEND_MODE === 'icp' ? 'icp' : 'supabase' }));

const snapshot = (
  elapsedSeconds: number,
  overrides: Partial<ServerTimer> = {},
): ServerTimer => ({
  schema_version: 2,
  current_half: 1,
  minutes_per_half: 40,
  half_started_at: new Date(NOW - elapsedSeconds * 1000).toISOString(),
  half_paused_at: new Date(NOW).toISOString(),
  accumulated_pause_ms: 0,
  is_running: false,
  is_game_finished: false,
  half_ended_at: null,
  last_event_at: new Date(NOW).toISOString(),
  ...overrides,
});

const response = (timer: ServerTimer): TimerReadResponse => ({
  found: true,
  row_id: "local-row",
  team_id: "team-a",
  timer_state: timer,
  elapsed_seconds: 0,
  server_now: new Date(NOW).toISOString(),
});

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("GameTimer lock, background and hydration lifecycle", () => {
  it.runIf(icpMode)('persists a confirmed linked-match start before slow startup reads finish', async () => {
    let finishRead: (value: TimerReadResponse) => void = () => {};
    const slowRead = new Promise<TimerReadResponse>(resolve => { finishRead = resolve; });
    server.read.mockReturnValue(slowRead);
    server.send.mockResolvedValue({ ok: true, row_id: 'fixture-exact', timer_state: snapshot(0, { is_running: true, half_paused_at: null }), elapsed_seconds: 0, server_now: new Date(NOW).toISOString() });
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" eventId="fixture-exact" minutesPerHalf={40} compact />);
    await settle();
    await act(async () => { ref.current?.toggleTimer(); });
    await settle();
    expect(ref.current?.isRunning()).toBe(true);
    expect(JSON.parse(localStorage.getItem('pitch-board-timer-state-team-team-a') ?? '{}').isRunning).toBe(true);
    expect(server.send).toHaveBeenCalledExactlyOnceWith({ teamId: 'team-a', eventId: 'fixture-exact', event: 'start_half', minutesPerHalf: 40 });
    finishRead(response(snapshot(0, { last_event_at: new Date(NOW - 1000).toISOString() })));
    await settle();
    expect(ref.current?.isRunning()).toBe(true);
  });

  it.runIf(icpMode)("persists a confirmed reset of the exact linked match before an older startup read finishes", async () => {
    const eventId = "fixture-exact";
    const timerKey = "pitch-board-timer-state-team-team-a";
    localStorage.setItem(timerKey, JSON.stringify({
      teamId: "team-a", eventId, minutesPerHalf: 40, currentHalf: 2,
      elapsedSeconds: 480, isRunning: false, lastUpdateTime: NOW,
    }));
    let finishRead!: (value: TimerReadResponse) => void;
    server.read.mockReturnValue(new Promise(resolve => { finishRead = resolve; }));
    const reset = snapshot(0, {
      half_started_at: null, half_paused_at: null, last_event_at: new Date(NOW + 1).toISOString(),
    });
    server.send.mockResolvedValue({ ...response(reset), ok: true });
    const ref = createRef<GameTimerRef>();
    const view = render(<GameTimer ref={ref} teamId="team-a" eventId={eventId} minutesPerHalf={40} compact />);
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(480);

    await act(async () => { await ref.current?.resetTimer(); });
    finishRead(response(snapshot(480, { current_half: 2 })));
    await settle();

    expect(server.send).toHaveBeenCalledExactlyOnceWith({
      teamId: "team-a", eventId, event: "reset", minutesPerHalf: 40,
    });
    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(ref.current?.getCurrentHalf()).toBe(1);
    expect(ref.current?.isRunning()).toBe(false);
    expect(JSON.parse(localStorage.getItem(timerKey) ?? "{}")).toMatchObject({
      eventId, elapsedSeconds: 0, currentHalf: 1, isRunning: false, isGameFinished: false,
    });

    view.unmount();
    server.read.mockResolvedValue(response(reset));
    render(<GameTimer ref={ref} teamId="team-a" eventId={eventId} minutesPerHalf={40} compact />);
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(0);
  });

  it.runIf(icpMode)("resets an unlinked team clock without writing to a match", async () => {
    server.read.mockResolvedValue({ found: false, server_now: new Date(NOW).toISOString() });
    const timerKey = "pitch-board-timer-state-team-team-a";
    localStorage.setItem(timerKey, JSON.stringify({
      teamId: "team-a", eventId: null, minutesPerHalf: 40, currentHalf: 2,
      elapsedSeconds: 480, isRunning: true, lastUpdateTime: NOW,
    }));
    const ref = createRef<GameTimerRef>();
    const view = render(<GameTimer ref={ref} teamId="team-a" eventId={null} minutesPerHalf={40} compact />);
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(480);
    expect(ref.current?.isRunning()).toBe(true);

    await act(async () => { await ref.current?.resetTimer(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(server.send).not.toHaveBeenCalled();
    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(ref.current?.getCurrentHalf()).toBe(1);
    expect(ref.current?.isRunning()).toBe(false);
    expect(JSON.parse(localStorage.getItem(timerKey) ?? "{}")).toMatchObject({
      eventId: null, elapsedSeconds: 0, currentHalf: 1, isRunning: false,
    });

    view.unmount();
    render(<GameTimer ref={ref} teamId="team-a" eventId={null} minutesPerHalf={40} compact />);
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(0);
  });

  it.runIf(icpMode)("ignores a reset acknowledgement after relinking the board", async () => {
    server.read.mockResolvedValue(response(snapshot(480)));
    let confirm!: (value: TimerReadResponse) => void;
    server.send.mockReturnValue(new Promise(resolve => { confirm = resolve; }));
    const ref = createRef<GameTimerRef>();
    const timer = (eventId: string) => <GameTimer ref={ref} teamId="team-a" eventId={eventId} minutesPerHalf={40} compact />;
    const view = render(timer("first-match"));
    await settle();
    let reset!: Promise<boolean>;
    act(() => { reset = ref.current!.resetTimer(); });

    server.read.mockResolvedValue(response(snapshot(120)));
    view.rerender(timer("second-match"));
    await settle();
    await act(async () => {
      confirm(response(snapshot(0, {
        half_started_at: null, half_paused_at: null, last_event_at: new Date(NOW + 1).toISOString(),
      })));
      expect(await reset).toBe(false);
    });

    expect(server.send).toHaveBeenCalledExactlyOnceWith({
      teamId: "team-a", eventId: "first-match", event: "reset", minutesPerHalf: 40,
    });
    expect(ref.current?.getElapsedSeconds()).toBe(120);
  });

  it.runIf(!icpMode).each(["email-fixture", null])("resets the email-mode team clock with link %s", async eventId => {
    const teamId = "b7982274-3c19-4d29-83ab-247995ec9067";
    const live = response(snapshot(480, { current_half: 2 }));
    server.read.mockResolvedValue(live);
    server.send.mockResolvedValue({ ok: true, ...response(snapshot(0, {
      half_started_at: null, half_paused_at: null, last_event_at: new Date(NOW + 1).toISOString(),
    })) });
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId={teamId} eventId={eventId} minutesPerHalf={40} compact />);
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(480);

    await act(async () => { expect(await ref.current?.resetTimer(30)).toBe(true); });
    window.dispatchEvent(new Event("focus"));
    await settle();

    expect(server.send).toHaveBeenCalledExactlyOnceWith({ teamId, eventId, event: "reset", minutesPerHalf: 30 });
    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(ref.current?.getCurrentHalf()).toBe(1);
    expect(ref.current?.isRunning()).toBe(false);
  });
  it.runIf(icpMode)('reads a newer peer clock while open without sending a timer command', async () => {
    server.read.mockResolvedValue(response(snapshot(60)));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact readOnly />);
    await settle();
    server.read.mockResolvedValue(response(snapshot(90, { last_event_at: new Date(NOW + 1000).toISOString() })));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(ref.current?.getElapsedSeconds()).toBe(90);
    expect(server.send).not.toHaveBeenCalled();
  });
  it.runIf(icpMode)("observes the canister's half-time stop once without a client timer write", async () => {
    server.read.mockResolvedValue(response(snapshot(39 * 60 + 58, { is_running: true, half_paused_at: null })));
    const ref = createRef<GameTimerRef>();
    const onHalfChange = vi.fn(() => expect(ref.current?.getElapsedSeconds()).toBe(0));
    render(<GameTimer ref={ref} teamId="team-a" eventId="fixture-exact" compact onHalfChange={onHalfChange} />);
    await settle();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(ref.current?.getElapsedSeconds()).toBe(40 * 60);
    expect(server.send).not.toHaveBeenCalled();

    const stoppedAt = new Date(NOW + 2000).toISOString();
    server.read.mockResolvedValue(response(snapshot(39 * 60 + 58, {
      half_paused_at: stoppedAt,
      half_ended_at: stoppedAt,
      last_event_at: stoppedAt,
    })));
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(ref.current?.isRunning()).toBe(false);
    expect(ref.current?.getCurrentHalf()).toBe(2);
    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(onHalfChange).toHaveBeenCalledExactlyOnceWith(2, "live");
    expect(server.send).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.clear();
    server.read.mockReset();
    server.send.mockReset();
    server.send.mockResolvedValue({
      ok: true,
      row_id: "local-row",
      timer_state: snapshot(0),
      elapsed_seconds: 0,
      server_now: new Date(NOW).toISOString(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("hydrates a sixteen-minute server timer without briefly replacing it with zero", async () => {
    server.read.mockResolvedValue(response(snapshot(16 * 60)));
    const ref = createRef<GameTimerRef>();

    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBe(16 * 60);
    expect(ref.current?.getCurrentHalf()).toBe(1);
  });

  it("must never move a live timer backwards when a resume read returns a stale zero snapshot", async () => {
    server.read.mockResolvedValue(response(snapshot(16 * 60)));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(16 * 60);

    server.read.mockResolvedValue(response(snapshot(0)));
    window.dispatchEvent(new Event("focus"));
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBeGreaterThanOrEqual(16 * 60);
  });

  it("accepts a newer authoritative snapshot after the phone resumes", async () => {
    server.read.mockResolvedValue(response(snapshot(16 * 60)));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    server.read.mockResolvedValue(response(snapshot(21 * 60, {
      last_event_at: new Date(NOW + 60_000).toISOString(),
    })));
    window.dispatchEvent(new Event("pageshow"));
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBe(21 * 60);
  });

  it("recovers the full uncapped lock duration from local storage when the server is unavailable", async () => {
    server.read.mockResolvedValue({ found: false, server_now: new Date(NOW).toISOString() });
    localStorage.setItem("pitch-board-timer-state-team-team-a", JSON.stringify({
      schema_version: 2,
      minutesPerHalf: 40,
      currentHalf: 1,
      elapsedSeconds: 16 * 60,
      isRunning: true,
      lastUpdateTime: NOW - 5 * 60 * 1000,
      teamId: "team-a",
      teamName: "Synthetic",
    }));
    const ref = createRef<GameTimerRef>();

    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBe(21 * 60);
    expect(ref.current?.isRunning()).toBe(true);
  });

  it("never hydrates another team's active timer into the current pitch board", async () => {
    server.read.mockResolvedValue({ found: false, server_now: new Date(NOW).toISOString() });
    localStorage.setItem("pitch-board-timer-state", JSON.stringify({
      minutesPerHalf: 40,
      currentHalf: 1,
      elapsedSeconds: 16 * 60,
      isRunning: true,
      lastUpdateTime: NOW,
      teamId: "team-b",
    }));
    const ref = createRef<GameTimerRef>();

    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(ref.current?.isRunning()).toBe(false);
  });

  it("does not resurrect a manually reset timer from elapsed wall time", async () => {
    server.read.mockResolvedValue({ found: false, server_now: new Date(NOW).toISOString() });
    localStorage.setItem("pitch-board-timer-state-team-team-a", JSON.stringify({
      schema_version: 2,
      minutesPerHalf: 40,
      currentHalf: 1,
      elapsedSeconds: 0,
      isRunning: false,
      lastUpdateTime: NOW - 30 * 60 * 1000,
      teamId: "team-a",
      manualReset: true,
    }));
    const ref = createRef<GameTimerRef>();

    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(ref.current?.isRunning()).toBe(false);
  });

  it("credits real wall-clock time when interval callbacks are throttled", async () => {
    server.read.mockImplementation(async () => ({ ...response(snapshot(16 * 60, {
      is_running: true,
      half_paused_at: null,
    })), server_now: new Date(Date.now()).toISOString() }));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBe(16 * 60);
    await act(async () => {
      // Model a WebView that delivers one late callback rather than five
      // reliable one-second callbacks.
      vi.advanceTimersByTime(5_000);
    });
    expect(ref.current?.getElapsedSeconds()).toBe(16 * 60 + 5);
  });

  it("uses server time rather than a device clock that is two minutes slow", async () => {
    const serverNow = NOW + 2 * 60 * 1000;
    const value = snapshot(0, {
      is_running: true,
      half_paused_at: null,
      half_started_at: new Date(serverNow - 16 * 60 * 1000).toISOString(),
      last_event_at: new Date(serverNow - 16 * 60 * 1000).toISOString(),
    });
    server.read.mockResolvedValue({ ...response(value), server_now: new Date(serverNow).toISOString() });
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getElapsedSeconds()).toBe(16 * 60);
  });

  it("does not advance a paused timer while the phone is locked", async () => {
    const paused = snapshot(16 * 60);
    server.read.mockResolvedValue(response(paused));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    await act(async () => {
      vi.advanceTimersByTime(10 * 60 * 1000);
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(16 * 60);
    expect(ref.current?.isRunning()).toBe(false);
  });

  it("maps an authoritative end-of-first-half snapshot to the halftime UI", async () => {
    server.read.mockResolvedValue(response(snapshot(40 * 60, {
      current_half: 1,
      is_running: false,
      half_paused_at: null,
      half_ended_at: new Date(NOW).toISOString(),
    })));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getCurrentHalf()).toBe(2);
    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(ref.current?.isRunning()).toBe(false);
  });

  it("hydrates full time without restarting or wrapping the second half", async () => {
    server.read.mockResolvedValue(response(snapshot(40 * 60, {
      current_half: 2,
      is_running: false,
      is_game_finished: true,
      half_paused_at: null,
      half_ended_at: new Date(NOW).toISOString(),
    })));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    expect(ref.current?.getCurrentHalf()).toBe(2);
    expect(ref.current?.getElapsedSeconds()).toBe(40 * 60);
    expect(ref.current?.isGameFinished()).toBe(true);
    expect(ref.current?.isRunning()).toBe(false);
  });

  it("accepts a newer explicit reset but rejects an old zero row", async () => {
    const live = snapshot(16 * 60, { last_event_at: new Date(NOW).toISOString() });
    server.read.mockResolvedValue(response(live));
    const ref = createRef<GameTimerRef>();
    render(<GameTimer ref={ref} teamId="team-a" compact />);
    await settle();

    server.read.mockResolvedValue(response(snapshot(0, {
      half_started_at: null,
      half_paused_at: null,
      last_event_at: new Date(NOW - 60_000).toISOString(),
    })));
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(16 * 60);

    server.read.mockResolvedValue(response(snapshot(0, {
      half_started_at: null,
      half_paused_at: null,
      last_event_at: new Date(NOW + 60_000).toISOString(),
    })));
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(ref.current?.getElapsedSeconds()).toBe(0);
    expect(ref.current?.isRunning()).toBe(false);
  });
});
