/** Builds the bundled web application for a DEV-only native debug build. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildFrontend } from './opencloud/frontend-artifacts.mjs';
import { ROOT } from './opencloud/deployment.mjs';

const platform = process.env.IGNITE_ADMOB_PLATFORM;
if (process.env.CM_BRANCH !== 'main' || !['android', 'ios'].includes(platform)) {
  throw new Error('DEV native builds require main and an Android or iOS target');
}
if (!['test', 'off'].includes(process.env[`IGNITE_ADMOB_${platform.toUpperCase()}_MODE`])) {
  throw new Error('DEV native builds use demo ads or ads off');
}

const deploy = path.join(ROOT, 'deploy/opencloud');
const dev = JSON.parse(readFileSync(path.join(deploy, 'dev.json'), 'utf8'));
const prod = JSON.parse(readFileSync(path.join(deploy, 'prod.json'), 'utf8'));
const key = process.env.IGNITE_DEV_SUPABASE_PUBLISHABLE_KEY || dev.supabase.publishableKey;
if (!key || !key.startsWith('sb_publishable_') || key === process.env.IGNITE_LIVE_SUPABASE_ANON_KEY) {
  throw new Error('Set IGNITE_DEV_SUPABASE_PUBLISHABLE_KEY to the OpenCloud DEV public key');
}
dev.supabase.publishableKey = key;
const base = path.join(deploy, 'work');
mkdirSync(base, { recursive: true });
const work = mkdtempSync(path.join(base, 'native-dev-'));
try {
  writeFileSync(path.join(work, 'config.json'), JSON.stringify(dev));
  buildFrontend(work, prod, { nativeAdMobPlatform: platform });
  const output = path.join(ROOT, 'frontend/dist-live');
  rmSync(output, { recursive: true, force: true });
  cpSync(path.join(work, 'frontend-assets'), output, { recursive: true });
} finally {
  rmSync(work, { recursive: true, force: true });
}
