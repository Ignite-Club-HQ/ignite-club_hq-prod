import { buildEqualTimePlan } from "./equalTime";
import { planHonoursSettings } from "./validation";
import type { AutoSubPlanSettings } from "./advancedOverrides";
import type { EffectivePlannerThresholds } from "./standardMode";
import { projectPlayingTime, type PlannerPlayer, type PlannerSubstitutionEvent } from "./analysis";

export function calculatePlanTotals<
  P extends PlannerPlayer,
  S extends PlannerSubstitutionEvent<P>,
>(players: P[], plan: S[], halfDurationSeconds: number, currentHalf: 1 | 2 = 1, elapsed = 0): Map<string, number> {
  return projectPlayingTime(players, plan, halfDurationSeconds, currentHalf, elapsed).totals;
}

export function rebalanceablePlayers<P extends PlannerPlayer>(
  players: P[],
  rotateGkAtHalftime: boolean,
): P[] {
  return players.filter((player) => {
    if (player.isInjured) return false;
    const goalkeeperOnly = player.assignedPositions?.length === 1 &&
      player.assignedPositions[0] === "GK";
    if (goalkeeperOnly && !rotateGkAtHalftime) return false;
    return true;
  });
}

export function calculatePlanSpread<
  P extends PlannerPlayer,
  S extends PlannerSubstitutionEvent<P>,
>(
  players: P[],
  plan: S[],
  halfDurationSeconds: number,
  rotateGkAtHalftime: boolean,
  currentHalf: 1 | 2 = 1,
  elapsed = 0,
): number {
  const totals = calculatePlanTotals(players, plan, halfDurationSeconds, currentHalf, elapsed);
  const values = rebalanceablePlayers(players, rotateGkAtHalftime)
    .map((player) => totals.get(player.id) ?? 0);
  if (values.length < 2) return 0;
  return Math.max(...values) - Math.min(...values);
}

export interface EqualTimeOverrideOptions<
  P extends PlannerPlayer,
  S extends PlannerSubstitutionEvent<P>,
> {
  playerData: P[];
  teamSize: number;
  halfDurationSeconds: number;
  gkOnPitch: P | null | undefined;
  halftimeGkIn: P | null | undefined;
  rotateGkAtHalftime: boolean;
  settings?: AutoSubPlanSettings;
  maxSpreadMinutes: number;
  rotationSpeed: number;
  eff: Pick<
    EffectivePlannerThresholds,
    "standardTargetInterval" | "standardIntervalFloor" |
    "frequentIntervalFloor" | "minShiftSeconds"
  >;
  priorityOrderLength: number;
  startHalf: 1 | 2;
  startElapsedSeconds: number;
  benchCount: number;
  currentPlan: S[];
}

export function buildEqualTimeOverride<
  P extends PlannerPlayer,
  S extends PlannerSubstitutionEvent<P>,
