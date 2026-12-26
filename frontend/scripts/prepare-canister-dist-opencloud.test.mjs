import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { frontendEnv, inventory } from '../../scripts/opencloud/deployment.mjs';
const config = JSON.parse(readFileSync(new URL('../../deploy/opencloud/dev.json', import.meta.url), 'utf8'));
test('Netlify allows encrypted photo downloads from the pinned OpenCloud PROD stores', () => {
  const prod = JSON.parse(readFileSync(new URL('../../deploy/opencloud/prod.json', import.meta.url), 'utf8'));
  const netlify = readFileSync(new URL('../../netlify.toml', import.meta.url), 'utf8');
  const policy = netlify.match(/^\s*Content-Security-Policy\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(policy);
  const connect = policy.split(';').map(directive => directive.trim())
    .find(directive => directive.startsWith('connect-src '));
  assert.ok(connect);
  const actual = connect.split(/\s+/).filter(origin => origin.endsWith('.raw.icp.net'));
  const expected = prod.groups.map(group => `https://${group.canisterIds.media_blob_store}.raw.icp.net`);
  assert.deepEqual(actual.sort(), expected.sort());
});
test('Dev assistant includes the isolated marketplace alongside reviewed app services', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opencloud-web-files-'));
  const src = join(dir, 'src'), out = join(dir, 'out'); mkdirSync(src); writeFileSync(join(src, 'index.html'), '<html></html>');
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('./prepare-canister-dist.mjs', import.meta.url))], {
      env: { PATH: process.env.PATH, ...frontendEnv(config), IGNITE_CANISTER_SOURCE_DIR: src, IGNITE_CANISTER_OUTPUT_DIR: out }, stdio: 'pipe',
    });
    const wk = join(out, '.well-known');
    assert.equal(readFileSync(join(wk, 'ii-derivation-origin'), 'utf8').trim(), `https://${config.shared.frontend}.icp.net`);
    assert.deepEqual(JSON.parse(readFileSync(join(wk, 'ii-alternative-origins'), 'utf8')).alternativeOrigins.slice(0, 1), [`https://${config.shared.frontend}.icp.net`]);
    const origins = JSON.parse(readFileSync(join(wk, "ii-alternative-origins"), "utf8")).alternativeOrigins;
    assert.ok(origins.includes("https://cchi7-liaaa-aaac5-aaesa-cai.icp.net"));
    assert.ok(!origins.includes("https://igniteclubhq.com"));
    const manifest = JSON.parse(readFileSync(join(wk, 'ic-architecture'), 'utf8'));
    const ids = new Set(inventory(config).map(r => r.id));
    const preview = "cxazs-kaaaa-aaac5-aaerq-cai";
    assert.equal(manifest.canisters.filter(r => r.id === preview && r.name === "business_domain").length, 1);
    ids.add(preview);
    for (const row of manifest.canisters) assert.ok(ids.has(row.id), row.id);
    assert.ok(manifest.canisters.some(r => r.id === config.groups[1].canisterIds.pii_access_control));
    assert.ok(!readFileSync(join(wk, 'ii-auth-callbacks'), 'utf8').includes('igniteclubhq.app'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('only OpenCloud DEV permits WASM compilation, without JavaScript eval or foreign workers', () => {
  const prod = JSON.parse(readFileSync(new URL('../../deploy/opencloud/prod.json', import.meta.url), 'utf8'));
  for (const target of [config, prod]) {
    const dir = mkdtempSync(join(tmpdir(), 'opencloud-wasm-policy-'));
    const src = join(dir, 'src'), out = join(dir, 'out');
    mkdirSync(src); writeFileSync(join(src, 'index.html'), '<html></html>');
    try {
      execFileSync(process.execPath, [fileURLToPath(new URL('./prepare-canister-dist.mjs', import.meta.url))], {
        env: { PATH: process.env.PATH, ...frontendEnv(target), IGNITE_CANISTER_SOURCE_DIR: src, IGNITE_CANISTER_OUTPUT_DIR: out }, stdio: 'pipe',
      });
      const services = JSON.parse(readFileSync(join(out, '.well-known', 'ic-architecture'), 'utf8')).canisters;
      assert.equal(services.some(r => r.id === 'cxazs-kaaaa-aaac5-aaerq-cai'), target.environment === 'opencloud-dev');
      assert.equal(services.some(r => r.id === 'cqb7g-hyaaa-aaac5-aaera-cai'), target.environment === 'opencloud-prod');
      const headers = readFileSync(join(out, '_headers'), 'utf8');
      const policy = headers.split('\n').find(line => line.includes('Content-Security-Policy:'));
      assert.ok(policy);
      const script = policy.split(';').find(directive => directive.includes('script-src'));
      assert.equal(script?.trim(), ['opencloud-dev', 'opencloud-prod'].includes(target.environment) ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self'");
      assert.ok(!policy.includes("'unsafe-eval'"));
      assert.ok(policy.includes("worker-src 'self'"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
