import type { AutoSubAdvancedOverrides, AutoSubPlanSettings } from "./advancedOverrides";
import type { PlannerSubstitutionEvent } from "./analysis";

export const AUTOMATIC_SPREAD_TARGET = 0;
export const PRACTICAL_MINIMUM_SECONDS = 120;

export function resolveSpreadTarget(overrideMinutes: number, minutesPerHalf: number): number {
  return overrideMinutes > 0 ? overrideMinutes : Math.min(5, minutesPerHalf / 5);
}

export function practicalWindowLimit(halfSeconds: number): number {
  return Math.max(2, Math.ceil(halfSeconds / 420));
}

export function ordinaryWindows(plan: PlannerSubstitutionEvent[], halfSeconds: number): number[] {
  return [...new Set(plan.flatMap(move => move.time > 0 && move.time < halfSeconds && !move.skipped
    ? [(move.half - 1) * halfSeconds + move.time] : []))].sort((a, b) => a - b);
}

export function overridesForReplan(
  settings: AutoSubPlanSettings,
  plan: PlannerSubstitutionEvent[],
  halfSeconds: number,
): AutoSubAdvancedOverrides | undefined {
  const overrides = settings.advancedOverrides;
  if (!overrides?.practicalSchedule || !plan.length) return overrides;
  return {
    ...overrides,
    practicalSchedule: {
      ...overrides.practicalSchedule,
      completedWindows: ordinaryWindows(plan.filter(move => move.executed), halfSeconds),
    },
  };
}

export function getPracticalLimits(halfSeconds: number, settings: AutoSubPlanSettings) {
  const overrides = settings.advancedOverrides;
  const schedule = overrides?.practicalSchedule;
  const interval = settings.rotationSpeed < 2 ? overrides?.standardTargetIntervalSec : undefined;
  const standardLimit = practicalWindowLimit(halfSeconds);
  return {
    perHalf: interval && interval > 0
      ? Math.min(standardLimit, Math.ceil(halfSeconds / interval)) : standardLimit,
    extra: settings.rotationSpeed >= 2 || schedule?.extraStoppage ? 1 : 0,
    gap: Math.max(PRACTICAL_MINIMUM_SECONDS, (settings.rotationSpeed >= 2
      ? overrides?.frequentIntervalFloorSec : overrides?.standardIntervalFloorSec) ?? 0),
    shift: Math.max(PRACTICAL_MINIMUM_SECONDS, overrides?.minShiftSeconds ?? 0),
  };
}
