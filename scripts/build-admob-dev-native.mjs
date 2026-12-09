/** Builds the bundled web application for a DEV-only native debug build. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildFrontend } from './opencloud/frontend-artifacts.mjs';
import { ROOT } from './opencloud/deployment.mjs';
import { FALLBACK_SUPABASE_ANON_KEY } from './dev-supabase-public.mjs';
import { resolveHostBuildEnv } from './host-build-env.mjs';

const platform = process.env.IGNITE_ADMOB_PLATFORM;
if (process.env.CM_BRANCH !== 'main' || !['android', 'ios'].includes(platform)) {
  throw new Error('DEV native builds require main and an Android or iOS target');
}
if (!['test', 'off'].includes(process.env[`IGNITE_ADMOB_${platform.toUpperCase()}_MODE`])) {
  throw new Error('DEV native builds use demo ads or ads off');
}
const nativeThreadRecovery = process.env.OPENCLOUD_DEV_NATIVE_THREAD_RECOVERY_REHEARSAL || '1';
if (nativeThreadRecovery !== '0' && nativeThreadRecovery !== '1') {
  throw new Error('OPENCLOUD_DEV_NATIVE_THREAD_RECOVERY_REHEARSAL must be 0 or 1');
}

const deploy = path.join(ROOT, 'deploy/opencloud');
const dev = JSON.parse(readFileSync(path.join(deploy, 'dev.json'), 'utf8'));
const prod = JSON.parse(readFileSync(path.join(deploy, 'prod.json'), 'utf8'));
const key = process.env.IGNITE_DEV_SUPABASE_PUBLISHABLE_KEY || dev.supabase.publishableKey || FALLBACK_SUPABASE_ANON_KEY;
dev.supabase.publishableKey = resolveHostBuildEnv({
  BRANCH: 'main',
  IGNITE_LIVE_SUPABASE_URL: dev.supabase.url,
  IGNITE_LIVE_SUPABASE_ANON_KEY: key,
}).IGNITE_LIVE_SUPABASE_ANON_KEY;
const base = path.join(deploy, 'work');
mkdirSync(base, { recursive: true });
const work = mkdtempSync(path.join(base, 'native-dev-'));
try {
  writeFileSync(path.join(work, 'config.json'), JSON.stringify(dev));
  buildFrontend(work, prod, {
    nativeAdMobPlatform: platform,
    nativeThreadRecoveryRehearsal: nativeThreadRecovery === '1',
  });
  const output = path.join(ROOT, 'frontend/dist-live');
  rmSync(output, { recursive: true, force: true });
  cpSync(path.join(work, 'frontend-assets'), output, { recursive: true });
} finally {
  rmSync(work, { recursive: true, force: true });
}
