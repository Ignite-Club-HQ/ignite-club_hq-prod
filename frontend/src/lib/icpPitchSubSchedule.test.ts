import { afterEach, expect, it, vi } from 'vitest';
import { createIcpPitchSubSchedule } from './icpPitchSubSchedule';
import type { Player, SubstitutionEvent } from '@/components/pitch/types';

const time = 1_800_000_000_000;
const run = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const player = (id: number) => ({ id: `mock-${id}`, name: `Test ${id}` }) as Player;
const move = (half: 1 | 2, at: number, off: number, on: number) => ({
  half, time: at, playerOut: player(off), playerIn: player(on),
}) as SubstitutionEvent;
const pitch = {
  teamId: 'team-1', linkedEventId: 'evt-1', subAlertRunId: run, players: [],
  autoSubActive: true, autoSubPaused: false, mockMode: true,
  autoSubPlan: [move(1, 30, 1, 2), move(1, 180, 3, 4), move(2, 0, 2, 1), move(2, 90, 4, 3)],
};
const clock = (currentHalf: 1 | 2, elapsedSeconds: number, isRunning = true) => ({
  currentHalf, elapsedSeconds, isRunning, lastUpdateTime: Date.now(),
});
afterEach(() => { localStorage.clear(); vi.useRealTimers(); });

it('registers every upcoming window in each half and carries the same run from the board to the widget', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(time);
  const write = vi.fn().mockResolvedValue(2);
  const sync = createIcpPitchSubSchedule(write);
  await sync('owner', pitch, clock(1, 0), 'board');
  expect(write).toHaveBeenNthCalledWith(1, 'team-1', 'evt-1', 'owner', [
    expect.objectContaining({ key: `pitch-sub-${run}-1-30-self`, dueMs: time + 30_000 }),
    expect.objectContaining({ key: `pitch-sub-${run}-1-180-self`, dueMs: time + 180_000 }),
  ]);
  vi.setSystemTime(time + 5_000);
  await sync('owner', pitch, clock(1, 5), 'monitor');
  expect(write).toHaveBeenCalledTimes(1);
  vi.setSystemTime(time + 1_200_000);
  await sync('owner', pitch, clock(2, 0), 'monitor');
  expect(write).toHaveBeenNthCalledWith(2, 'team-1', 'evt-1', 'owner', [
    expect.objectContaining({ key: `pitch-sub-${run}-2-0-self`, dueMs: time + 1_200_000 }),
    expect.objectContaining({ key: `pitch-sub-${run}-2-90-self`, dueMs: time + 1_290_000 }),
  ]);
});

it('cancels on pause and recalculates when the timer resumes, for the owner only', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(time);
  const write = vi.fn().mockResolvedValue(2);
  const sync = createIcpPitchSubSchedule(write);
  await sync('owner', pitch, clock(1, 0), 'board');
  await sync('different-account', pitch, clock(1, 0), 'monitor');
  expect(write).toHaveBeenCalledTimes(1);
  vi.setSystemTime(time + 10_000);
  await sync('owner', pitch, clock(1, 10, false), 'monitor');
  expect(write).toHaveBeenNthCalledWith(2, 'team-1', 'evt-1', 'owner', []);
  vi.setSystemTime(time + 100_000);
  await sync('owner', pitch, clock(1, 10), 'monitor');
  expect(write.mock.calls[2][3][0].dueMs).toBe(time + 120_000);
});

it('recovers the active account’s schedule from the floating clock after a WebView reload', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(time);
  const previous = createIcpPitchSubSchedule(vi.fn().mockResolvedValue(2));
  await previous('owner', pitch, clock(1, 0), 'board');

  const write = vi.fn().mockResolvedValue(2);
  const resumed = createIcpPitchSubSchedule(write);
  await resumed('different-account', pitch, clock(2, 0), 'monitor');
  await resumed('owner', { ...pitch, subAlertRunId: 'stale-run' }, clock(2, 0), 'monitor');
  expect(write).not.toHaveBeenCalled();
  await resumed('owner', pitch, clock(2, 0), 'monitor');
  expect(write).toHaveBeenCalledOnce();
});
