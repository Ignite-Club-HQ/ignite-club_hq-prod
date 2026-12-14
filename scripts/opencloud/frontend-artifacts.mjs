/** Explicit offline artifact command. It never invokes deploy, sync, CI or a signing tool. */
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ensureFrontendDeps } from '../ensure-frontend-deps.mjs';
import { ROOT, frontendEnv, validateMappings, mainnetIds } from './deployment.mjs';
import adMobConfig from '../../frontend/native/admob-config.cjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export function inventoryFrontend(directory, forbidden = mainnetIds()) {
  const entries = [];
  const visit = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error('Artifact symlinks forbidden');
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(file);
      else {
        const bytes = readFileSync(file);
        if (/\.(html|js|json|txt)$/.test(entry.name)) {
          const text = bytes.toString('utf8');
          const leaked = [...forbidden].filter(id => text.includes(id));
          if (leaked.length) throw Error(`Artifact contains existing deployment IDs: ${path.relative(directory, file)}; engine-specific compatibility work required`);
        }
        entries.push({ path: path.relative(directory, file), bytes: statSync(file).size, sha256: hash(bytes) });
      }
    }
  };
  visit(directory); return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export function openCloudAdMobBuildEnv(env, nativePlatform) {
  if (!nativePlatform) {
    const publisher = env.IGNITE_ADMOB_APP_ADS_PUBLISHER_ID;
    return publisher ? { IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: publisher } : {};
  }
  if (nativePlatform !== 'android' && nativePlatform !== 'ios') throw Error('Invalid AdMob build platform');
  const result = { IGNITE_ADMOB_PLATFORM: nativePlatform };
  for (const name of adMobConfig.nativeAdMobSettings(nativePlatform)) {
    if (env[name]) result[name] = env[name];
  }
  return result;
}

export function buildFrontend(workDirectory, peerConfig, { nativeAdMobPlatform, nativeThreadRecoveryRehearsal } = {}) {
  const work = path.resolve(workDirectory);
  if (!work.startsWith(path.join(ROOT, 'deploy/opencloud/work') + path.sep)) throw Error('Isolated work directory required');
  const config = JSON.parse(readFileSync(path.join(work, 'config.json'), 'utf8'));
  if (!['opencloud-dev', 'opencloud-prod'].includes(config.environment)) throw Error('Unknown OpenCloud environment');
  if (config.environment === 'opencloud-prod' && (peerConfig.environment !== 'opencloud-dev' || process.env.OPENCLOUD_PROD_OFFLINE_BUILD !== 'true')) throw Error('Explicit offline PROD build required');
  if (nativeThreadRecoveryRehearsal && (config.environment !== 'opencloud-dev' ||
    !['android', 'ios'].includes(nativeAdMobPlatform) || !config.activation?.threadVetKeys || !config.activation?.chatKeyReuse)) {
    throw Error('Native thread recovery rehearsal requires a DEV native build with chat key reuse');
  }
  // Accept only the isolated inventory, engine host, publishable key and
  // explicit advertisement configuration. Signer/controller fields stay out.
  validateMappings(config, peerConfig);
  const host = new URL(config.apiHost || 'invalid:');
  if (host.protocol !== 'https:' || ['icp-api.io', 'ic0.app', 'icp0.io'].includes(host.hostname)) throw Error('Explicit engine HTTPS API host required');
  if (!config.supabase.publishableKey && process.env.SUPABASE_URL === config.supabase.url) config.supabase.publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!config.supabase.publishableKey || config.supabase.publishableKey.startsWith('sb_secret_')) throw Error('Matching environment publishable key required');
  ensureFrontendDeps();
  const frontend = path.join(ROOT, 'frontend');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(IGNITE_|VITE_|PUBLIC_CANISTER_ID)/.test(key)));
  Object.assign(env, frontendEnv(config), openCloudAdMobBuildEnv(process.env, nativeAdMobPlatform), {
    OPENCLOUD_BUILD_RETIRED_IDS_JSON: JSON.stringify([...mainnetIds()]),
    IGNITE_CANISTER_SOURCE_DIR: path.join(work, 'frontend-dist'),
    IGNITE_CANISTER_OUTPUT_DIR: path.join(work, 'frontend-assets'),
  });
  if (config.environment === 'opencloud-prod' && nativeAdMobPlatform) {
    console.log(JSON.stringify({
      nativeBuild: nativeAdMobPlatform,
      branch: config.branch,
      commit: process.env.CM_COMMIT,
      target: config.environment,
      chatKeyReuse: env.IGNITE_LIVE_PROD_CHAT_KEY_REUSE === '1',
      vetKeyRecovery: env.IGNITE_LIVE_PROD_VETKEY_RECOVERY === '1',
    }));
  }
  if (nativeThreadRecoveryRehearsal) env.IGNITE_LIVE_DEV_NATIVE_THREAD_RECOVERY = '1';
  if (process.env.OPENCLOUD_DEV_VERSIONED_PII_REHEARSAL === '1') {
    if (config.environment !== 'opencloud-dev') throw Error('Versioned PII rehearsal requires the pinned DEV artifact');
    env.IGNITE_LIVE_DEV_VERSIONED_NAMES = '1';
    env.IGNITE_LIVE_DEV_VERSIONED_GALLERY = '1';
  }
  const run = (cmd, args) => {
    const result = spawnSync(cmd, args, { cwd: frontend, env, stdio: 'inherit' });
    if (result.status !== 0) throw Error('Isolated frontend artifact build failed');
  };
  run(path.join(frontend, 'node_modules/.bin/vite'), ['build', '--config', 'vite.live.config.ts', '--outDir', env.IGNITE_CANISTER_SOURCE_DIR]);
  const html = path.join(env.IGNITE_CANISTER_SOURCE_DIR, 'live-index.html');
  if (!existsSync(html)) throw Error('Built application entry missing');
  cpSync(html, path.join(env.IGNITE_CANISTER_SOURCE_DIR, 'index.html'));
  run(process.execPath, ['scripts/prepare-canister-dist.mjs']);
  const files = inventoryFrontend(env.IGNITE_CANISTER_OUTPUT_DIR);
  writeFileSync(path.join(work, 'frontend-artifacts.json'), JSON.stringify({ environment: config.environment, files,
    installed: false, assetUploadRequired: true, routingApproved: false }, null, 2) + '\n');
  return files;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [, , directory, peerFile] = process.argv;
  if (!directory || !peerFile) throw Error('Usage: frontend-artifacts.mjs <work-dir> <prod-config.json>');
  buildFrontend(directory, JSON.parse(readFileSync(peerFile, 'utf8')));
  console.log('OpenCloud frontend files inventoried; no install/upload/admission performed');
}
