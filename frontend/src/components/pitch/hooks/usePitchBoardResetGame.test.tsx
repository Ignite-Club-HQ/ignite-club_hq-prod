import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GameTimerRef } from "../GameTimer";
import type { Player } from "../types";
import {
  resolveDefaultFormationIndex,
  usePitchBoardResetGame,
} from "./usePitchBoardResetGame";

const mocks = vi.hoisted(() => ({ clearPitchState: vi.fn() }));
vi.mock("../pitchStateUtils", () => ({ clearPitchState: mocks.clearPitchState }));

const player = (
  id: string,
  name: string,
  options: Partial<Player> = {},
): Player => ({
  id,
  name,
  position: null,
  minutesPlayed: 420,
  ...options,
});

function setup(players: Player[] = [
  player("starter", "Alex", { position: { x: 45, y: 70 } }),
  player("bench", "Blake"),
  player("fill-in", "Casey", { isFillIn: true, position: { x: 55, y: 30 } }),
]) {
  const resetTimer = vi.fn<GameTimerRef["resetTimer"]>().mockResolvedValue(true);
  const autoPlacePlayersOnPitch = vi.fn((roster: Player[]) => (
    roster.map((candidate, index) => ({
      ...candidate,
      position: index === 0 ? { x: 50, y: 90 } : null,
    }))
  ));
  const setters = {
    setMinutesPerHalf: vi.fn(),
    setRotationSpeed: vi.fn(),
    setDisablePositionSwaps: vi.fn(),
    setDisableBatchSubs: vi.fn(),
    setRotateGkAtHalftime: vi.fn(),
    setMaxSpreadMinutes: vi.fn(),
    setTeamSize: vi.fn(),
    setSelectedFormation: vi.fn(),
    setPlayers: vi.fn(),
    resetAutoSubs: vi.fn(),
    setSubMode: vi.fn(),
    setSelectedOnPitch: vi.fn(),
    setSelectedOnBench: vi.fn(),
    setGameInProgress: vi.fn(),
  };
  const savedTeamDefaultsRef = { current: {
    minutesPerHalf: 25,
    rotationSpeed: 2,
    disablePositionSwaps: true,
    disableBatchSubs: true,
    rotateGkAtHalftime: false,
    maxSpreadMinutes: 4,
    teamSize: "7" as const,
    formation: "3-2-1",
  } };
  const hasLoadedRef = { current: true };
  const notifyReset = vi.fn();
  const args = {
    teamId: "team-1",
    gameTimerRef: {
      current: { resetTimer } as unknown as GameTimerRef,
    },
    savedTeamDefaultsRef,
    hasLoadedRef,
    autoPlacePlayersOnPitch,
    ...setters,
    notifyReset,
  };
  const hook = renderHook(
    ({ value }) => usePitchBoardResetGame(value),
    { initialProps: { value: args } },
  );
  return {
    ...hook,
    players,
    args,
    resetTimer,
    autoPlacePlayersOnPitch,
    setters,
    savedTeamDefaultsRef,
    hasLoadedRef,
    notifyReset,
  };
}

describe("resolveDefaultFormationIndex", () => {
  it("selects the saved formation and safely falls back to the first formation", () => {
    expect(resolveDefaultFormationIndex("7", "3-2-1")).toBe(1);
    expect(resolveDefaultFormationIndex("7", "missing-formation")).toBe(0);
    expect(resolveDefaultFormationIndex("7", null)).toBe(0);
  });
});

