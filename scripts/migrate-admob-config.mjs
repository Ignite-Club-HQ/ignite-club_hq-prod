/** Convert a legacy admob_config export to the native build's public settings. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function migrateLegacyAdMobConfig(records) {
  if (!Array.isArray(records)) throw new Error('Expected an array of legacy admob_config rows');
  const settings = {};
  const createNativeUnits = [];
  const seen = new Set();
  for (const row of records) {
    const platform = row?.platform?.trim()?.toLowerCase();
    if (!['android', 'ios'].includes(platform) || seen.has(platform)) {
      throw new Error('Expected at most one legacy row for each of Android and iOS');
    }
    seen.add(platform);
    const prefix = `IGNITE_ADMOB_${platform.toUpperCase()}_`;
    const appId = row.app_id?.trim();
    if (appId && !/^ca-app-pub-\d{16}~\d{10}$/.test(appId)) throw new Error(`Invalid legacy ${platform} app ID`);
    if (appId) settings[`${prefix}APP_ID`] = appId;
    settings[`${prefix}MODE`] = 'off';
    createNativeUnits.push(platform);
  }
  return { settings, createNativeUnits };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const path = process.argv[2];
    if (!path) throw new Error('Usage: node scripts/migrate-admob-config.mjs path/to/legacy-admob-config.json');
    const { settings, createNativeUnits } = migrateLegacyAdMobConfig(JSON.parse(readFileSync(path, 'utf8')));
    for (const [name, value] of Object.entries(settings)) console.log(`${name}=${value}`);
    if (createNativeUnits.length) {
      console.error(`Create Native advanced units for ${createNativeUnits.join(' and ')}; legacy Banner and Interstitial IDs are format-specific.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
