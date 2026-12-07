import {
  inferredPitchPosition, prefersPitchPosition, projectPlayingTime,
} from "./analysis";
import type { PitchPosition } from "../PositionBadge";
import type { AutoSubPlanSettings } from "./advancedOverrides";
import type { Player, SubstitutionEvent } from "./scheduler";
import { getPracticalLimits, ordinaryWindows } from "./practicalSchedule";

type State = {
  lineup: number[];
  totals: number[];
  onSince: number[];
  windows: [number, number];
  lastWindow: number;
  cadence: string;
  plan: SubstitutionEvent[];
  positionExceptions: number;
};

const FIRST_MOVES_PER_WINDOW = 8;
const SECOND_MOVES_PER_WINDOW = 4;

/**
 * Search over timer windows and legal lineups together. Keep a small group of
 * candidates for each stoppage count so early choices leave room for halftime
 * handovers and reserves who can only replace certain positions.
 */
export function buildPracticalRotation(
  roster: Player[],
  halfSeconds: number,
  half: 1 | 2,
  elapsed: number,
  secondKeeper: Player | null,
  settings: AutoSubPlanSettings,
): SubstitutionEvent[] {
  const limits = getPracticalLimits(halfSeconds, settings);
  const statesPerBudget = halfSeconds <= 900 ? 24 : 12;
  const schedule = settings.advancedOverrides?.practicalSchedule;
  const strict = settings.advancedOverrides?.restrictToPreferredPositions === true;
  const start = (half - 1) * halfSeconds + elapsed;
  const finish = halfSeconds * 2;
  const starters = roster.flatMap((player, index) => player.position ? [index] : []);
  const slots = starters.map(index => inferredPitchPosition(roster[index]));
  const keeperSlot = slots.indexOf("GK");
  const firstKeeper = starters[keeperSlot];
  const nextKeeper = roster.findIndex(p => p.id === secondKeeper?.id);
  const needsHandover = keeperSlot !== -1 && nextKeeper !== -1 && half === 1 && start <= halfSeconds;
  const maxMoves = settings.disableBatchSubs ? 1 : 2;
  const playedWindows = schedule?.completedWindows ?? [];
  const initialWindows: [number, number] = [
    playedWindows.filter(at => at < halfSeconds).length,
    playedWindows.filter(at => at >= halfSeconds).length,
  ];
  const keeperOnly = (p: Player) => p.assignedPositions?.length === 1 && p.assignedPositions[0] === "GK";
  const pool = roster.flatMap((player, i) => {
    if (player.isInjured) return [];
    if (needsHandover && (i === firstKeeper || i === nextKeeper)) return [i];
    return i !== firstKeeper && !keeperOnly(player) ? [i] : [];
  });
  const knownPositions = [...new Set<PitchPosition>([...slots, "GK"])];
  const preferences = roster.map(player =>
    new Set(knownPositions.filter(position => prefersPitchPosition(player, position))));
  const prefer = (player: number, position: PitchPosition) => preferences[player].has(position);
  const legal = (player: number, position: PitchPosition) => !roster[player].isInjured &&
    (!strict || prefer(player, position)) &&
    (position === "GK" || !keeperOnly(roster[player]) || (!strict && needsHandover && player === firstKeeper));
  const priority = new Map(settings.advancedOverrides?.playerPriorityOrder?.map((id, index) => [id, index]));

  const metrics = (state: State, remaining: number) => {
    let min = Infinity;
    let max = 0;
    let variance = 0;
    let sum = 0;
    const onPitch = new Set(state.lineup);
    for (const id of pool) {
      const seconds = state.totals[id] + (onPitch.has(id) ? remaining : 0);
      min = Math.min(min, seconds);
      max = Math.max(max, seconds);
      sum += seconds;
      variance += seconds * seconds;
    }
    return {
      minimum: pool.length ? min : 0,
      spread: pool.length ? max - min : 0,
      variance: pool.length ? variance - sum * sum / pool.length : 0,
    };
  };

  const initial: State = {
    lineup: starters,
    totals: roster.map(p => Math.max(0, p.minutesPlayed || 0)),
    onSince: roster.map(() => start),
    windows: initialWindows,
    lastWindow: playedWindows[playedWindows.length - 1] ?? -Infinity,
    cadence: "",
    plan: [],
    positionExceptions: 0,
  };

  const advance = (state: State, seconds: number): State => {
    const totals = [...state.totals];
    for (const index of state.lineup) totals[index] += seconds;
    return { ...state, totals };
  };

  const apply = (state: State, at: number, slot: number, incoming: number, swapSlot = -1): State => {
    const outgoing = state.lineup[slot];
    const previousRole = swapSlot === -1 ? slots[slot] : slots[swapSlot];
    const lineup = [...state.lineup];
    lineup[slot] = swapSlot === -1 ? incoming : state.lineup[swapSlot];
    if (swapSlot !== -1) lineup[swapSlot] = incoming;
    const onSince = [...state.onSince];
    onSince[incoming] = at;
    const move: SubstitutionEvent = {
      half: at < halfSeconds ? 1 : 2,
      time: at < halfSeconds ? at : at - halfSeconds,
      playerOut: roster[outgoing],
      playerIn: roster[incoming],
      executed: false,
      ...(swapSlot === -1 ? {} : { positionSwap: {
        player: roster[state.lineup[swapSlot]], fromPosition: slots[swapSlot], toPosition: slots[slot],
      } }),
    };
    return {
      ...state, lineup, onSince, plan: [...state.plan, move],
      positionExceptions: state.positionExceptions + Number(!prefer(incoming, previousRole)),
    };
  };

  const canLeave = (state: State, slot: number, at: number) =>
    slot !== keeperSlot && at - state.onSince[state.lineup[slot]] >= limits.shift;

  const replacements = (state: State, at: number, exclude: Set<number>, limit: number) => {
    const onPitch = new Set(state.lineup);
    const incoming = roster.flatMap((_, i) => !onPitch.has(i) && !exclude.has(i) ? [i] : []);
    const result: { slot: number; incoming: number; swapSlot?: number; gain: number; preference: number; priority: number }[] = [];
    for (let slot = 0; slot < slots.length; slot++) {
      if (!canLeave(state, slot, at)) continue;
      const outgoing = state.lineup[slot];
      for (const index of incoming) {
        const gain = state.totals[outgoing] - state.totals[index];
        const priorityRank = priority.get(roster[index].id) ?? roster.length;
        if (legal(index, slots[slot])) {
          result.push({ slot, incoming: index, gain, preference: Number(prefer(index, slots[slot])), priority: priorityRank });
          if (prefer(index, slots[slot])) continue;
        }
        if (settings.disablePositionSwaps) continue;
        const swapSlot = slots.findIndex((role, other) => other !== slot && other !== keeperSlot &&
          state.onSince[state.lineup[other]] !== at && legal(index, role) && prefer(index, role) &&
          legal(state.lineup[other], slots[slot]) && prefer(state.lineup[other], slots[slot]));
        if (swapSlot !== -1) result.push({ slot, incoming: index, swapSlot, gain, preference: 1, priority: priorityRank });
      }
    }
    return result.sort((a, b) => b.gain - a.gain || b.preference - a.preference || a.priority - b.priority).slice(0, limit);
  };

  const halftime = (state: State): State[] => {
    if (!needsHandover || !legal(nextKeeper, "GK")) return needsHandover ? [] : [state];
    const swapSlot = state.lineup.indexOf(nextKeeper);
    if (swapSlot === -1) return [apply(state, halfSeconds, keeperSlot, nextKeeper)];
    return roster.flatMap((_, index) =>
      !state.lineup.includes(index) && legal(index, slots[swapSlot])
        ? [apply(state, halfSeconds, keeperSlot, index, swapSlot)] : []);
  };

  const canSpendWindow = (state: State, index: 0 | 1, at: number) => {
    if (at - state.lastWindow < limits.gap) return false;
    const count = state.windows[index] + 1;
    return Math.max(0, count - limits.perHalf) + Math.max(0, state.windows[1 - index] - limits.perHalf) <= limits.extra;
  };

  const candidatesAt = (state: State, at: number): State[] => {
    const atHalf = at === halfSeconds && half === 1;
    const options = atHalf ? halftime(state) : [state];
    if (at === finish) return options;
    const index = at < halfSeconds ? 0 : 1;
    const movesAvailable = maxMoves - (atHalf && needsHandover ? 1 : 0);
    if (movesAvailable === 0 || at - state.lastWindow < limits.gap ||
      (!atHalf && !canSpendWindow(state, index, at))) return options;
    const candidates = [...options];
    for (const option of options) {
      const excluded = new Set<number>();
      if (atHalf && needsHandover) excluded.add(state.lineup[keeperSlot]);
      for (const first of replacements(option, at, excluded, FIRST_MOVES_PER_WINDOW)) {
        const firstMove = apply(option, at, first.slot, first.incoming, first.swapSlot);
        if (!atHalf) {
          firstMove.windows = [...option.windows];
          firstMove.windows[index]++;
          firstMove.cadence = option.cadence + "/" + at;
        }
        firstMove.lastWindow = at;
        candidates.push(firstMove);
        if (movesAvailable < 2) continue;
        const removed = new Set([...excluded, option.lineup[first.slot]]);
        for (const second of replacements(firstMove, at, removed, SECOND_MOVES_PER_WINDOW)) {
          candidates.push(apply(firstMove, at, second.slot, second.incoming, second.swapSlot));
        }
      }
    }
    return candidates;
  };

  // Use more candidate times in short matches. Mini-league sides share the
  // same grid of actual stoppages, so their independent plans can run together.
  const grid = Math.max(60, Math.ceil(halfSeconds / 900) * 60);
  const guard = settings.advancedOverrides?.halftimeGuardSeconds ?? 0;
  const times = [finish];
  if (half === 1 && start <= halfSeconds) times.push(halfSeconds);
  for (let side = half - 1; side < 2; side++) {
    const origin = side * halfSeconds;
    const count = limits.perHalf + (side === 1 ? limits.extra : 0);
    const windows = schedule?.sharedCadence
      ? Array.from({ length: count }, (_, i) => Math.round(halfSeconds * (i + 1) / (count + 1)))
      : Array.from({ length: Math.floor(halfSeconds / grid) }, (_, i) => (i + 1) * grid);
    let lastShared = -Infinity;
    for (const time of windows) {
      const at = origin + time;
      if (at < start + limits.shift || time < limits.shift || time > halfSeconds - limits.shift ||
        Math.abs(at - halfSeconds) < guard ||
        (schedule?.sharedCadence && at - lastShared < limits.gap)) continue;
      times.push(at);
      lastShared = at;
    }
  }
  times.sort((a, b) => a - b);

  let states = [initial];
  let previousTime = start;
  const target = settings.maxSpreadMinutes * 60;
  for (const at of times) {
    const buckets = new Map<string, { state: State; score: number; signature: string; cadence: string }[]>();
    const remaining = finish - at;
    for (const state of states) {
      for (const candidate of candidatesAt(advance(state, at - previousTime), at)) {
        const side = at < halfSeconds ? 0 : 1;
        const halfRemaining = halfSeconds * (side + 1) - at;
        const slotsLeft = Math.max(0, limits.perHalf - candidate.windows[side]);
        const horizon = Math.min(remaining, Math.max(grid, limits.gap, halfRemaining / (slotsLeft + 1)));
        const value = metrics(candidate, horizon);
        const score = at === finish
          ? Number(value.spread > target) * 1e9 + (value.spread <= target ? candidate.plan.length * 1e6 : 0)
            - value.minimum * 10000 + value.spread * 100 + candidate.positionExceptions
          : value.variance - value.minimum * 12 + candidate.positionExceptions * 100 + candidate.plan.length;
        const key = candidate.windows.join("/");
        const bucket = buckets.get(key) ?? [];
        if (bucket.length < statesPerBudget || score < bucket[bucket.length - 1].score) {
          const signature = `${candidate.lineup}|${candidate.totals}|${candidate.onSince}|${candidate.lastWindow}`;
          if (bucket.some(item => item.signature === signature)) continue;
          const cadence = candidate.cadence;
          const sameCadence = bucket.filter(item => item.cadence === cadence);
          if (sameCadence.length >= 3) {
            const weakest = sameCadence[sameCadence.length - 1];
            if (score >= weakest.score) continue;
            bucket.splice(bucket.indexOf(weakest), 1);
          }
          bucket.push({ state: candidate, score, signature, cadence });
          bucket.sort((a, b) => a.score - b.score);
          if (bucket.length > statesPerBudget) bucket.pop();
          buckets.set(key, bucket);
        }
      }
    }
    states = [...buckets.values()].flatMap(bucket => bucket.map(item => item.state));
    previousTime = at;
  }

  const ranked = states.map(state => ({ state, ...metrics(state, 0), windows: state.windows[0] + state.windows[1] }));
  type Ranked = typeof ranked[number];
  const compare = (a: Ranked, b: Ranked) => Number(a.spread > target) - Number(b.spread > target) ||
    (a.spread <= target ? a.windows - b.windows || a.state.plan.length - b.state.plan.length : 0) ||
    b.minimum - a.minimum || a.spread - b.spread ||
    a.state.positionExceptions - b.state.positionExceptions ||
    a.windows - b.windows || a.state.plan.length - b.state.plan.length;
  ranked.sort(compare);
  let best = ranked[0];
  if (!best || best.spread <= target || schedule?.sharedCadence) return best?.state.plan ?? [];

  // Adjust nearby times for the best lineups the grid found. Moving an
  // entire window keeps its changes together and creates no new stoppage.
  for (const seed of ranked.slice(0, 6)) {
    let candidate = seed;
    const windows = ordinaryWindows(seed.state.plan, halfSeconds);
    for (let i = 0; i < windows.length; i++) {
      const at = windows[i];
      const origin = at < halfSeconds ? 0 : halfSeconds;
      const previous = windows[i - 1] ?? initial.lastWindow;
      const next = windows[i + 1] ?? Infinity;
      const halftimeMoves = candidate.state.plan.some(move => move.half === 2 && move.time === 0);
      const earliest = Math.max(at - grid, start + limits.shift, origin + limits.shift, previous + limits.gap,
        origin && halftimeMoves ? halfSeconds + limits.gap : 0);
      const latest = Math.min(at + grid, origin + halfSeconds - limits.shift, next - limits.gap,
        origin === 0 && halftimeMoves ? halfSeconds - limits.gap : Infinity);
      const absoluteTime = (move: SubstitutionEvent) => (move.half - 1) * halfSeconds + move.time;

      let improved = candidate;
      let improvedTime = at;
      for (let time = Math.ceil(earliest / 30) * 30; time <= latest; time += 30) {
        if (time === at || Math.abs(time - halfSeconds) < guard) continue;
        const plan = candidate.state.plan.map(move => absoluteTime(move) === at
          ? { ...move, time: time - origin } : move);
        const { totals, stints } = projectPlayingTime(roster, plan, halfSeconds, half, elapsed);
        if ([...stints.values()].some(shifts =>
          shifts.some(shift => shift.end - shift.start < limits.shift))) continue;
        const seconds = pool.map(index => totals.get(roster[index].id) ?? 0);
        const minimum = seconds.length ? Math.min(...seconds) : 0;
        const spread = seconds.length ? Math.max(...seconds) - minimum : 0;
        const tuned = { ...candidate, minimum, spread, state: { ...candidate.state, plan } };
        if (compare(tuned, improved) < 0) {
          improved = tuned;
          improvedTime = time;
        }
      }
      candidate = improved;
      windows[i] = improvedTime;
      if (compare(candidate, best) < 0) best = candidate;
    }
  }
  return best.state.plan;
}
