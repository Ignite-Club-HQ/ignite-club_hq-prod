import type { PitchBoardState, TimerState } from '@/components/pitch/types';
import { pitchSubAlertKey, scheduleIcpSubAlerts } from './pitchBoardRepository';
import { describePitchSubWindow, isPersonalPitchWindow, pitchSubPlayerReferences } from './pitchSubPreview';

type Plan = Pick<PitchBoardState,
  'teamId' | 'linkedEventId' | 'players' | 'subAlertRunId' | 'autoSubPlan' | 'autoSubActive' | 'autoSubPaused' | 'mockMode'>;
type ScheduleState = {
  run: string;
  signature?: string;
  tail: Promise<void>;
};

const runStorageKey = 'ignite-icp-pitch-alert-run';
const runLifetime = 6 * 60 * 60_000;

function ownsSavedRun(scope: string, run: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(runStorageKey) ?? 'null');
    return saved?.scope === scope && saved.run === run && saved.expires > Date.now();
  } catch { return false; }
}

function saveRunOwner(scope: string, run: string) {
  if (ownsSavedRun(scope, run)) return;
  try {
    localStorage.setItem(runStorageKey, JSON.stringify({ scope, run, expires: Date.now() + runLifetime }));
  } catch { /* the acknowledged server schedule and in-memory handoff still apply */ }
}

export function createIcpPitchSubSchedule(write = scheduleIcpSubAlerts) {
  const boards = new Map<string, ScheduleState>();
  return function sync(user: string, pitch: Plan, timer: Pick<TimerState,
    'currentHalf' | 'isRunning' | 'isGameFinished' | 'elapsedSeconds' | 'lastUpdateTime'>, source: 'board' | 'monitor') {
    const { teamId, subAlertRunId: run } = pitch;
    const key = JSON.stringify([user, teamId]);
    let board = boards.get(key);
    // Only an editable board can establish ownership. Restore only the exact
    // account, board and plan run if the operating system recreated the WebView.
    const restored = source === 'monitor' && !board && !!run && ownsSavedRun(key, run);
    if (source === 'monitor' && ((!board && !restored) || (board && run && board.run !== run))) return;
    if (!board) {
      if (!run) return;
      board = { run, tail: Promise.resolve(), ...(restored ? { signature: '' } : {}) };
      if (boards.size >= 24) boards.delete(boards.keys().next().value!);
      boards.set(key, board);
    }
    if (run && source === 'board') {
      board.run = run;
      if (pitch.autoSubActive) saveRunOwner(key, run);
    }

    const now = Date.now();
    if (!Number.isFinite(timer.lastUpdateTime) || !Number.isFinite(timer.elapsedSeconds)) return;
    const started = timer.lastUpdateTime - timer.elapsedSeconds * 1000;
    const elapsed = (now - started) / 1000;
    const windows = new Map<number, Plan['autoSubPlan']>();
    if (run && pitch.autoSubActive && !pitch.autoSubPaused && timer.isRunning && !timer.isGameFinished) {
      for (const move of pitch.autoSubPlan) {
        if (move.half !== timer.currentHalf || move.executed || move.skipped || move.time < Math.floor(elapsed)) continue;
        const time = Math.round(move.time);
        const window = windows.get(time);
        if (window) window.push(move);
        else windows.set(time, [move]);
      }
    }
    const alerts = [...windows].sort(([a], [b]) => a - b).slice(0, 30).map(([time, window]) => {
      const personal = isPersonalPitchWindow(window, pitch.mockMode);
      return {
        key: pitchSubAlertKey(run!, window[0], personal),
        dueMs: started + time * 1000,
        preview: describePitchSubWindow(window, pitch.players),
        players: pitchSubPlayerReferences(window, personal),
      };
    });
    if (!alerts.length && board.signature === undefined) return;
    const event = pitch.linkedEventId ?? null;
    const signature = JSON.stringify([event, alerts.map(a => [a.key, Math.round(a.dueMs / 5000), a.players, a.preview])]);
    if (signature === board.signature) return board.tail;
    board.signature = signature;

    const current = board;
    current.tail = current.tail.then(async () => {
      if (boards.get(key) !== current || current.signature !== signature) return;
      await write(teamId, event, user, alerts);
    }).catch(() => {
      if (current.signature === signature) current.signature = '';
      console.warn('Pitch Board substitution schedule was not confirmed');
    });
    return current.tail;
  };
}

export const syncIcpPitchSubSchedule = createIcpPitchSubSchedule();
