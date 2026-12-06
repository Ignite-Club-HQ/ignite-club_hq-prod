import { describe, expect, it } from "vitest";
import { executeSubstitutionWindows } from "../autoSubHelpers";
import { recalculateRemainingPlanTeamAware } from "../pitchStateUtils";
import { projectPlayingTime } from "./analysis";
import { ordinaryWindows, overridesForReplan, resolveSpreadTarget } from "./practicalSchedule";
import { createMiniLeagueSubPlan, createSubPlan, type Player, type SubstitutionEvent } from "./scheduler";
import { planHonoursSettings } from "./validation";
import type { AutoSubPlanSettings } from "./advancedOverrides";

const positions = ["DEF", "MID", "FWD"] as const;

function squad(starters: number, reserves: number, keeper: "fixed" | "rotating" | "none"): Player[] {
  return Array.from({ length: starters + reserves }, (_, index) => {
    const onPitch = index < starters;
    const isKeeper = (index === 0 && keeper !== "none") || (index === starters && keeper === "rotating");
    return {
      id: String(index),
      name: `Player ${index}`,
      position: onPitch ? { x: 10 + index * 7, y: 50 } : null,
      currentPitchPosition: onPitch ? isKeeper ? "GK" : positions[index % 3] : undefined,
      assignedPositions: isKeeper ? keeper === "rotating" ? ["GK", ...positions] : ["GK"] : [...positions],
    };
  });
}

const standard: AutoSubPlanSettings = {
  maxSpreadMinutes: 2, rotationSpeed: 1, disableBatchSubs: false,
  disablePositionSwaps: false, rotateGkAtHalftime: false, advancedOverrides: { practicalSchedule: {} },
};

function makePlan(players: Player[], size: number, halfSeconds: number, settings = standard) {
  return createSubPlan(players, size, halfSeconds, settings.rotationSpeed, settings.disablePositionSwaps,
    settings.disableBatchSubs, settings.rotateGkAtHalftime, 0, 1, settings.preferredSecondHalfGkId,
    settings.maxSpreadMinutes, settings.advancedOverrides);
}

describe("practical auto-subs", () => {
  it.each([[10, 1], [20, 2], [30, 3], [40, 4], [60, 5], [90, 5]])(
    "sets the automatic target for a %s-minute match to %s minutes", (matchMinutes, target) => {
      expect(resolveSpreadTarget(0, matchMinutes / 2)).toBe(target);
      expect(resolveSpreadTarget(7, matchMinutes / 2)).toBe(7);
    },
  );

  it("meets a two-minute target with a fixed keeper and at most two stoppages per half", () => {
    const players = squad(7, 2, "fixed");
    const plan = makePlan(players, 7, 600);
    const windows = ordinaryWindows(plan, 600);
    const projection = projectPlayingTime(players, plan, 600);
    const minutes = players.slice(1).map(player => projection.totals.get(player.id)!);
    expect(plan).not.toHaveLength(0);
    expect(executeSubstitutionWindows(plan, players).skippedSubKeys).toEqual([]);
    expect(windows.filter(at => at < 600).length).toBeLessThanOrEqual(2);
    expect(windows.filter(at => at > 600).length).toBeLessThanOrEqual(2);
    expect(Math.max(...minutes) - Math.min(...minutes)).toBeLessThanOrEqual(120);
    expect([...projection.stints.values()].flat().every(stint => stint.end - stint.start >= 120)).toBe(true);
  });

  it("honours a rotating keeper and spaces the whistles without short cameos", () => {
    const players = squad(7, 2, "rotating");
    const settings = { ...standard, rotateGkAtHalftime: true, preferredSecondHalfGkId: "7" };
    const plan = makePlan(players, 7, 600, settings);
    expect(planHonoursSettings(players, plan, 600, settings)).toBe(true);
    expect(executeSubstitutionWindows(plan, players).skippedSubKeys).toEqual([]);
    const keeperMove = plan.find(sub => sub.half === 2 && sub.time === 0 && sub.playerOut.id === "0");
    expect((keeperMove?.positionSwap?.player ?? keeperMove?.playerIn)?.id).toBe("7");
    expect(ordinaryWindows(plan, 600).length).toBeLessThanOrEqual(4);
    const projection = projectPlayingTime(players, plan, 600);
    const seconds = [...projection.totals.values()];
    expect(Math.max(...seconds) - Math.min(...seconds)).toBeLessThanOrEqual(120);
    expect([...projection.stints.values()].flat().every(stint => stint.end - stint.start >= 120)).toBe(true);
  });

  it("shares in-play stoppages across both sides of a mini-league", () => {
    const teams = (["a", "b"] as const).map(side => squad(5, 3, "fixed")
      .map(player => ({ ...player, id: side + player.id, teamSide: side })));
    const players = teams.flat();
    const plan = createMiniLeagueSubPlan(players, 5, 600, 2, false, false, false, 0, 1, {
      teamAPlayerIds: teams[0].map(p => p.id),
      teamBPlayerIds: teams[1].map(p => p.id),
    }, undefined, 2, standard.advancedOverrides);
    expect(executeSubstitutionWindows(plan, players).skippedSubKeys).toEqual([]);
    expect(new Set(plan.map(move => move.playerOut.teamSide))).toEqual(new Set(["a", "b"]));
    expect(plan.every(move => move.playerOut.teamSide === move.playerIn.teamSide)).toBe(true);
    expect(ordinaryWindows(plan, 600).length).toBeLessThanOrEqual(5);
  });

  it("counts completed stoppages during a repair and lets skipped windows go", () => {
    const players = squad(5, 5, "none");
    const history: SubstitutionEvent[] = [120, 240, 300].map((time, i) => ({
      half: 1, time, playerOut: players[i], playerIn: players[i + 5], executed: true, skipped: i === 2,
    }));
    const plan = recalculateRemainingPlanTeamAware(players, 5, 600, 300, 1, history[2], false, standard, history);
    expect(plan).not.toHaveLength(0);
    expect(ordinaryWindows(plan, 600).every(time => time > 600)).toBe(true);
    expect(overridesForReplan(standard, history, 600)?.practicalSchedule?.completedWindows).toEqual([120, 240]);
  });
});
