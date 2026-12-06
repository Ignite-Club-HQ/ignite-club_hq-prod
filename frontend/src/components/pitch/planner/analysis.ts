import type { PitchPosition } from "../PositionBadge";

export interface PlannerPlayer {
  id: string;
  name: string;
  position: { x: number; y: number } | null;
  assignedPositions?: PitchPosition[];
  currentPitchPosition?: PitchPosition;
  minutesPlayed?: number;
  isInjured?: boolean;
  teamSide?: "a" | "b";
}

export interface PlannerSubstitutionEvent<P extends PlannerPlayer = PlannerPlayer> {
  time: number;
  half: 1 | 2;
  playerOut: P;
  playerIn: P;
  positionSwap?: { player: P; fromPosition: PitchPosition; toPosition: PitchPosition };
  executed?: boolean;
  skipped?: boolean;
}

export interface PlayerTimeForecast<P extends PlannerPlayer = PlannerPlayer> {
  player: P;
  predictedMinutes: number;
  predictedSeconds: number;
  percentageOfGame: number;
  startsOnPitch: boolean;
  gkRole?: "full" | "1h" | "2h";
}

export interface FairnessPlayerStat {
  playerId: string;
  playerName: string;
  totalSeconds: number;
  shortShifts: number;
  bounceBacks: number;
  startsOnPitch: boolean;
}

export interface FairnessReport {
  perPlayer: FairnessPlayerStat[];
  spreadSeconds: number;
  minSeconds: number;
  maxSeconds: number;
  avgSeconds: number;
  totalShortShifts: number;
  totalBounceBacks: number;
  totalSubs: number;
  grade: "excellent" | "good" | "fair" | "poor";
}

const FAIRNESS_SHORT_SHIFT_SECONDS = 180;
const FAIRNESS_BOUNCE_BACK_SECONDS = 180;

export function inferredOutfieldPosition(
  player: Pick<PlannerPlayer, "currentPitchPosition" | "assignedPositions">,
): PitchPosition {
  if (player.currentPitchPosition && player.currentPitchPosition !== "GK") {
    return player.currentPitchPosition;
  }
  return player.assignedPositions?.find((position) => position !== "GK") || "MID";
}

export function inferredPitchPosition(
  player: Pick<PlannerPlayer, "currentPitchPosition" | "assignedPositions">,
): PitchPosition {
  if (player.currentPitchPosition) return player.currentPitchPosition;
  if (player.assignedPositions?.length === 1 && player.assignedPositions[0] === "GK") {
    return "GK";
  }
  return inferredOutfieldPosition(player);
}

export function prefersPitchPosition(
  player: Pick<PlannerPlayer, "assignedPositions">,
  position: PitchPosition,
): boolean {
  return !player.assignedPositions?.length || player.assignedPositions.includes(position);
}

export const normalizeRotationSpeed = (speed: number | null | undefined): number => {
  const normalized = typeof speed === "number" ? speed : 1;
  if (normalized >= 2) return 2;
  return 1;
};

/** Project only the unplayed portion, starting with every player's recorded seconds. */
export function projectPlayingTime<P extends PlannerPlayer>(
  players: P[],
  plan: PlannerSubstitutionEvent<P>[],
  halfSeconds: number,
  currentHalf: 1 | 2 = 1,
  elapsedSeconds = 0,
) {
  const half = Math.max(0, halfSeconds);
  const finish = half * 2;
  const start = (currentHalf - 1) * half + Math.max(0, Math.min(half, elapsedSeconds));
  const ids = new Set(players.map(player => player.id));
  const onPitch = new Set(players.filter(player => player.position !== null).map(player => player.id));
  const totals = new Map(players.map(player => [player.id, Math.max(0, player.minutesPlayed || 0)]));
  const stints = new Map<string, { start: number; end: number }[]>();
  for (const id of onPitch) stints.set(id, [{ start, end: finish }]);
  const events = plan
    .filter(sub => !sub.executed && !sub.skipped && sub.time >= 0 && sub.time <= half)
    .map(sub => ({ sub, time: (sub.half - 1) * half + sub.time }))
    .filter(event => event.time >= start)
    .sort((a, b) => a.sub.half - b.sub.half || a.sub.time - b.sub.time);
  let previous = start;
  for (const { sub, time } of events) {
    for (const id of onPitch) totals.set(id, (totals.get(id) ?? 0) + time - previous);
    previous = time;
    const out = sub.playerOut.id;
    const incoming = sub.playerIn.id;
    const swap = sub.positionSwap?.player.id;
    if (!onPitch.has(out) || onPitch.has(incoming) || !ids.has(incoming) ||
      (swap && (swap === out || !onPitch.has(swap)))) continue;
    const outgoingStints = stints.get(out);
    const outgoingStint = outgoingStints?.[outgoingStints.length - 1];
    if (outgoingStint) outgoingStint.end = time;
    const incomingStints = stints.get(incoming) ?? [];
    incomingStints.push({ start: time, end: finish });
    stints.set(incoming, incomingStints);
    onPitch.delete(out);
    onPitch.add(incoming);
  }
  for (const id of onPitch) totals.set(id, (totals.get(id) ?? 0) + finish - previous);
  return { totals, stints, start, finish };
}

