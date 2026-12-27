// Every GitHub workflow display name must carry exactly one environment tag, so
// the Actions tab alone tells the operator what a run can touch:
//   [TEST]  the DEV/test canister set (deploy/mainnet, deploy/groups, DEV frontend)
//   [PROD]  the live canister set (deploy/prod, deploy/frontend-prod)
//   [DB]    the club database the repo is wired to; no canisters
//   [REPO]  GitHub repository housekeeping; no canisters and no club data
// Why: the same repository drives both environments, and a misread workflow name
// is the cheapest way to spend money on or mutate the wrong canister set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, '.github/workflows');
const TAGS = ['[TEST]', '[PROD]', '[DB]', '[REPO]'];

const workflows = readdirSync(DIR)
  .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
  .sort()
  .map((file) => {
    const text = readFileSync(path.join(DIR, file), 'utf8');
    const line = text.split('\n').find((l) => /^name:\s/.test(l)) ?? '';
    return { file, line, text, name: line.replace(/^name:\s*/, '').trim().replace(/^"([\s\S]*)"$/, '$1') };
  });

test('every workflow display name carries exactly one environment tag', () => {
  assert.ok(workflows.length > 40, `expected the full workflow set, found ${workflows.length}`);
  for (const { file, name } of workflows) {
    const hits = TAGS.filter((tag) => name.startsWith(tag + ' '));
    assert.equal(hits.length, 1, `${file}: "${name}" must start with exactly one of ${TAGS.join(' ')}`);
    assert.ok(name.length > hits[0].length + 1, `${file}: "${name}" has no description after the tag`);
  }
});

test('a bracketed tag is quoted so the file still parses as YAML', () => {
  // An unquoted value starting with `[` is a YAML flow sequence, which makes the
  // whole workflow unreadable, so a tagged name must always be a quoted string.
  for (const { file, line, name } of workflows) {
    if (!name.startsWith('[')) continue;
    assert.match(line, /^name: "[^"]*"$/, `${file}: "${name}" must be written as name: "..."`);
  }
});

