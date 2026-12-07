import { executeSubstitutionWindows, getPendingConfirmationMoves, getSubKey, getSubTotalSeconds, markSubsExecuted } from "../autoSubHelpers";
import { recalculateRemainingPlanTeamAware } from "../pitchStateUtils";
import type { AutoSubPlanSettings } from "../planner/advancedOverrides";
import { getPracticalLimits } from "../planner/practicalSchedule";
import { planHonoursSettings } from "../planner/validation";
import type { Player, SubstitutionEvent } from "../types";
import { assertValidPlan } from "./assertValidPlan";

export const SUB_WINDOW_GRACE_SECONDS = 60;

export interface SubWindowClock {
  half: 1 | 2;
  elapsed: number;
  halfSeconds: number;
  atHalftime?: boolean;
}

/** A later whistle supersedes earlier windows. Treat halftime as its own window. */
export function getSubWindowsAtClock(plan: SubstitutionEvent[], clock: SubWindowClock) {
  const { half, elapsed, atHalftime } = clock;
  if (elapsed >= clock.halfSeconds) return { actionable: [], missed: [] };
  const due = plan.filter(move => !move.executed && !move.skipped &&
    (move.half < half || (move.half === half && move.time <= elapsed)));
  const latest = due.reduce<SubstitutionEvent | undefined>((last, move) =>
    !last || move.half > last.half || (move.half === last.half && move.time > last.time) ? move : last,
  undefined);

  if (!latest) return { actionable: [], missed: [] };
  if (atHalftime) return {
    actionable: due.filter(move => move.half === 2),
    missed: due.filter(move => move.half === 1),
  };
  const sameWindow = latest.half === half && elapsed - latest.time <= SUB_WINDOW_GRACE_SECONDS &&
    due.every(move => move.half === latest.half && move.time === latest.time);
  return sameWindow ? { actionable: due, missed: [] } : { actionable: [], missed: due };
}

export function creditPitchTime(players: Player[], checkpoint: number | undefined, elapsed: number): Player[] {
  if (checkpoint === undefined || !Number.isFinite(checkpoint) || checkpoint < 0 || elapsed <= checkpoint) return players;
  return players.map(player => player.position === null ? player : {
    ...player,
    minutesPlayed: Math.min(elapsed, (player.minutesPlayed ?? 0) + elapsed - checkpoint),
  });
}

interface RebuildAfterSkipArgs {
  plan: SubstitutionEvent[];
  skipped: SubstitutionEvent[];
  players: Player[];
  teamSize: number;
  clock: SubWindowClock;
  settings?: AutoSubPlanSettings;
  rotateKeeper?: boolean;
}

/** Preserve the completed history and rebuild from the lineup that actually played. */
export function rebuildAfterSkippedWindow({
  plan, skipped, players, teamSize, clock, settings, rotateKeeper = true,
}: RebuildAfterSkipArgs): SubstitutionEvent[] {
  const matched = getPendingConfirmationMoves(plan, skipped);
  const anchor = matched[matched.length - 1];
  if (!anchor) return plan;
  const missed = getSubWindowsAtClock(plan, clock).missed;
  const marked = markSubsExecuted(plan, [...matched, ...missed].map(getSubKey), true);
  const history = marked.filter(move => move.executed);
  const isBreak = clock.atHalftime && !matched.some(move => move.half === 2);
  const half = isBreak ? 1 : clock.half;
  const elapsed = isBreak ? clock.halfSeconds : clock.elapsed;
  const total = (clock.half - 1) * clock.halfSeconds + clock.elapsed;
  if (clock.half === 2 && clock.elapsed >= clock.halfSeconds) return history;
  const minimumLead = settings?.advancedOverrides?.practicalSchedule
    ? getPracticalLimits(clock.halfSeconds, settings).shift : 0;
  const upcoming = (move: SubstitutionEvent) =>
    getSubTotalSeconds(move, clock.halfSeconds) > total ||
    (isBreak && move.half === 2 && move.time === 0);
  const used = new Set(history.map(getSubKey));
  const eligible = (moves: SubstitutionEvent[], fallback = false) => {
    const remaining = moves.filter(move => !move.executed && !move.skipped && !used.has(getSubKey(move)) &&
      upcoming(move) && (!fallback || getSubTotalSeconds(move, clock.halfSeconds) >= total + minimumLead ||
        (isBreak && move.half === 2 && move.time === 0)));
    // An invalid window can invalidate descendants. Replay only whole windows on
    // the actual lineup, keeping independently playable later windows.
    const { skippedSubKeys } = executeSubstitutionWindows(remaining, players,
      settings?.advancedOverrides?.restrictToPreferredPositions);
    const invalid = new Set(skippedSubKeys);
    const playable = remaining.filter(move => !invalid.has(getSubKey(move)));
    if (assertValidPlan([...history, ...playable], { players, previousPlan: marked })) return [];
    if (settings && !planHonoursSettings(players, playable, clock.halfSeconds, settings, half, elapsed)) return [];
    return playable;
  };

  const next = eligible(recalculateRemainingPlanTeamAware(
    players, teamSize, clock.halfSeconds, elapsed, half, anchor, rotateKeeper, settings, marked,
  ));
  return [...history, ...(next.length ? next : eligible(marked, true))];
}
