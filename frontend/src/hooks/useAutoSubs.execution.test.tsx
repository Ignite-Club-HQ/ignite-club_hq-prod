import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAutoSubs } from "./useAutoSubs";
import { playSubAlertBeep } from "@/components/pitch/GameTimer";
import { triggerPitchCheck } from "@/lib/triggerPitchCheck";
import type { GameTimerRef } from "@/components/pitch/GameTimer";
import type { Player, SubstitutionEvent } from "@/components/pitch/types";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/pitch/GameTimer", () => ({ playSubAlertBeep: vi.fn() }));
vi.mock("@/lib/triggerPitchCheck", () => ({ triggerPitchCheck: vi.fn() }));

const keeper: Player = { id: "keeper", name: "Keeper", position: { x: 50, y: 85 }, currentPitchPosition: "GK" };
const nominated: Player = { id: "nominated", name: "Nominated", position: null };
const defender: Player = { id: "defender", name: "Defender", position: { x: 20, y: 60 }, currentPitchPosition: "DEF" };
const reserve: Player = { id: "reserve", name: "Reserve", position: null };
const handover: SubstitutionEvent = { half: 2, time: 0, playerOut: keeper, playerIn: nominated };
const returnToField: SubstitutionEvent = { half: 2, time: 0, playerOut: defender, playerIn: keeper };
const laterSub: SubstitutionEvent = { half: 2, time: 300, playerOut: keeper, playerIn: reserve };

function setup(players: Player[]) {
  const plan = [handover, returnToField, laterSub];
  const setPlayers = vi.fn();
  const { result } = renderHook(() => useAutoSubs({
    initialPlan: plan,
    initialActive: true,
    playersRef: { current: players },
    setPlayers,
    teamSize: "7",
    rotateGkAtHalftime: true,
    pushToUndoHistoryRef: { current: null },
    runSubAnimationRef: { current: null },
    gameTimerRef: { current: {
      getElapsedSeconds: () => 0,
      getCurrentHalf: () => 2,
      getMinutesPerHalf: () => 20,
      isRunning: () => false,
    } as unknown as GameTimerRef },
  }));
  return { result, setPlayers };
}

describe("Pitch Board substitution confirmation", () => {
  it("executes a dependent halftime window in plan order and keeps a playable second half", () => {
    const { result, setPlayers } = setup([keeper, nominated, defender, reserve]);
    act(() => {
      // A preview can make the second move the primary dialog item.
      result.current.setPendingAutoSub(returnToField);
      result.current.setPendingBatchSubs([handover]);
    });
    act(() => result.current.handleConfirmAutoSub());
    expect(setPlayers).toHaveBeenCalledOnce();
    expect(setPlayers.mock.calls[0][0]).toEqual([
      { ...keeper, position: defender.position, currentPitchPosition: "DEF" },
      { ...nominated, position: keeper.position, currentPitchPosition: "GK" },
      { ...defender, position: null, currentPitchPosition: undefined },
      reserve,
    ]);
    expect(result.current.autoSubPlan).toEqual([
      { ...handover, executed: true },
      { ...returnToField, executed: true },
      laterSub,
    ]);
  });

  it("expires the whole window when a manual change invalidates one move", () => {
    const { result, setPlayers } = setup([keeper, nominated, { ...defender, position: null }, reserve]);
    act(() => {
      result.current.setPendingAutoSub(handover);
      result.current.setPendingBatchSubs([returnToField]);
    });
    act(() => result.current.handleConfirmAutoSub());
    expect(setPlayers).not.toHaveBeenCalled();
    expect(result.current.autoSubPlan.slice(0, 2)).toEqual([
      { ...handover, executed: true, skipped: true },
      { ...returnToField, executed: true, skipped: true },
    ]);
    expect(result.current.autoSubPlan[2]).toEqual(laterSub);
  });

  it("refuses to start a plan whose unique moves cannot execute on the supplied lineup", () => {
    const { result } = setup([keeper, nominated, defender, reserve]);
    act(() => {
      expect(result.current.handleStartAutoSubPlan([returnToField, handover], true)).toBe(false);
    });
    expect(result.current.autoSubPlan).toEqual([handover, returnToField, laterSub]);
  });
});

