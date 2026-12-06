import { describe, expect, it } from "vitest";
import { calculateFairnessReport, calculateTimeForecasts, projectPlayingTime } from "./analysis";
import { createSubPlan, type Player, type SubstitutionEvent } from "./scheduler";
import { planHonoursSettings } from "./validation";
import { recalculateRemainingPlanTeamAware } from "../pitchStateUtils";
import type { AutoSubPlanSettings } from "./advancedOverrides";

function makeRoster(field: number, substitutes: number): Player[] {
  return Array.from({ length: field + substitutes }, (_, index) => ({
    id: `player-${index}`, name: `Player ${index}`, currentPitchPosition: index < field ? "MID" : undefined,
    position: index < field ? { x: 10 + index * 6, y: 50 } : null,
  }));
}

describe("match-relative playing time", () => {
  it("keeps recorded bench time and ignores executed and expired moves", () => {
    const [field, reserve] = makeRoster(1, 1);
    field.minutesPlayed = 720;
    reserve.minutesPlayed = 480;
    const completed: SubstitutionEvent = {
      half: 1, time: 300, playerOut: reserve, playerIn: field, executed: true,
    };
    const expired: SubstitutionEvent = { half: 2, time: 180, playerOut: field, playerIn: reserve };
    const future = { ...expired, time: 600 };
    const plan = [completed, expired, future];
    expect(projectPlayingTime([field, reserve], plan, 1200, 2, 300).totals)
      .toEqual(new Map([[field.id, 1020], [reserve.id, 1080]]));
    const forecast = calculateTimeForecasts([field, reserve], plan, 20, undefined, false, 2, 300);
    expect(forecast.map(row => row.predictedMinutes)).toEqual([18, 17]);
    const report = calculateFairnessReport([field, reserve], plan, 20, 2, 300);
    expect(report.spreadSeconds).toBe(60);
    expect(report.perPlayer.map(row => row.totalSeconds)).toEqual(forecast.map(row => row.predictedSeconds));
    const noRemainingMoves = calculateTimeForecasts([field, reserve], [], 20, undefined, false, 2, 300);
    expect(noRemainingMoves.find(row => row.player.id === reserve.id)?.predictedMinutes).toBe(8);
  });
});

describe("coached rotation settings", () => {
  it("gives all eight unrestricted players 7:30 in seven 3-a-side windows", () => {
    const players = makeRoster(3, 5);
    const plan = createSubPlan(players, 3, 600, 2, false, false, false, 0, 1, undefined, 3);
    expect(new Set(plan.map(sub => `${sub.half}-${sub.time}`)).size).toBe(7);
    expect([...projectPlayingTime(players, plan, 600).totals.values()]).toEqual(Array(8).fill(450));
  });

  it.each([1, 2])("uses the saved mode %s, nomination and constraints to replan from live minutes", (rotationSpeed) => {
    const players = makeRoster(4, 3);
    players[0].currentPitchPosition = "GK";
    players[0].assignedPositions = ["GK"];
    players[4].assignedPositions = ["GK", "MID"];
    players[0].minutesPlayed = 240;
    players[1].minutesPlayed = 240;
    players[2].minutesPlayed = 240;
    players[3].minutesPlayed = 60;
    players[4].minutesPlayed = 0;
    players[5].minutesPlayed = 120;
    players[6].minutesPlayed = 60;
    const settings: AutoSubPlanSettings = {
      rotationSpeed, disablePositionSwaps: true, disableBatchSubs: true,
      rotateGkAtHalftime: true, preferredSecondHalfGkId: players[4].id,
      maxSpreadMinutes: 3, advancedOverrides: { minShiftSeconds: 90 },
    };
    const anchor = { half: 1 as const, time: 240, playerOut: players[1], playerIn: players[5] };
    const replanned = recalculateRemainingPlanTeamAware(players, 4, 1200, 240, 1, anchor, false, settings);
    expect(replanned.length).toBeGreaterThan(1);
    expect(planHonoursSettings(players, replanned, 1200, settings, 1, 240)).toBe(true);
    const handover = replanned.find(sub => sub.half === 2 && sub.time === 0 && sub.playerOut.id === players[0].id);
    expect((handover?.positionSwap?.player ?? handover?.playerIn)?.id).toBe(players[4].id);
    expect(replanned).toEqual(createSubPlan(players, 4, 1200, rotationSpeed, true, true, true, 240, 1,
      players[4].id, 3, settings.advancedOverrides));
  });

  it("replans mini-league sides independently at the same clock", () => {
    const sides: Player[][] = (["a", "b"] as const).map(teamSide => makeRoster(3, 2).map(player => ({
      ...player, id: `${teamSide}-${player.id}`, teamSide,
      minutesPlayed: player.position ? 180 : 0,
    })));
    const players = sides.flat();
    const settings: AutoSubPlanSettings = {
      rotationSpeed: 2, disablePositionSwaps: true, disableBatchSubs: true,
      rotateGkAtHalftime: false, maxSpreadMinutes: 3,
    };
    const anchor = { half: 1 as const, time: 180, playerOut: sides[0][0], playerIn: sides[0][3] };
    const plan = recalculateRemainingPlanTeamAware(players, 3, 600, 180, 1, anchor, false, settings);
    expect(plan.some(sub => sub.playerOut.teamSide === "a")).toBe(true);
    expect(plan.some(sub => sub.playerOut.teamSide === "b")).toBe(true);
    expect(planHonoursSettings(players, plan, 600, settings, 1, 180)).toBe(true);
    const crossSide = { ...plan[0], playerIn: sides[1][3] };
    expect(planHonoursSettings(players, [crossSide], 600, settings, 1, 180)).toBe(false);
  });
});