describe("usePitchBoardResetGame", () => {
  beforeEach(() => vi.clearAllMocks());

  it("performs a full reset from saved team defaults and removes game-only fill-ins", async () => {
    const {
      result,
      players,
      resetTimer,
      autoPlacePlayersOnPitch,
      setters,
      hasLoadedRef,
      notifyReset,
    } = setup();

    await act(async () => { await result.current(); });

    expect(resetTimer).toHaveBeenCalledExactlyOnceWith(25);
    expect(setters.setMinutesPerHalf).toHaveBeenCalledWith(25);
    expect(setters.setRotationSpeed).toHaveBeenCalledWith(2);
    expect(setters.setDisablePositionSwaps).toHaveBeenCalledWith(true);
    expect(setters.setDisableBatchSubs).toHaveBeenCalledWith(true);
    expect(setters.setRotateGkAtHalftime).toHaveBeenCalledWith(false);
    expect(setters.setMaxSpreadMinutes).toHaveBeenCalledWith(4);
    expect(setters.setTeamSize).toHaveBeenCalledWith("7");
    expect(setters.setSelectedFormation).toHaveBeenCalledWith(1);
    const updatePlayers = setters.setPlayers.mock.calls[0][0];
    expect(updatePlayers(players)).toEqual([
      { ...players[0], minutesPlayed: 0, position: { x: 50, y: 90 } },
      { ...players[1], minutesPlayed: 0, position: null },
    ]);
    expect(autoPlacePlayersOnPitch).toHaveBeenCalledWith([
      { ...players[0], minutesPlayed: 0 },
      { ...players[1], minutesPlayed: 0 },
    ], "7", 1);
    expect(setters.resetAutoSubs).toHaveBeenCalledOnce();
    expect(mocks.clearPitchState).toHaveBeenCalledWith("team-1");
    expect(hasLoadedRef.current).toBe(false);
    expect(notifyReset).toHaveBeenCalledOnce();
  });

  it("clears transient selection state after resetting the clock", async () => {
    const { result, setters } = setup();
    await act(async () => { await result.current(); });

    expect(setters.setSubMode).toHaveBeenCalledWith(false);
    expect(setters.setSelectedOnPitch).toHaveBeenCalledWith(null);
    expect(setters.setSelectedOnBench).toHaveBeenCalledWith(null);
    expect(setters.setGameInProgress).toHaveBeenCalledWith(false);
  });

  it("waits for the clock before clearing the board and reporting success", async () => {
    const { result, resetTimer, setters, notifyReset } = setup();
    let confirm!: (success: boolean) => void;
    resetTimer.mockReturnValue(new Promise(resolve => { confirm = resolve; }));
    const reset = result.current();
    expect(setters.setPlayers).not.toHaveBeenCalled();
    expect(mocks.clearPitchState).not.toHaveBeenCalled();
    expect(notifyReset).not.toHaveBeenCalled();

    await act(async () => { confirm(true); expect(await reset).toBe(true); });
    expect(setters.setPlayers).toHaveBeenCalledOnce();
    expect(mocks.clearPitchState).toHaveBeenCalledOnce();
    expect(notifyReset).toHaveBeenCalledOnce();
  });

  it("keeps the board intact when the clock reset is refused", async () => {
    const { result, resetTimer, setters, notifyReset } = setup();
    resetTimer.mockResolvedValue(false);
    await act(async () => { expect(await result.current()).toBe(false); });
    expect(setters.setPlayers).not.toHaveBeenCalled();
    expect(setters.resetAutoSubs).not.toHaveBeenCalled();
    expect(mocks.clearPitchState).not.toHaveBeenCalled();
    expect(notifyReset).not.toHaveBeenCalled();
  });

  it("preserves lineup and settings but clears previous substitutions when resetting a finished clock", async () => {
    const currentPlayers = [
      player("starter", "Alex", { position: { x: 45, y: 70 }, minutesPlayed: 700 }),
      player("fill-in", "Casey", { isFillIn: true, position: { x: 55, y: 30 }, minutesPlayed: 320 }),
    ];
    const {
      result,
      setters,
      autoPlacePlayersOnPitch,
      hasLoadedRef,
    } = setup(currentPlayers);

    await act(async () => { await result.current(true, { preserveLineup: true }); });

    const updatePlayers = setters.setPlayers.mock.calls[0][0];
    expect(updatePlayers(currentPlayers)).toEqual(currentPlayers.map((candidate) => ({
      ...candidate,
      minutesPlayed: 0,
    })));
    expect(autoPlacePlayersOnPitch).not.toHaveBeenCalled();
    expect(setters.setMinutesPerHalf).not.toHaveBeenCalled();
    expect(setters.setTeamSize).not.toHaveBeenCalled();
    expect(setters.setSelectedFormation).not.toHaveBeenCalled();
    expect(setters.resetAutoSubs).toHaveBeenCalledOnce();
    expect(mocks.clearPitchState).not.toHaveBeenCalled();
    expect(hasLoadedRef.current).toBe(true);
  });

  it("suppresses only the confirmation toast for silent resets", async () => {
    const { result, resetTimer, setters, notifyReset } = setup();
    await act(async () => { await result.current(true); });

    expect(resetTimer).toHaveBeenCalledOnce();
    expect(setters.setPlayers).toHaveBeenCalled();
    expect(mocks.clearPitchState).toHaveBeenCalledWith("team-1");
    expect(notifyReset).not.toHaveBeenCalled();
  });

  it("uses the latest roster when applying a confirmed reset", async () => {
    const original = [player("one", "Alex")];
    const latest = [player("one", "Alex"), player("two", "Blake")];
    const { result, setters, autoPlacePlayersOnPitch } = setup(original);
    await act(async () => { await result.current(); });

    const updatePlayers = setters.setPlayers.mock.calls[0][0];
    updatePlayers(latest);
    expect(autoPlacePlayersOnPitch).toHaveBeenCalledWith(
      latest.map((candidate) => ({ ...candidate, minutesPlayed: 0 })),
      "7",
      1,
    );
  });
});
