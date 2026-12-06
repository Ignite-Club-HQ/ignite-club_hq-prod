import type { PlannerPlayer, PlannerSubstitutionEvent } from "./analysis";
import type { AutoSubPlanSettings } from "./advancedOverrides";

export function isPlanPlayableFromPlayers<
  P extends Pick<PlannerPlayer, "id" | "position" | "isInjured">,
  S extends {
    half: 1 | 2;
    time: number;
    playerOut: Pick<PlannerPlayer, "id">;
    playerIn: Pick<PlannerPlayer, "id">;
    positionSwap?: { player: Pick<PlannerPlayer, "id"> };
    executed?: boolean;
    skipped?: boolean;
  },
>(players: P[], plan: S[], halfDurationSeconds: number): boolean {
  const playersById = new Map(players.map(player => [player.id, player]));
  const slots = new Set<string>();
  const onPitch = new Set(
    players.filter((player) => player.position !== null).map((player) => player.id),
  );
  const remainingPlan = plan
    .filter((substitution) => !substitution.executed && !substitution.skipped)
    .sort((a, b) =>
      (a.half === 1 ? a.time : halfDurationSeconds + a.time) -
      (b.half === 1 ? b.time : halfDurationSeconds + b.time));

  for (const substitution of remainingPlan) {
    const outgoing = substitution.playerOut.id;
    const incoming = substitution.playerIn.id;
    const swap = substitution.positionSwap?.player.id;
    const key = `${substitution.half}-${substitution.time}-${outgoing}`;
    const replacement = playersById.get(incoming);
    if (slots.has(key) || !replacement || replacement.isInjured ||
      !onPitch.has(outgoing) || onPitch.has(incoming) ||
      (swap && (!onPitch.has(swap) || swap === outgoing || playersById.get(swap)?.isInjured))) {
      return false;
    }
    slots.add(key);
    onPitch.delete(substitution.playerOut.id);
    onPitch.add(substitution.playerIn.id);
  }

  return true;
}

/** Verify the coach's hard constraints on replay, including compacted candidates. */
export function planHonoursSettings<P extends PlannerPlayer>(
  players: P[],
  plan: PlannerSubstitutionEvent<P>[],
  halfSeconds: number,
  settings: AutoSubPlanSettings,
  half: 1 | 2 = 1,
  elapsed = 0,
): boolean {
  if (!isPlanPlayableFromPlayers(players, plan, halfSeconds)) return false;
  const sides = new Set(players.map(player => player.teamSide));
  if (sides.size > 1) {
    const sidesByPlayer = new Map(players.map(player => [player.id, player.teamSide]));
    if (plan.some(sub => !sub.executed && !sub.skipped &&
      (sidesByPlayer.get(sub.playerOut.id) !== sidesByPlayer.get(sub.playerIn.id) ||
        (sub.positionSwap && sidesByPlayer.get(sub.positionSwap.player.id) !== sidesByPlayer.get(sub.playerOut.id))))) return false;
    return [...sides].every(side => planHonoursSettings(
      players.filter(player => player.teamSide === side),
      plan.filter(sub => sidesByPlayer.get(sub.playerOut.id) === side), halfSeconds, settings, half, elapsed,
    ));
  }
  const start = (half - 1) * halfSeconds + Math.max(0, Math.min(elapsed, halfSeconds));
  const intervalFloor = settings.rotationSpeed >= 2
    ? settings.advancedOverrides?.frequentIntervalFloorSec
    : settings.advancedOverrides?.standardIntervalFloorSec;
  const minShift = settings.advancedOverrides?.minShiftSeconds;
  const roles = new Map(players.filter(p => p.position !== null).map(p => [p.id, p.currentPitchPosition]));
  const started = new Map([...roles.keys()].map(id => [id, start]));
  let lastOutfieldWindow: number | undefined;
  let lastWindow: number | undefined;
  let changes = 0;

  for (const sub of plan.filter(move => !move.executed && !move.skipped)
    .sort((a, b) => a.half - b.half || a.time - b.time)) {
    const absolute = (sub.half - 1) * halfSeconds + sub.time;
    if (sub.time < 0 || sub.time > halfSeconds || absolute < start || absolute >= halfSeconds * 2) return false;
    if (absolute !== lastWindow) {
      changes = 0;
      lastWindow = absolute;
    }
    if (++changes > 1 && settings.disableBatchSubs) return false;
    const keeperHandover = sub.half === 2 && sub.time === 0 &&
      (roles.get(sub.playerOut.id) === "GK" || sub.playerOut.currentPitchPosition === "GK");
    if (sub.positionSwap && settings.disablePositionSwaps && !keeperHandover) return false;
    if (!keeperHandover) {
      const since = started.get(sub.playerOut.id);
      if (minShift !== undefined && since !== undefined && absolute - since < minShift) return false;
      if (lastOutfieldWindow !== absolute && intervalFloor !== undefined &&
        lastOutfieldWindow !== undefined && absolute - lastOutfieldWindow < intervalFloor) return false;
      lastOutfieldWindow = absolute;
    }
    const outgoingRole = roles.get(sub.playerOut.id);
    roles.delete(sub.playerOut.id);
    roles.set(sub.playerIn.id, sub.positionSwap?.fromPosition ?? outgoingRole);
    if (sub.positionSwap) roles.set(sub.positionSwap.player.id, sub.positionSwap.toPosition);
    started.delete(sub.playerOut.id);
    started.set(sub.playerIn.id, absolute);
  }
  return true;
}
