import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import GlobalSubMonitor from "./GlobalSubMonitor";
import { PITCH_STATE_KEY, TIMER_STORAGE_KEY, type PitchBoardState, type Player, type SubstitutionEvent } from "./types";
import { getSubTotalSeconds } from "./autoSubHelpers";

vi.mock("./GameTimer", () => ({ playSubAlertBeep: vi.fn(), playTimerBeep: vi.fn() }));
const alerts = vi.hoisted(() => ({ user: null as null | { id: string }, sync: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useOptionalAuth: () => ({ user: alerts.user }) }));
vi.mock("@/live/authBackendMode", () => ({ resolveAuthBackend: () => alerts.user ? "icp" : "supabase" }));
vi.mock("@/lib/icpPitchSubSchedule", () => ({ syncIcpPitchSubSchedule: alerts.sync }));
vi.mock("@/hooks/useGameStats", () => ({ useGameStats: () => ({ savePartialGameStats: vi.fn() }) }));
vi.mock("@/hooks/usePitchBoardNotifications", () => ({
  usePitchBoardNotifications: () => ({ pitchBoardNotificationsEnabled: false }),
}));
vi.mock("@capacitor/app", () => ({
  App: { addListener: vi.fn(async () => ({ remove: vi.fn() })) },
}));
vi.mock("./SubConfirmDialog", () => ({
  default: ({ open, substitution, batchSubstitutions }: {
    open: boolean; substitution: SubstitutionEvent | null; batchSubstitutions: SubstitutionEvent[];
  }) => open ? <div role="dialog">{[substitution, ...batchSubstitutions].map(move => move?.playerIn.id).join(",")}</div> : null,
}));

const baseTime = Date.UTC(2026, 11, 6, 10);
const players: Player[] = ["A", "B", "C", "D", "E"].map((id, index) => ({
  id, name: id, position: index < 3 ? { x: 10 + index * 20, y: 50 } : null,
  currentPitchPosition: index < 3 ? "MID" : undefined, minutesPlayed: index < 3 ? 100 : 0,
}));

function schedule(secondTime = 250) {
  return [
    { half: 1 as const, time: 150, playerOut: players[0], playerIn: players[3] },
    { half: 1 as const, time: secondTime, playerOut: players[1], playerIn: players[4] },
  ];
}

function seed(plan: SubstitutionEvent[]) {
  const pitch: PitchBoardState = {
    teamId: "resume-team", players, teamSize: "3", selectedFormation: 0, ballPosition: { x: 50, y: 50 },
    autoSubActive: true, autoSubPaused: false, autoSubPlan: plan, mockMode: false,
    lastUpdateTime: baseTime, lastTimerSeconds: 100,
    autoSubPlanSettings: {
      rotationSpeed: 1, disableBatchSubs: false, disablePositionSwaps: false,
      rotateGkAtHalftime: false, maxSpreadMinutes: 2, advancedOverrides: { practicalSchedule: {} },
    },
  };
  localStorage.setItem(PITCH_STATE_KEY, JSON.stringify(pitch));
  localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify({
    teamId: pitch.teamId, elapsedSeconds: 100, currentHalf: 1, minutesPerHalf: 10,
    lastUpdateTime: baseTime, isRunning: true, soundEnabled: false,
  }));
}
const savedPitch = () => JSON.parse(localStorage.getItem(PITCH_STATE_KEY)!) as PitchBoardState;

describe("Auto Subs when the Pitch Board is closed", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    alerts.user = null;
    alerts.sync.mockClear();
    vi.setSystemTime(baseTime);
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
  });

  it("hands an acknowledged second-half start to ICP scheduling even if Android locks during the clock call", () => {
    alerts.user = { id: "owner" };
    seed([...schedule(), { ...schedule()[0], half: 2, time: 120 }]);
    render(<GlobalSubMonitor />);
    const timer = JSON.parse(localStorage.getItem(TIMER_STORAGE_KEY)!);
    localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify({ ...timer, currentHalf: 2, elapsedSeconds: 0 }));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    try {
      act(() => window.dispatchEvent(new CustomEvent("game-state-changed", { detail: { source: "timer-widget" } })));
      expect(alerts.sync).toHaveBeenLastCalledWith("owner", expect.objectContaining({ teamId: "resume-team" }),
        expect.objectContaining({ currentHalf: 2, elapsedSeconds: 0, isRunning: true }), "monitor");
    } finally {
      visibility.mockRestore();
    }
  });

  it("replans on cold open without combining overdue windows or changing the live lineup", () => {
    const plan = schedule();
    seed(plan);
    vi.setSystemTime(baseTime + 155_000);
    render(<GlobalSubMonitor />);
    expect(screen.queryByRole("dialog")).toBeNull();
    const repaired = savedPitch();
    expect(repaired.autoSubPlan.slice(0, 2)).toEqual(plan.map(move => ({ ...move, executed: true, skipped: true })));
    expect(repaired.players.map(player => player.position)).toEqual(players.map(player => player.position));
    expect(repaired.players.map(player => player.minutesPlayed)).toEqual([255, 255, 255, 0, 0]);
    expect(repaired.lastTimerSeconds).toBe(255);
    const future = repaired.autoSubPlan.filter(move => !move.executed);
    expect(future.length).toBeGreaterThan(0);
    expect(future.every(move => getSubTotalSeconds(move, 600) > 255)).toBe(true);

    act(() => window.dispatchEvent(new Event("open-sub-confirmation")));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(savedPitch()).toEqual(repaired);
  });

  it("repairs missed windows when the user opens a stale push alert", () => {
    const plan = schedule();
    seed(plan);
    vi.setSystemTime(baseTime + 55_000);
    render(<GlobalSubMonitor />);
    expect(screen.getByRole("dialog")).toHaveTextContent("D");
    vi.setSystemTime(baseTime + 160_000);
    act(() => window.dispatchEvent(new Event("open-sub-confirmation")));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(savedPitch().autoSubPlan.slice(0, 2)).toEqual(plan.map(move => ({ ...move, executed: true, skipped: true })));
  });

  it("repairs a backlog from the saved time while the match is paused", () => {
    const plan = schedule();
    seed(plan);
    const timer = JSON.parse(localStorage.getItem(TIMER_STORAGE_KEY)!);
    localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify({ ...timer, isRunning: false, elapsedSeconds: 255 }));
    render(<GlobalSubMonitor />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(savedPitch().autoSubPlan.slice(0, 2)).toEqual(plan.map(move => ({ ...move, executed: true, skipped: true })));
    expect(savedPitch().lastTimerSeconds).toBe(255);
  });

  it("offers two substitutions together when they belonged to the same fresh whistle", () => {
    seed(schedule(150));
    vi.setSystemTime(baseTime + 55_000);
    render(<GlobalSubMonitor />);
    expect(screen.getByRole("dialog")).toHaveTextContent("D,E");
    expect(savedPitch().autoSubPlan).toEqual(schedule(150));
  });
});
