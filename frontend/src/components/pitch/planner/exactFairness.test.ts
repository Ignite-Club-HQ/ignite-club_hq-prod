import { describe, expect, it } from "vitest";
import type { PitchPosition } from "../PositionBadge";
import { executeSubstitutionWindows } from "../autoSubHelpers";
import { repairForComposition } from "../autoSub/repairPlan";
import { projectPlayingTime } from "./analysis";
import { createSubPlan, type Player, type SubstitutionEvent } from "./scheduler";
import { findPlanPositionExceptions, planHonoursSettings } from "./validation";

const restriction = { restrictToPreferredPositions: true };
const roles: PitchPosition[] = ["DEF", "MID", "FWD"];

function player(id: string, position: PitchPosition | null, preferences: PitchPosition[] = []): Player {
  return {
    id, name: id, position: position ? { x: 30, y: 45 } : null,
    currentPitchPosition: position ?? undefined, assignedPositions: preferences,
  };
}

describe("position preferences and restrictions", () => {
  it.each([1, 2])("finds a legal mode %s rotation when only one slot can take the reserve", mode => {
    const roster = [
      player("Defender", "DEF", ["DEF"]), player("Midfielder", "MID", ["MID"]),
      player("Forward", "FWD", ["FWD"]), player("Reserve", null, ["DEF"]),
    ];
    const plan = createSubPlan(roster, 3, 600, mode, true, true, false, 0, 1, undefined, 3, restriction);
    expect(plan.length).toBeGreaterThan(0);
    expect(plan[0].playerOut.id).toBe("Defender");
    expect(findPlanPositionExceptions(roster, plan)).toEqual([]);
    expect(executeSubstitutionWindows(plan, roster, true).skippedSubKeys).toEqual([]);
  });

  it.each([1, 2])("hands over to a nominated keeper already on the pitch in mode %s", mode => {
    const roster = [
      player("Keeper", "GK", ["GK"]), player("Defender", "DEF", ["DEF"]),
      player("Nominee", "MID", ["GK", "MID"]), player("Reserve", null, ["MID"]),
    ];
    const plan = createSubPlan(roster, 3, 1200, mode, true, true, true, 0, 1, "Nominee", 3, restriction);
    const handover = plan.find(move => move.half === 2 && move.time === 0);
    expect(handover?.playerOut.id).toBe("Keeper");
    expect((handover?.positionSwap?.player ?? handover?.playerIn)?.id).toBe("Nominee");
    expect(findPlanPositionExceptions(roster, plan)).toEqual([]);
    expect(executeSubstitutionWindows(plan, roster, true).skippedSubKeys).toEqual([]);
  });

  it("reports a soft exception and expires a stale strict window as a batch", () => {
    const roster = [player("A", "DEF"), player("B", "MID"), player("C", "FWD"),
      player("D", null, ["DEF"]), player("E", null, ["DEF"])];
    const plan: SubstitutionEvent[] = [
      { half: 1, time: 120, playerOut: roster[0], playerIn: roster[3] },
      { half: 1, time: 120, playerOut: roster[1], playerIn: roster[4] },
    ];
    expect(findPlanPositionExceptions(roster, plan)).toEqual([{ player: roster[4], position: "MID" }]);
    expect(executeSubstitutionWindows(plan, roster).successCount).toBe(2);
    const strict = executeSubstitutionWindows(plan, roster, true);
    expect(strict.skippedSubKeys).toHaveLength(2);
    expect(strict.updatedPlayers).toEqual(roster);
    expect(planHonoursSettings(roster, plan, 600, {
      rotationSpeed: 2, disableBatchSubs: false, disablePositionSwaps: false, rotateGkAtHalftime: false,
      maxSpreadMinutes: 3, advancedOverrides: restriction,
    })).toBe(false);
  });

  it("replaces a plan whose destination changed after a manual position swap", () => {
    const roster = [
      player("A", "MID"), player("B", "DEF"), player("C", "FWD"),
      player("D", null, ["DEF"]),
    ];
    const original: SubstitutionEvent[] = [{ half: 1, time: 360, playerOut: roster[0], playerIn: roster[3] }];
    const intent = repairForComposition(original, roster, {
      teamSize: 3, minutesPerHalfSecs: 600, currentElapsed: 200, currentHalf: 1, rotateGkAtHalftime: false,
      autoSubPlanSettings: {
        rotationSpeed: 2, disableBatchSubs: true, disablePositionSwaps: true, rotateGkAtHalftime: false,
        maxSpreadMinutes: 3, advancedOverrides: restriction,
      },
    });
    expect(intent.kind).toBe("replace");
    if (intent.kind !== "replace") throw new Error("Expected a replacement plan");
    expect(intent.remaining.length).toBeGreaterThan(0);
    expect(intent.remaining[0].playerOut.id).toBe("B");
    expect(executeSubstitutionWindows(intent.remaining, roster, true).skippedSubKeys).toEqual([]);
  });
});