describe("open Pitch Board missed windows", () => {
  it("replaces a still-open prompt when its only due window expires", () => {
    let elapsed = 200;
    const starters: Player[] = ["left", "middle", "right"].map(id => ({
      id, name: id, position: { x: 50, y: 50 }, currentPitchPosition: "MID", minutesPlayed: 200,
    }));
    const bench = [{ ...reserve, minutesPlayed: 0 }, { ...nominated, minutesPlayed: 0 }];
    const first: SubstitutionEvent = { half: 1, time: 200, playerOut: starters[0], playerIn: bench[0] };
    const setPlayers = vi.fn();
    const { result } = renderHook(() => useAutoSubs({
      initialPlan: [first], initialActive: true, teamSize: "3", rotateGkAtHalftime: false,
      initialPlanSettings: {
        rotationSpeed: 1, rotateGkAtHalftime: false, maxSpreadMinutes: 2,
        disableBatchSubs: false, disablePositionSwaps: false, advancedOverrides: { practicalSchedule: {} },
      },
      playersRef: { current: [...starters, ...bench] }, setPlayers,
      pushToUndoHistoryRef: { current: null }, runSubAnimationRef: { current: null },
      gameTimerRef: { current: {
        getElapsedSeconds: () => elapsed, getCurrentHalf: () => 1,
        getMinutesPerHalf: () => 10, isRunning: () => true, isGameFinished: () => false,
      } as unknown as GameTimerRef },
    }));
    act(() => result.current.checkForDueSubs(elapsed, 1));
    expect(result.current.pendingAutoSub).toEqual(first);
    elapsed = 261;
    act(() => result.current.checkForDueSubs(elapsed, 1, 61));
    expect(result.current.subConfirmDialogOpen).toBe(false);
    expect(result.current.pendingAutoSub).toBeNull();
    expect(result.current.autoSubPlan[0]).toEqual({ ...first, executed: true, skipped: true });
    expect(result.current.autoSubPlan.some(move => !move.executed)).toBe(true);
    expect(setPlayers).not.toHaveBeenCalled();
    act(() => result.current.handleConfirmAutoSub());
    expect(setPlayers).not.toHaveBeenCalled();
  });
});


describe("clock-driven substitution notifications", () => {
  it.each([
    { mockMode: true, incomingId: "reserve" },
    { mockMode: false, incomingId: "mock-2" },
  ])("sends the normal due window through the private alert handler ($mockMode, $incomingId)", ({ mockMode, incomingId }) => {
    vi.mocked(playSubAlertBeep).mockClear();
    vi.mocked(triggerPitchCheck).mockClear();
    const incoming = { ...reserve, id: incomingId };
    const move: SubstitutionEvent = { half: 1, time: 120, playerOut: defender, playerIn: incoming };
    const onDueWindow = vi.fn();
    const { result } = renderHook(() => useAutoSubs({
      initialPlan: [move], initialActive: true, teamSize: "3", rotateGkAtHalftime: false, mockMode, onDueWindow,
      playersRef: { current: [keeper, defender, incoming] }, setPlayers: vi.fn(),
      pushToUndoHistoryRef: { current: null }, runSubAnimationRef: { current: null },
      gameTimerRef: { current: {
        getElapsedSeconds: () => 120, getCurrentHalf: () => 1,
        getMinutesPerHalf: () => 10, isRunning: () => true, isGameFinished: () => false,
      } as unknown as GameTimerRef },
    }));
    act(() => result.current.checkForDueSubs(120, 1));
    expect(result.current.pendingAutoSub).toEqual(move);
    expect(onDueWindow).toHaveBeenCalledExactlyOnceWith([move]);
    expect(playSubAlertBeep).not.toHaveBeenCalled();
    expect(triggerPitchCheck).not.toHaveBeenCalled();
  });

  it("notifies only at the scheduled time even when the coach previewed the window early", () => {
    let elapsed = 100;
    const first: SubstitutionEvent = { half: 1, time: 120, playerOut: defender, playerIn: reserve };
    const second: SubstitutionEvent = { half: 1, time: 120, playerOut: keeper, playerIn: nominated };
    const onDueWindow = vi.fn();
    const { result } = renderHook(() => useAutoSubs({
      initialPlan: [first, second], initialActive: true, teamSize: "3", rotateGkAtHalftime: false,
      playersRef: { current: [keeper, defender, reserve, nominated] }, setPlayers: vi.fn(), onDueWindow,
      pushToUndoHistoryRef: { current: null }, runSubAnimationRef: { current: null },
      gameTimerRef: { current: {
        getElapsedSeconds: () => elapsed, getCurrentHalf: () => 1,
        getMinutesPerHalf: () => 10, isRunning: () => true, isGameFinished: () => false,
      } as unknown as GameTimerRef },
    }));
    act(() => result.current.handleExecuteNow());
    expect(result.current.subConfirmDialogOpen).toBe(true);
    act(() => result.current.checkForDueSubs(elapsed, 1));
    expect(onDueWindow).not.toHaveBeenCalled();

    elapsed = 120;
    act(() => result.current.checkForDueSubs(elapsed, 1));
    expect(onDueWindow).toHaveBeenCalledExactlyOnceWith([first, second]);
  });
});
