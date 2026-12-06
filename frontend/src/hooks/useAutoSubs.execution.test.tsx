import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAutoSubs } from "./useAutoSubs";
import type { GameTimerRef } from "@/components/pitch/GameTimer";
import type { Player, SubstitutionEvent } from "@/components/pitch/types";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/pitch/GameTimer", () => ({ playSubAlertBeep: vi.fn() }));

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
  it("alerts when the clock reaches a window already open in the manual preview", () => {
    const onDueWindow = vi.fn();
    const move = { ...laterSub, half: 1 as const };
    const { result } = renderHook(() => useAutoSubs({
      initialPlan: [move],
      initialActive: true,
      playersRef: { current: [keeper, reserve] },
      setPlayers: vi.fn(),
      teamSize: "7",
      rotateGkAtHalftime: false,
      pushToUndoHistoryRef: { current: null },
      runSubAnimationRef: { current: null },
      gameTimerRef: { current: {
        getElapsedSeconds: () => 0,
        getCurrentHalf: () => 1,
        getMinutesPerHalf: () => 20,
        isRunning: () => true,
        isGameFinished: () => false,
      } as unknown as GameTimerRef },
      onDueWindow,
    }));
    act(() => result.current.setPendingAutoSub(move));
    act(() => result.current.checkForDueSubs(299, 1));
    expect(onDueWindow).not.toHaveBeenCalled();
    act(() => result.current.checkForDueSubs(300, 1));
    expect(onDueWindow).toHaveBeenCalledExactlyOnceWith(move);
    act(() => result.current.checkForDueSubs(361, 1));
    expect(onDueWindow).toHaveBeenCalledOnce();
  });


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