export function calculateTimeForecasts<P extends PlannerPlayer>(
  players: P[],
  plan: PlannerSubstitutionEvent<P>[],
  minutesPerHalf: number,
  preferredSecondHalfGkId?: string,
  rotateGkAtHalftime: boolean = true,
  currentHalf: 1 | 2 = 1,
  currentElapsedSeconds: number = 0,
): PlayerTimeForecast<P>[] {
  const totalGameMinutes = minutesPerHalf * 2;
  const playersOnPitch = players.filter(player => player.position !== null);
  const { totals } = projectPlayingTime(players, plan, minutesPerHalf * 60, currentHalf, currentElapsedSeconds);

  const startingGk = playersOnPitch.find((player) => inferredPitchPosition(player) === "GK");
  const gkSwapSub = startingGk
    ? plan.find(sub => !sub.executed && !sub.skipped && sub.half === 2 && sub.time === 0 && sub.playerOut.id === startingGk.id)
    : null;
  const preferredSecondHalfGk = preferredSecondHalfGkId
    ? players.find((player) => player.id === preferredSecondHalfGkId && player.id !== startingGk?.id)
    : undefined;
  const inferredSecondHalfGk = rotateGkAtHalftime && currentHalf === 1
    ? preferredSecondHalfGk || gkSwapSub?.positionSwap?.player || gkSwapSub?.playerIn
    : undefined;

  const gkRoles = new Map<string, "full" | "1h" | "2h">();
  if (startingGk) {
    if (inferredSecondHalfGk) {
      gkRoles.set(startingGk.id, "1h");
      gkRoles.set(inferredSecondHalfGk.id, "2h");
    } else {
      gkRoles.set(startingGk.id, "full");
    }
  }

  return players.map(player => {
    const predictedSeconds = totals.get(player.id) ?? 0;
    return {
      player,
      predictedSeconds,
      predictedMinutes: Math.round(predictedSeconds / 60),
      percentageOfGame: totalGameMinutes > 0 ? Math.round(predictedSeconds / 60 / totalGameMinutes * 100) : 0,
      startsOnPitch: player.position !== null,
      gkRole: gkRoles.get(player.id),
    };
  }).sort((a, b) => b.predictedSeconds - a.predictedSeconds);
}

export function calculateFairnessReport<P extends PlannerPlayer>(
  players: P[],
  plan: PlannerSubstitutionEvent<P>[],
  minutesPerHalf: number,
  currentHalf: 1 | 2 = 1,
  currentElapsedSeconds = 0,
): FairnessReport {
  const { totals: projected, stints, start } = projectPlayingTime(
    players, plan, minutesPerHalf * 60, currentHalf, currentElapsedSeconds,
  );

  const perPlayer = players.map((player): FairnessPlayerStat => {
    const playerStints = stints.get(player.id) || [];
    const totalSeconds = projected.get(player.id) ?? 0;
    let shortShifts = 0;
    let bounceBacks = 0;

    playerStints.forEach((stint, index) => {
      const duration = Math.max(0, stint.end - stint.start);
      // An already-in-progress stint has an unknown start on a restored board.
      if (duration > 0 && (start === 0 || stint.start > start) && duration < FAIRNESS_SHORT_SHIFT_SECONDS) shortShifts++;
      if (index > 0) {
        const gap = stint.start - playerStints[index - 1].end;
        if (gap > 0 && gap < FAIRNESS_BOUNCE_BACK_SECONDS) bounceBacks++;
      }
    });

    return {
      playerId: player.id,
      playerName: player.name,
      totalSeconds,
      shortShifts,
      bounceBacks,
      startsOnPitch: player.position !== null,
    };
  });

  const totals = perPlayer.map((stat) => stat.totalSeconds);
  const minSeconds = totals.length ? Math.min(...totals) : 0;
  const maxSeconds = totals.length ? Math.max(...totals) : 0;
  const avgSeconds = totals.length
    ? totals.reduce((total, seconds) => total + seconds, 0) / totals.length
    : 0;
  const spreadSeconds = maxSeconds - minSeconds;
  const totalShortShifts = perPlayer.reduce((total, stat) => total + stat.shortShifts, 0);
  const totalBounceBacks = perPlayer.reduce((total, stat) => total + stat.bounceBacks, 0);
  const spreadMinutes = spreadSeconds / 60;

  let grade: FairnessReport["grade"];
  if (spreadMinutes <= 4 && totalShortShifts === 0 && totalBounceBacks === 0) grade = "excellent";
  else if (spreadMinutes <= 7 && totalShortShifts <= 1 && totalBounceBacks <= 1) grade = "good";
  else if (spreadMinutes <= 12 && totalShortShifts <= 3) grade = "fair";
  else grade = "poor";

  return {
    perPlayer: perPlayer.sort((a, b) => b.totalSeconds - a.totalSeconds),
    spreadSeconds,
    minSeconds,
    maxSeconds,
    avgSeconds,
    totalShortShifts,
    totalBounceBacks,
    totalSubs: plan.length,
    grade,
  };
}