type FairnessScore = { minimum: number; spread: number; windows: number };

type Benchmark = {
  name: string;
  roster: Player[];
  halfSeconds: number;
  quantum: number;
  half?: 1 | 2;
  minimumShift?: number;
  expected: FairnessScore;
  standardSpreadTolerance?: number;
};

function exactPlayingTime({ roster, halfSeconds, quantum, half = 1, minimumShift = quantum }: Benchmark) {
  const starters = roster.flatMap((row, index) => row.position ? [index] : []);
  const slots = starters.map(index => roster[index].currentPitchPosition);
  const periods = (3 - half) * halfSeconds / quantum;
  const accrued = roster.map(row => row.minutesPlayed ?? 0);
  const initialStart = roster.map(() => 0);
  let best: FairnessScore | undefined;
  const visited = new Map<string, number>();

  // Enumerate a hold or every legal single replacement at every allowed
  // tick, keeping the positional slot fixed. Kickoff lineup is fixed.
  const visit = (period: number, onPitch: number[], starts: number[], windows: number) => {
    if (period === periods) {
      const min = Math.min(...accrued);
      const max = Math.max(...accrued);
      const result = { minimum: min, spread: max - min, windows };
      if (!best || min > best.minimum || (min === best.minimum &&
        (result.spread < best.spread || (result.spread === best.spread && windows < best.windows)))) best = result;
      return;
    }
    const now = period * quantum;
    const key = [period, onPitch.join(","), accrued.join(","),
      onPitch.map(index => Math.max(0, starts[index] + minimumShift - now)).join(",")].join("|");
    if ((visited.get(key) ?? Infinity) <= windows) return;
    visited.set(key, windows);
    const playPeriod = (lineup: number[], nextStarts: number[], nextWindows: number) => {
      for (const index of lineup) accrued[index] += quantum;
      visit(period + 1, lineup, nextStarts, nextWindows);
      for (const index of lineup) accrued[index] -= quantum;
    };
    playPeriod(onPitch, starts, windows);
    if (period === 0) return;
    onPitch.forEach((outgoing, slot) => {
      if (now - starts[outgoing] < minimumShift) return;
      roster.forEach((incoming, index) => {
        if (incoming.isInjured || onPitch.includes(index)) return;
        if (incoming.assignedPositions?.length && !incoming.assignedPositions.some(role => role === slots[slot])) return;
        const next = onPitch.map((current, currentSlot) => currentSlot === slot ? index : current);
        const nextStarts = starts.map((start, owner) => owner === index ? now : start);
        playPeriod(next, nextStarts, windows + 1);
      });
    });
  };

  if (!Number.isInteger(periods)) throw new Error("Benchmark must contain a whole number of periods");
  visit(0, starters, initialStart, 0);
  return best!;
}