>(options: EqualTimeOverrideOptions<P, S>): S[] | null {
  const {
    playerData,
    teamSize,
    halfDurationSeconds,
    gkOnPitch,
    halftimeGkIn,
    rotateGkAtHalftime,
    maxSpreadMinutes,
    rotationSpeed,
    eff,
    priorityOrderLength,
    startHalf,
    startElapsedSeconds,
    benchCount,
    currentPlan,
    settings = { rotationSpeed, rotateGkAtHalftime, maxSpreadMinutes, disableBatchSubs: false, disablePositionSwaps: false },
  } = options;

  if (priorityOrderLength > 0 || startHalf !== 1 || startElapsedSeconds !== 0) return null;
  if (benchCount <= 0) return null;

  try {
    const capSeconds = Math.max(0, maxSpreadMinutes) * 60;
    const currentPlayable = planHonoursSettings(playerData, currentPlan, halfDurationSeconds, settings);
    const cadenceFloor = rotationSpeed >= 2
      ? eff.frequentIntervalFloor
      : eff.standardIntervalFloor;
    const rawCadences = [
      eff.standardTargetInterval,
      cadenceFloor,
      Math.max(60, eff.minShiftSeconds),
      240,
      180,
      120,
      90,
      60,
    ]
      .map((value) => Math.max(60, Math.round(value)))
      .filter((value) => value <= halfDurationSeconds);
    const modeCadences = rawCadences.filter((value) =>
      rotationSpeed >= 2
        ? value <= eff.frequentIntervalFloor
        : value >= eff.standardIntervalFloor);
    const cadences = Array.from(new Set(
      modeCadences.length > 0
        ? modeCadences
        : [Math.max(60, Math.min(halfDurationSeconds, Math.round(cadenceFloor)))],
    )).sort((a, b) => b - a);

    const pool = rebalanceablePlayers(playerData, rotateGkAtHalftime);
    const quality = (plan: S[]) => {
      const totals = calculatePlanTotals(playerData, plan, halfDurationSeconds);
      const values = pool.map(player => totals.get(player.id) ?? 0);
      const minimum = values.length ? Math.min(...values) : 0;
      const spread = values.length ? Math.max(...values) - minimum : 0;
      const windows = new Map<number, { incoming: Set<string>; outgoing: Set<string> }>();
      for (const sub of plan) {
        const time = (sub.half - 1) * halfDurationSeconds + sub.time;
        const window = windows.get(time) ?? { incoming: new Set<string>(), outgoing: new Set<string>() };
        window.incoming.add(sub.playerIn.id);
        window.outgoing.add(sub.playerOut.id);
        windows.set(time, window);
      }
      let previousIncoming = new Set<string>();
      let nextWindowRemovals = 0;
      for (const [, window] of [...windows.entries()].sort(([a], [b]) => a - b)) {
        for (const id of window.outgoing) {
          if (previousIncoming.has(id)) nextWindowRemovals++;
        }
        previousIncoming = window.incoming;
      }
      return { plan, minimum, spread, windows: windows.size, nextWindowRemovals };
    };
    const improvement = (left: ReturnType<typeof quality>, right: ReturnType<typeof quality>) =>
      Number(left.spread > capSeconds) - Number(right.spread > capSeconds) ||
      right.minimum - left.minimum ||
      left.spread - right.spread ||
      left.windows - right.windows ||
      left.plan.length - right.plan.length;

    const current = currentPlayable ? quality(currentPlan) : null;
    let best: ReturnType<typeof quality> | null = null;
    for (const minimumShiftSeconds of cadences) {
      const result = buildEqualTimePlan({
        players: playerData as unknown as Parameters<typeof buildEqualTimePlan>[0]["players"],
        teamSize,
        halfDurationSec: halfDurationSeconds,
        gk1H: (gkOnPitch || undefined) as never,
        gk2H: (rotateGkAtHalftime
          ? halftimeGkIn || gkOnPitch || undefined
          : gkOnPitch || undefined) as never,
        chunkSec: 30,
        minShiftSec: Math.max(minimumShiftSeconds, settings.advancedOverrides?.minShiftSeconds ?? 0),
        minimumStarterShiftSec: settings.advancedOverrides?.minShiftSeconds,
        noSubBeforeSec: 0,
        noSubAfterSec: 30,
        preferCompactCycle: rotationSpeed < 2 || !gkOnPitch,
        compactMinGapSec: rotationSpeed >= 2
          ? settings.advancedOverrides?.frequentIntervalFloorSec
          : settings.advancedOverrides?.standardIntervalFloorSec,
        disableBatchSubs: settings.disableBatchSubs,
        disablePositionSwaps: settings.disablePositionSwaps,
        restrictToPreferredPositions: settings.advancedOverrides?.restrictToPreferredPositions,
      });
      const candidate = result.plan as unknown as S[];
      if (candidate.length === 0 || !planHonoursSettings(playerData, candidate, halfDurationSeconds, settings)) continue;
      const scored = quality(candidate);
      // Compact unrestricted rotations should not remove an incoming player at
      // the very next window if the existing rotation already avoids that.
      if (!gkOnPitch && rotationSpeed >= 2 && current &&
        scored.nextWindowRemovals > current.nextWindowRemovals) continue;
      if (!best || improvement(scored, best) < 0) best = scored;
      // No allocation can improve on equal minutes. Further windows can only
      // change the cadence, which the compact-cycle candidate already bounds.
      if (best.spread === 0 || (gkOnPitch && !halftimeGkIn && best.spread <= capSeconds)) break;
    }

    if (!best) return null;
    if (!current || improvement(best, current) < 0) return best.plan;
    return null;
  } catch (error) {
    console.warn("[createSubPlan] equal-time override failed:", error);
    return null;
  }
}
