import { describe, expect, it } from "vitest";
import { executeSubstitutionWindows, getSubTotalSeconds } from "../autoSubHelpers";
import type { AutoSubPlanSettings } from "../planner/advancedOverrides";
import type { Player, SubstitutionEvent } from "../types";
import { creditPitchTime, getSubWindowsAtClock, rebuildAfterSkippedWindow, type SubWindowClock } from "./missedWindows";

const settings: AutoSubPlanSettings = {
  rotationSpeed: 1, rotateGkAtHalftime: false, maxSpreadMinutes: 2,
  disableBatchSubs: false, disablePositionSwaps: false, advancedOverrides: { practicalSchedule: {} },
};

const onPitch = (id: string, role: Player["currentPitchPosition"] = "MID"): Player => ({
  id, name: id, position: { x: 25, y: 50 }, currentPitchPosition: role, minutesPlayed: 260,
});
const bench = (id: string): Player => ({ id, name: id, position: null, minutesPlayed: 0 });
const starters = ["A", "B", "C"].map(id => onPitch(id));
const reserves = ["D", "E"].map(bench);
const players = [...starters, ...reserves];
const window = (time: number, playerOut: Player, playerIn: Player, half: 1 | 2 = 1): SubstitutionEvent =>
  ({ half, time, playerOut, playerIn });
const clock: SubWindowClock = { half: 1, elapsed: 261, halfSeconds: 600 };

describe("missed Auto Subs windows", () => {
  it("expires a single missed window by its own delay, even before the next sub", () => {
    const first = window(200, starters[0], reserves[0]);
    const future = window(400, reserves[0], starters[0]);
    expect(getSubWindowsAtClock([first, future], { ...clock, elapsed: 260 })).toEqual({
      actionable: [first], missed: [],
    });
    expect(getSubWindowsAtClock([first, future], clock)).toEqual({ actionable: [], missed: [first] });
  });

  it("keeps a genuine batch together and never piles distinct overdue windows into it", () => {
    const batch = [window(250, starters[0], reserves[0]), window(250, starters[1], reserves[1])];
    expect(getSubWindowsAtClock(batch, clock).actionable).toEqual(batch);
    const earlier = window(200, starters[2], reserves[0]);
    expect(getSubWindowsAtClock([earlier, ...batch], clock)).toEqual({
      actionable: [], missed: [earlier, ...batch],
    });
  });

  it("replans after missing the last scheduled window when usable match time remains", () => {
    const first = window(200, starters[0], reserves[0]);
    const completed = { ...window(120, starters[2], reserves[1]), executed: true };
    const plan = [completed, first];
    const repaired = rebuildAfterSkippedWindow({ plan, skipped: [first], players, teamSize: 3, clock, settings });
    expect(repaired.slice(0, 2)).toEqual([completed, { ...first, executed: true, skipped: true }]);
    const future = repaired.filter(move => !move.executed);
    expect(future.length).toBeGreaterThan(0);
    expect(future.every(move => getSubTotalSeconds(move, 600) > clock.elapsed)).toBe(true);
    expect(executeSubstitutionWindows(future, players).skippedSubKeys).toEqual([]);
    expect(rebuildAfterSkippedWindow({ plan: repaired, skipped: [first], players, teamSize: 3, clock, settings })).toBe(repaired);
  });

  it("rebuilds a missed first half from the real lineup and keeps the genuine halftime keeper change", () => {
    const keeper = onPitch("GK", "GK");
    const nominated = { ...bench("New keeper"), assignedPositions: ["GK" as const] };
    const roster = [keeper, ...starters, nominated, ...reserves];
    const falseFirstHalf = window(450, starters[0], reserves[0]);
    const handover = window(0, keeper, nominated, 2);
    const halftime = { half: 2, elapsed: 0, halfSeconds: 600, atHalftime: true } as const;
    const result = getSubWindowsAtClock([falseFirstHalf, handover], halftime);
    expect(result).toEqual({ missed: [falseFirstHalf], actionable: [handover] });
    const repaired = rebuildAfterSkippedWindow({
      plan: [falseFirstHalf, handover], skipped: result.missed, players: roster, teamSize: 4,
      clock: halftime, settings: { ...settings, rotateGkAtHalftime: true, preferredSecondHalfGkId: nominated.id },
    });
    const updatedHandover = getSubWindowsAtClock(repaired, halftime).actionable;
    expect(updatedHandover).toContainEqual(expect.objectContaining({
      playerOut: keeper, playerIn: nominated, half: 2, time: 0,
    }));
    expect(getSubWindowsAtClock(repaired, { ...halftime, atHalftime: false, elapsed: 75 }).missed)
      .toContainEqual(updatedHandover[0]);
  });

  it("does not suggest catch-up subs against the final whistle", () => {
    const old = window(420, starters[0], reserves[0], 2);
    const next = window(590, starters[1], reserves[1], 2);
    const repaired = rebuildAfterSkippedWindow({
      plan: [old, next], skipped: [old], players, teamSize: 3,
      clock: { half: 2, halfSeconds: 600, elapsed: 570 }, settings,
    });
    expect(repaired).toEqual([{ ...old, executed: true, skipped: true }]);
    expect(getSubWindowsAtClock([old], { half: 2, halfSeconds: 600, elapsed: 600 }).actionable).toEqual([]);
  });

  it("credits elapsed time only to the actual lineup and never invents minutes without a checkpoint", () => {
    const caughtUp = creditPitchTime(players, 260, 475);
    expect(caughtUp.map(player => player.minutesPlayed)).toEqual([475, 475, 475, 0, 0]);
    expect(creditPitchTime(caughtUp, 475, 475)).toBe(caughtUp);
    expect(creditPitchTime(players, undefined, 475)).toBe(players);
  });
});
