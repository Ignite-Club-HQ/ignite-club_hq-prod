import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { STAFF_GAME_RSVP_POINTS_FILE } from './supabase-structural-release.mjs';

test('the approved staff game RSVP rule preserves existing triggers and points history', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ignite-staff-game-rsvp-'));
  const database = join(directory, 'data');
  const options = { env: { PATH: process.env.PATH, HOME: directory, LANG: 'C.UTF-8' },
    encoding: 'utf8', timeout: 60000 };
  const command = (program, ...args) => {
    const result = spawnSync(program, args, options);
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    return result.stdout;
  };
  const connection = ['-XAt', '-h', directory, '-p', '55446', '-U', 'rehearsal',
    '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];
  const psql = (...args) => command('psql', ...connection, ...args);
  let started = false;
  try {
    command('initdb', '-D', database, '-A', 'trust', '-U', 'rehearsal', '--no-locale');
    command('pg_ctl', '-D', database, '-l', join(directory, 'log'),
      '-o', `-c listen_addresses='' -k ${directory} -p 55446`, '-w', 'start');
    started = true;
    assert.match(psql('-f', 'scripts/staff-game-rsvp-points-fixture.sql',
      '-f', `supabase/migrations/${STAFF_GAME_RSVP_POINTS_FILE}`,
      '-f', 'scripts/staff-game-rsvp-points-assertions.sql'), /PASS: staff attendance/);

    const writeRsvp = promisify(execFile);
    const rsvp = id => `INSERT INTO public.rsvps VALUES
      (${id},'00000000-0000-0000-0000-000000000403',null,null,'00000000-0000-0000-0000-000000000100','going');`;
    await Promise.all([
      writeRsvp('psql', [...connection, '-c', `BEGIN; ${rsvp(9)} SELECT pg_sleep(0.3); COMMIT;`], options),
      writeRsvp('psql', [...connection, '-c', rsvp(10)], options),
    ]);
    assert.equal(psql('-c', `SELECT array_agg(amount) FROM public.points_history
      WHERE user_id = '00000000-0000-0000-0000-000000000403';`).trim(), '{10}');
  } finally {
    if (started) command('pg_ctl', '-D', database, '-m', 'immediate', '-w', 'stop');
    rmSync(directory, { recursive: true, force: true });
  }
});
