import type { PlannerPlayer } from "./analysis";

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