const unrestricted = (bench: number) => [
  ...roles.map(role => player(role, role)),
  ...Array.from({ length: bench }, (_, index) => player(`Reserve ${index + 1}`, null)),
];
const specialists = () => [
  ...roles.map(role => player(role, role, [role])),
  player("Defence reserve", null, ["DEF"]),
  player("Midfield reserve", null, ["MID"]),
];

const liveBenchmark: Benchmark = {
  name: "second-half start with accrued bench time",
  roster: unrestricted(2).map((row, index) => ({
    ...row, minutesPlayed: [360, 360, 180, 180, 0][index],
  })),
  halfSeconds: 360, quantum: 30, half: 2, minimumShift: 120,
  expected: { minimum: 240, spread: 270, windows: 3 }, standardSpreadTolerance: 30,
};

const cases: Benchmark[] = [
  { name: "one reserve", roster: unrestricted(1), halfSeconds: 360, quantum: 180,
    expected: { minimum: 540, spread: 0, windows: 3 } },
  { name: "two reserves and short halves", roster: unrestricted(2), halfSeconds: 300, quantum: 120,
    expected: { minimum: 360, spread: 0, windows: 4 } },
  { name: "specialists with a minimum shift", roster: specialists(), halfSeconds: 360, quantum: 180, minimumShift: 180,
    expected: { minimum: 360, spread: 360, windows: 3 } },
  { name: "three reserves and short halves", roster: unrestricted(3), halfSeconds: 300, quantum: 100, minimumShift: 100,
    expected: { minimum: 300, spread: 0, windows: 5 } },
  liveBenchmark,
];

describe("independent exact fairness comparison on a fixed time grid", () => {
  it.each(cases)("$name", benchmark => {
    const { roster, halfSeconds, minimumShift, half = 1 } = benchmark;
    const exact = exactPlayingTime(benchmark);
    expect(exact).toEqual(benchmark.expected);
    for (const rotationSpeed of [1, 2]) {
      const overrides = { ...restriction, minShiftSeconds: minimumShift };
      const plan = createSubPlan(roster, 3, halfSeconds, rotationSpeed, true, true, false, 0, half, undefined, 3, overrides);
      expect(plan.length).toBeGreaterThan(0);
      expect(planHonoursSettings(roster, plan, halfSeconds, {
        rotationSpeed, disablePositionSwaps: true, disableBatchSubs: true,
        rotateGkAtHalftime: false, maxSpreadMinutes: 3, advancedOverrides: overrides,
      }, half)).toBe(true);
      const totals = [...projectPlayingTime(roster, plan, halfSeconds, half).totals.values()];
      const minimum = Math.min(...totals);
      const spread = Math.max(...totals) - minimum;
      expect(minimum).toBeGreaterThanOrEqual(exact.minimum);
      const tolerance = rotationSpeed === 1 ? (benchmark.standardSpreadTolerance ?? 0) : 0;
      expect(spread).toBeLessThanOrEqual(exact.spread + tolerance);
      if (spread > exact.spread) expect(plan.length).toBeLessThan(exact.windows);
      else expect(plan.length).toBeLessThanOrEqual(exact.windows);
    }
  });

  it.each([
    { reason: "the target is already met", cap: 5, floor: undefined },
    { reason: "the coach requires a longer interval", cap: 3, floor: 60 },
  ])("keeps two Frequent windows when $reason", ({ cap, floor }) => {
    const { roster, halfSeconds, minimumShift } = liveBenchmark;
    const overrides = { ...restriction, minShiftSeconds: minimumShift, frequentIntervalFloorSec: floor };
    const plan = createSubPlan(roster, 3, halfSeconds, 2, true, true, false, 0, 2, undefined, cap, overrides);
    expect(plan.map(move => move.time)).toEqual([120, 180]);
    const totals = [...projectPlayingTime(roster, plan, halfSeconds, 2).totals.values()];
    expect(Math.max(...totals) - Math.min(...totals)).toBe(300);
  });
});