test('only explicitly allowlisted PROD setup, checks, promotion, funding and isolated delivery may claim PROD', () => {
  const prod = workflows.filter(({ name }) => name.startsWith('[PROD] '));
  assert.deepEqual(prod.map(({ file }) => file).sort(),
    ['apply-prod-lifecycle-wiring.yml', 'check-prod-canister-connections.yml', 'check-prod-routing-gates.yml', 'create-prod-second-group.yml', 'execute-prod-cycles-topup.yml', 'fund-prod-canisters-by-card.yml', 'icp-push-deliver-prod.yml',
      'link-prod-account-service.yml', 'marketplace-commission-closed.yml', 'marketplace-maintenance.yml', 'marketplace-packages.yml', 'marketplace-registration.yml', 'marketplace-worker-identity.yml', 'opencloud-prod-auto-deploy.yml', 'opencloud-prod-media-capacity.yml', 'opencloud-prod-stable-media.yml', 'opencloud-prod-first-install.yml', 'opencloud-prod-frontend-first-install.yml', 'opencloud-prod-private-name-preflight.yml', 'opencloud-prod-commission.yml', 'opencloud-prod-register-groups.yml', 'opencloud-prod-source-build.yml', 'opencloud-prod-timer-recovery.yml', 'opencloud-prod-wire-services.yml',
      'prod-app-admin.yml', 'prod-native-push-rollout.yml', 'prod-native-push-sender.yml', 'prod-sign-in-routing.yml',
      'plan-prod-cycles-topup.yml', 'plan-prod-second-group.yml', 'prod-create-governor.yml', 'prod-create-push-key.yml', 'promote-icp-prod.yml',
      'register-prod-second-group.yml', 'reload-prod-member-services.yml', 'report-prod-group-health.yml', 'prod-enable-secure-name-save.yml', 'check-prod-group-opening.yml', 'open-prod-group.yml', 'publish-prod-routing-approval.yml', 'set-prod-group-settings.yml', 'setup-prod-base-group.yml',
      'check-prod-control-record.yml', 'prod-activate-protections.yml', 'prod-create-account-approval-key.yml', 'prod-enable-member-access.yml', 'prod-setup-safeguard.yml', 'prod-verify-account-approval-key.yml'].sort());
  for (const workflow of prod) {
    // Existing explicit operator workflows validate their branch in the runner;
    // the isolated native sender pins PROD IDs and gates deploy/commission here.
    if (workflow.file === 'prod-app-admin.yml') {
      assert.match(workflow.text, /refs\/heads\/main/);
      assert.match(workflow.text, /options: \[dev, prod\]/);
      assert.match(workflow.text, /options: \[paul, website_ads_publisher\]/);
      assert.match(workflow.text, /ADMIN_ENV: \$\{\{ inputs.target \}\}/);
      assert.match(workflow.text, /ADMIN_SUBJECT: \$\{\{ inputs.subject \}\}/);
      assert.match(workflow.text, /ICP_AD_PUBLISHER_SEED: \$\{\{ secrets.ICP_AD_PUBLISHER_SEED \}\}/);
      assert.match(workflow.text, /scripts\/opencloud-app-admin\.mjs/);
      const runner = readFileSync(path.join(ROOT, 'scripts/opencloud-app-admin.mjs'), 'utf8');
      assert.match(runner, /env\.GITHUB_REF !== 'refs\/heads\/main'/);
      assert.match(runner, /!\['dev','prod'\]\.includes\(env\.ADMIN_ENV\)/);
      assert.match(runner, /config\.applicationKey !== 'ignite_'\+env\.ADMIN_ENV\+'_v2'/);
      assert.match(runner, /identity\.getPrincipal\(\)\.toText\(\) !== config\.controllers\.governor/);
      assert.match(runner, /resolveOpenCloudAdminPrincipal\(env\.ADMIN_ENV, subject\)/);
      assert.match(runner, /alignWebsiteAdsPublisher\(\{/);
      assert.match(runner, /registerAccount: registerWebsiteAdsPublisher/);
      assert.match(runner, /publisherIdentity\.getPrincipal\(\)\.toText\(\) !== principal/);
      continue;
    }
    const operatorRunner = { 'prod-sign-in-routing.yml': 'scripts/prod-sign-in-routing.mjs' }[workflow.file];
    if (operatorRunner) {
      assert.match(workflow.text, /IGNITE_ICP_ENV:\s*prod/);
      assert.match(workflow.text, new RegExp(operatorRunner.replaceAll('.', '\\.')));
      const runner = readFileSync(path.join(ROOT, operatorRunner), 'utf8');
      assert.match(runner, /GITHUB_REF/);
      assert.match(runner, /refs\/heads\/(main|prod)/);
      assert.match(runner, /IGNITE_ICP_ENV[^\n]*prod/);
      continue;
    }
    if (workflow.file === 'marketplace-maintenance.yml') {
      const w = workflow.text;
      const read = file => readFileSync(path.join(ROOT,'backend/business_domain/release',file),'utf8');
      const runner = read('governor.mjs');
      assert.match(w,/^on:\n  workflow_dispatch:/m);
      assert.doesNotMatch(w,/^  (push|pull_request|pull_request_target|schedule|workflow_call|workflow_run):/m);
      for (const gate of ["github.event_name == 'workflow_dispatch'", "github.ref == 'refs/heads/prod'",
        "github.run_attempt == '1'", "github.sha == inputs.reviewed_sha", "inputs.app_ready",
        "environment: production", "group: production-marketplace-identity", "cancel-in-progress: false",
        "r.head_sha!==context.sha", "r.run_attempt!==1", "r.conclusion!==\"success\"",
        "age<1800000", "Marketplace CHECK PACKAGE SIGNING at ", "node release/governor.mjs"])
        assert.ok(w.includes(gate),gate);
      assert.doesNotMatch(w+runner,/commission_marketplace|rotate_marketplace_worker|STRIPE_SECRET_KEY|reinstall|contents: write/);
      for (const gate of ['assert.equal(env.REVIEWED_SHA,env.GITHUB_SHA)', 'config.controllers.governor',
        'assert.equal(hash(JSON.stringify(ids)),controllers)', 'assert.equal(release,pins.candidate)',
        'wasm_memory_persistence:[{keep:null}]', 'skip_pre_upgrade:[false]', 'if(!execute) return;',
        'await unchanged()', 'await refresh(Date.now())'])
        assert.ok(runner.includes(gate),gate);
      const rehearsal=workflows.find(x=>x.file==='marketplace-rehearsal.yml').text;
      assert.match(rehearsal,/node --test release\/maintenance.test.mjs release\/governor.test.mjs/);
      assert.doesNotMatch(rehearsal,/secrets\.|environment:|pull_request_target|contents: write/);
      continue;
    }
    if (workflow.file === 'marketplace-packages.yml') {
      const w = workflow.text;
      assert.match(w,/^on:\n  workflow_dispatch:/m);
      assert.doesNotMatch(w,/^  (push|pull_request|schedule|workflow_call|workflow_run):/m);
      assert.match(w,/github\.ref == 'refs\/heads\/prod' && github\.run_attempt == '1' && inputs\.confirm == 'ARM VERIFIED PACKAGES'/);
      assert.match(w,/environment: production/);
      const runner=readFileSync(path.join(ROOT,'backend/business_domain/runtime/package-release.mjs'),'utf8');
      assert.doesNotMatch(w+runner,/commission_marketplace|rotate_marketplace_worker|STRIPE_SECRET_KEY|install_code|reinstall/);
      assert.match(runner,/await verify\(release\)/);
      assert.match(runner,/await actor\.published_packages\(\)/);
      assert.match(runner,/await probe\("connect"\)!==400/);
      assert.equal(runner.match(/actor\.configure\(true,\[\]\)/g)?.length,1);
      continue;
    }
    if (workflow.file === 'marketplace-registration.yml') {
      const w=workflow.text;
      assert.match(w,/^on:\n  workflow_dispatch:/m);
      assert.doesNotMatch(w,/^  (push|pull_request|schedule|workflow_call|workflow_run):/m);
      assert.match(w,/github\.ref == 'refs\/heads\/prod' && github\.run_attempt == '1'/);
      assert.match(w,/environment: production/);
      assert.match(w,/if: inputs\.confirm == 'OPEN REGISTRATION ONLY'/);
      const runner=readFileSync(path.join(ROOT,'backend/business_domain/runtime/registration.mjs'),'utf8');
      assert.doesNotMatch(w+runner,/configure\(true|commission_marketplace|rotate_marketplace_worker|STRIPE_SECRET_KEY|reinstall/);
      assert.match(runner,/actor\.configure\(false,\[\]\)/);
      continue;
    }
    if (workflow.file === 'marketplace-commission-closed.yml') {
      const w = workflow.text;
      assert.match(w, /^on:\n  workflow_dispatch:/m);
      assert.doesNotMatch(w, /^  (push|pull_request|schedule|workflow_call|workflow_run):/m);
      assert.match(w, /github\.ref == 'refs\/heads\/prod' && github\.run_attempt == '1' && inputs\.confirm == 'COMMISSION CLOSED MARKETPLACE'/);
      assert.match(w, /environment: production/);
      assert.match(w, /check-commissioning\.mjs --before-commission[\s\S]*node runtime\/commission-closed\.mjs[\s\S]*check-commissioning\.mjs/);
      const runner = readFileSync(path.join(ROOT,'backend/business_domain/runtime/commission-closed.mjs'),'utf8');
      assert.doesNotMatch(w + runner, /configure\(|rotate_marketplace_worker|IGNITE_MARKETPLACE_RELEASE|STRIPE_SECRET_KEY/);
      assert.equal(runner.match(/await actor\.commission_marketplace\(worker\)/g)?.length,1);
      continue;
    }
    if (workflow.file === 'marketplace-worker-identity.yml') {
      const w = workflow.text;
      assert.match(w, /^on:\n  workflow_dispatch:/m);
      assert.doesNotMatch(w, /^  (push|pull_request|schedule|workflow_call|workflow_run):/m);
      assert.match(w, /github\.ref == 'refs\/heads\/prod' && inputs\.reviewed && github\.run_attempt == '1'/);
      assert.match(w, /environment: production/);
      assert.match(w, /default: false/);
      assert.match(w, /node runtime\/check-commissioning\.mjs --before-commission[\s\S]*node runtime\/provision\.mjs/);
      assert.doesNotMatch(w, /commission_marketplace|configure\(|IGNITE_MARKETPLACE_RELEASE/);
      continue;
    }
    if (workflow.file === 'prod-native-push-sender.yml') {
      assert.match(workflow.text, /PROD_REF:\s*yabcfiuntwqjwvschnji/);
      assert.match(workflow.text, /inputs\.action == 'deploy' && github\.ref == 'refs\/heads\/prod'/);
      const rollout = readFileSync(path.join(ROOT, '.github/workflows/prod-native-push-rollout.yml'), 'utf8');
      assert.match(rollout, /github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/prod'/);
      assert.match(rollout, /options: \[inspect, commission, enable, disable\]/);
      assert.match(rollout, /COMMISSION PROD OPENCLOUD PUSH/);
      assert.match(rollout, /environment:\s*production/);
      assert.match(rollout, /ENABLE PUSH FOR ALL MEMBERS/);
      assert.doesNotMatch(rollout, /PROD_NATIVE_PUSH_PILOT_JSON/);
      continue;
    }
    if (workflow.file === 'opencloud-prod-auto-deploy.yml') {
      assert.match(workflow.text, /refs\/heads\/prod/);
      assert.match(workflow.text, /OPENCLOUD_PROD_AUTO_DEPLOY == 'true'/);
      assert.doesNotMatch(workflow.text, /secrets\.GOVERNOR_PEM\b/);
      const runner=readFileSync(path.join(ROOT,'scripts/opencloud/prod-auto-upgrade.mjs'),'utf8');
      assert.match(runner,/GITHUB_REF_NAME!=='prod'/);
      assert.match(runner,/applicationKey!=='ignite_prod_v2'/);
      assert.match(runner,/deploy\/opencloud\/prod\.json/);
      continue;
    }
    if (['opencloud-prod-media-capacity.yml', 'opencloud-prod-stable-media.yml'].includes(workflow.file)) {
      assert.match(workflow.text, /^on:\n  workflow_dispatch:/m);
      assert.doesNotMatch(workflow.text, /^  (push|pull_request|schedule|workflow_call):/m);
      assert.match(workflow.text, /if: github\.ref == 'refs\/heads\/prod'/);
      assert.match(workflow.text, /default: check/);
      assert.match(workflow.text, /group: opencloud-prod-deployment/);
      assert.match(workflow.text, /secrets\.PROD_GOVERNOR_PEM_ENC/);
      assert.doesNotMatch(workflow.text, /secrets\.GOVERNOR_PEM\b/);
      continue;
    }
    if (workflow.file.startsWith('opencloud-prod-')) {
      assert.match(workflow.text, ['opencloud-prod-commission.yml', 'opencloud-prod-timer-recovery.yml', 'opencloud-prod-wire-services.yml', 'opencloud-prod-private-name-preflight.yml'].includes(workflow.file) ? /refs\/heads\/prod/ : /refs\/heads\/main/);
      assert.doesNotMatch(workflow.text, /secrets\.GOVERNOR_PEM\b/);
      const runner = {
        'opencloud-prod-first-install.yml': 'scripts/opencloud/prod-first-install.mjs',
        'opencloud-prod-frontend-first-install.yml': 'scripts/opencloud/prod-frontend-first-install.mjs',
        'opencloud-prod-commission.yml': 'scripts/opencloud/prod-commission.mjs',
        'opencloud-prod-register-groups.yml': 'scripts/opencloud/prod-register-groups.mjs',
        'opencloud-prod-wire-services.yml': 'scripts/opencloud/prod-wire-services.mjs',
        'opencloud-prod-timer-recovery.yml': 'scripts/opencloud/prod-timer-recovery.mjs',
        'opencloud-prod-private-name-preflight.yml': 'scripts/opencloud/prod-private-name-preflight.mjs',
      }[workflow.file];
      const targetText = runner ? readFileSync(path.join(ROOT, runner), 'utf8') : workflow.text;
      assert.match(targetText, /deploy\/opencloud\/prod\.json/);
      if (runner) {
        assert.match(targetText, ['opencloud-prod-commission.yml', 'opencloud-prod-timer-recovery.yml', 'opencloud-prod-wire-services.yml', 'opencloud-prod-private-name-preflight.yml'].includes(workflow.file) ? /GITHUB_REF_NAME!=='prod'/ : /GITHUB_REF_NAME!=='main'/);
        assert.match(targetText, /applicationKey!=='ignite_prod_v2'/);
      }
      continue;
    }
    assert.match(workflow.text, /IGNITE_ICP_ENV:\s*prod/);
    assert.match(workflow.text, /refs\/heads\/prod/);
  }
});


test('a [TEST] workflow can never reach the live canister set', () => {
  for (const { file, name, text } of workflows) {
    if (!name.startsWith('[TEST] ')) continue;
    assert.doesNotMatch(text, /deploy\/prod\/|deploy\/frontend-prod/, `${file}: [TEST] must not touch PROD paths`);
    assert.doesNotMatch(text, /IGNITE_ICP_ENV:\s*prod|resolveEnv\(\)\s*===?\s*['"]prod/, `${file}: [TEST] must not resolve the PROD environment`);
  }
});

test('[DB] and [REPO] workflows cannot reach a canister at all', () => {
  for (const { file, name, text } of workflows) {
    if (!name.startsWith('[DB] ') && !name.startsWith('[REPO] ')) continue;
    assert.doesNotMatch(text, /ic\.ids\.json|deploy\/mainnet|deploy\/groups|deploy\/prod|deploy\/frontend/,
      `${file}: ${name.split(' ')[0]} must not reference a canister table`);
    // The governor key may only be *transported* between repos (migrate-repo-setup);
    // these workflows must never install it as a signing identity or call the ICP CLI.
    assert.doesNotMatch(text, /icp identity|identity import|--pem-file/,
      `${file}: ${name.split(' ')[0]} must not sign with the ICP governor key`);
  }
});

test('tags match what the workflow actually deploys', () => {
  const byFile = Object.fromEntries(workflows.map((w) => [w.file, w]));
  assert.ok(byFile['deploy-frontend-canister.yml'].name.startsWith('[TEST] '));
  assert.match(byFile['deploy-frontend-canister.yml'].text, /IGNITE_ICP_ENV=dev/);
  for (const file of ['upgrade-all-groups.yml', 'topup-canister-cycles.yml', 'canister-health.yml']) {
    assert.ok(byFile[file].name.startsWith('[TEST] '), `${file} targets the test canister set`);
    assert.match(byFile[file].text, /deploy\/mainnet|deploy\/groups/);
  }
});

test('global ICP club-name rollout is explicit, DEV-only and off without the readiness approval', () => {
  const deploy = workflows.find(w => w.file === 'deploy-frontend-canister.yml')?.text ?? '';
  assert.match(deploy, /IGNITE_LIVE_SHARED_CLUB_NAMES:/);
  assert.match(deploy, /github\.ref == 'refs\/heads\/main'/);
  assert.match(deploy, /vars\.IGNITE_DEV_SHARED_CLUB_NAMES_RELEASE_READY == 'true'/);
  assert.match(deploy, /&& '1' \|\| '0'/);
  assert.match(deploy, /Invalid DEV shared-club-name activation state/);
  assert.match(deploy, /Shared-club-name release attempted outside main/);
  assert.match(deploy, /export IGNITE_ICP_ENV=dev/);
  assert.doesNotMatch(deploy, /IGNITE_ICP_ENV=prod|deploy\/frontend-prod/);
  // The PR can be merged without enabling client-side decryption for clubs
  // whose encrypted club copies have not yet been established.
  assert.doesNotMatch(deploy, /^\s*IGNITE_LIVE_SHARED_CLUB_NAMES:\s*["']?1["']?\s*$/m);
});

test('reviewed global shared-club-name backend release is DEV-only and never implicit',()=>{
  const w=workflows.find(x=>x.file==='upgrade-all-groups.yml')?.text??'';
  assert.match(w,/shared_club_name_enforcement/);
  assert.match(w,/UPGRADE DEV SHARED CLUB NAMES ONLY/);
  assert.match(w,/group-2-admin-controls/);
  assert.match(w,/inputs\.scope == 'shared_club_name_enforcement'/);
  assert.match(w,/inputs\.action == 'upgrade'/);
  assert.match(w,/require release from main|Require release from main/i);
  assert.doesNotMatch(w,/deploy\/prod|deploy\/frontend-prod|IGNITE_ICP_ENV=prod/);
});
test('approved DEV Group 2 PII discovery does not depend on an unset repo variable', () => {
  const text = workflows.find(w => w.file === 'deploy-frontend-canister.yml')?.text ?? '';
  assert.match(text, /enable_dev_g2_child_pii:/);
  assert.match(text, /type: boolean/);
  assert.match(text, /default: true/);
  assert.match(text, /IGNITE_MCP_DEV_GROUP2_CHILD_PII_DISCOVERY:/);
  assert.match(text, /github\.ref == 'refs\/heads\/main'/);
  assert.match(text, /github\.event_name == 'push'/);
  assert.match(text, /github\.event_name == 'workflow_dispatch' && inputs\.enable_dev_g2_child_pii/);
  assert.doesNotMatch(text, /vars\.IGNITE_MCP_DEV_GROUP2_CHILD_PII_DISCOVERY/);
  // Reject an accidental green deployment with Group 2 PII omitted, as seen
  // on the previously successful but opt-out DEV push.
  assert.match(text, /GITHUB_EVENT_NAME:-/);
  assert.match(text, /IGNITE_MCP_DEV_GROUP2_CHILD_PII_DISCOVERY:-/);
  assert.match(text, /Approved DEV Group 2 PII discovery unexpectedly disabled on main push/);
  assert.match(text, /'zt5a6-yiaaa-aaaal-qxp5q-cai'/);
  assert.match(text, /ids\.filter\(id => id === g2Pii\)\.length !== \(enabled \? 1 : 0\)/);
  assert.match(text, /'zu4gk-vqaaa-aaaal-qxp5a-cai'/);
  assert.match(text, /'zg2rt-zaaaa-aaaal-qxp6a-cai'/);
  assert.match(text, /node scripts\/prepare-canister-dist\.mjs/);
  assert.doesNotMatch(text, /deploy\/prod|IGNITE_ICP_ENV=prod|deploy\/frontend-prod/);
});
