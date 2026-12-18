// Read-only. Use exactly the same parser as Vite and Capacitor. Never print IDs.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import config from '../frontend/native/admob-config.cjs';

const placements = createRequire(import.meta.url)('../frontend/native/admob-placements.json');

export function adMobSettingsSummary(env, platform) {
  if (!['ios', 'android'].includes(platform)) throw new Error('Expected ios or android');
  const build = config.readAdMobBuild(env, platform);
  const prefix = 'IGNITE_ADMOB_' + platform.toUpperCase() + '_';
  const mode = build?.mode ?? 'off';
  const summary = ['AdMob settings for ' + platform + ' (' + mode + '). Configuration only, no delivery check.'];
  if (!build) return [...summary, prefix + 'MODE is off or unset.'];
  for (const [id, name] of Object.entries(placements)) {
    const key = prefix + id.replaceAll('-', '_').toUpperCase() + '_AD_UNIT_ID';
    const status = id === 'chat-thread' && build.chatThreadMode === 'off' ? 'disabled by chat setting'
      : mode === 'test' ? 'Google demo'
      : env[key]?.trim() ? 'dedicated setting'
      : build.adUnits[id] ? 'shared default' : 'missing ' + key;
    summary.push(name + ' — ' + status);
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const line of adMobSettingsSummary(process.env, process.argv[2])) console.log(line);
}
