import path from 'node:path';
import os from 'node:os';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const RELEASE_REPOSITORY = 'Ignite-Club-HQ/ignite-club_hq-prod';
// Bookkeeping commits written by promote-icp-prod.yml after a successful upgrade.
// They carry [skip ci], so no promotion runs for them; evidence is read from their parent.
export const RELEASE_RECORD_MESSAGE = 'Record PROD canister release [skip ci]';
export const RELEASE_RECORD_FILES = new Set(['deploy/prod/release.json', 'deploy/prod/.icp/data/mappings/ic.ids.json', 'deploy/frontend-prod/.icp/data/mappings/ic.ids.json']);
// A failed/retried release can write one authenticated receipt per attempt.
// Keep the walk bounded, but allow more than three verified bookkeeping commits.
const MAX_RECORD_HOPS = 24;

/** Returns the parent when `commit`/`comparison` prove a pure release-record commit, else null. */
export function releaseRecordParent(commit, comparison) {
  const message = commit?.commit?.message ?? '';
  const author = commit?.commit?.author?.name;
  const parents = commit?.parents ?? [];
  if (message.trim() !== RELEASE_RECORD_MESSAGE || author !== 'github-actions[bot]' || parents.length !== 1) return null;
  const files = comparison?.files;
  if (!Array.isArray(files) || !files.length || comparison.ahead_by !== 1 || comparison.behind_by !== 0) return null;
  if (!files.every(file => RELEASE_RECORD_FILES.has(file.filename) && file.status === 'modified')) return null;
  const parent = parents[0]?.sha;
  return /^[a-f0-9]{40}$/.test(parent ?? '') ? parent : null;
}

const requirements = [
  ['promote-to-prod.yml', 'Production database deployment'],
  ['promote-icp-prod.yml', 'backend'],
];

export function assertPromotionEvidence(sha, workflow, job, runs, jobsByRun) {
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Exact production commit required');
  const candidates = runs.filter(run => run.head_sha === sha && run.head_branch === 'prod'
    && run.path === `.github/workflows/${workflow}` && ['push', 'workflow_dispatch'].includes(run.event));
  const ok = candidates.some(run => {
    const matches = (jobsByRun[run.id] ?? []).filter(entry => entry.name === job);
    return matches.length === 1 && matches[0].status === 'completed' && matches[0].conclusion === 'success';
  });
  if (!ok) {
    const seen = candidates.map(run => `${run.id}:${run.event}:${run.status}/${run.conclusion}:[${(jobsByRun[run.id] ?? []).map(j => `${j.name}=${j.conclusion}`).join(',')}]`).join(' ');
    throw new Error(`Production publication blocked: ${job} has not succeeded for this commit (runs seen: ${seen || 'none'})`);
  }
}

/** Reset time (ms) of a GitHub rate-limit reply, or null for any other refusal. */
export function rateLimitResetMs(response) {
  if (![403, 429].includes(response?.status)) return null;
  const header = name => response.headers?.get?.(name);
  const retryAfter = Number(header('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Date.now() + retryAfter * 1000;
  if (header('x-ratelimit-remaining') !== '0') return null;
  const reset = Number(header('x-ratelimit-reset'));
  return Number.isFinite(reset) && reset > 0 ? reset * 1000 : null;
}

/** Read-only GitHub evidence; neither a preflight nor a skipped job authorizes publication. */
export async function verifyProdPublication(env, { databaseOnly = false, fetcher = fetch, waitMs = 0, pollMs = 60000, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const sha = env.COMMIT_REF || env.CM_COMMIT || env.GITHUB_SHA;
  const branch = env.BRANCH || env.CM_BRANCH || env.GITHUB_REF_NAME;
  if (branch !== 'prod' || !/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Publication requires the exact prod source commit');
  const headers = { Accept: 'application/vnd.github+json' };
  if (env.PROD_RELEASE_READ_TOKEN) headers.Authorization = `Bearer ${env.PROD_RELEASE_READ_TOKEN}`;
  const deadline = Date.now() + waitMs;
  // Unauthenticated GitHub reads share a 60-per-hour limit per build machine; a
  // limit reply waits for its reset (inside the wait budget) instead of blocking.
  const read = async endpoint => {
    for (;;) {
      const response = await fetcher(`https://api.github.com/repos/${RELEASE_REPOSITORY}/${endpoint}`, {
        headers, signal: AbortSignal.timeout(15000), redirect: 'error',
      });
      if (response.ok) return response.json();
      const resetAt = rateLimitResetMs(response);
      if (resetAt === null) throw new Error(`Production promotion evidence unavailable (GitHub replied ${response.status} for ${endpoint.split('?')[0]}); publication blocked`);
      const waitFor = Math.max(resetAt - Date.now(), 1000) + 2000;
      if (Date.now() + waitFor > deadline) throw new Error('Production promotion evidence unavailable: GitHub read limit reached; retry the deploy after it resets or set PROD_RELEASE_READ_TOKEN');
      console.log(`GitHub read limit reached; waiting ${Math.ceil(waitFor / 1000)}s for it to reset...`);
      await sleep(waitFor);
    }
  };
  let evidenceSha = sha;
  for (let hop = 0; hop < MAX_RECORD_HOPS; hop++) {
    const commit = await read(`commits/${evidenceSha}`);
    const parent = commit?.parents?.length === 1 ? commit.parents[0].sha : null;
    if (!parent || (commit?.commit?.message ?? '').trim() !== RELEASE_RECORD_MESSAGE) break;
    // GitHub's commit API includes the changed-file inventory for small commits.
    // Prefer that direct proof rather than depending on a second compare API call,
    // which can return incomplete results under GitHub indexing delays.
    const comparison = Array.isArray(commit.files) && commit.files.length > 0 && commit.files.length < 300
      ? { files: commit.files, ahead_by: 1, behind_by: 0 }
      : await read(`compare/${parent}...${evidenceSha}`);
    const next = releaseRecordParent(commit, comparison);
    if (!next) break;
    console.log(`Verified production release receipt ${evidenceSha.slice(0, 7)} -> ${next.slice(0, 7)}`);
    evidenceSha = next;
  }
  const target = env.IGNITE_PROD_PUBLICATION_TARGET || 'mainnet';
  if (!['mainnet', 'opencloud'].includes(target)) throw new Error('Unknown production publication target');
  const selected = databaseOnly ? requirements.slice(0, 1) : target === 'opencloud'
    ? [requirements[0], ['opencloud-prod-auto-deploy.yml', 'upgrade'], ['opencloud-prod-auto-deploy.yml', 'frontend']]
    : requirements;
  for (const [workflow, job] of selected) {
   for (;;) {
    // GitHub workflow-list branch/head_sha filters occasionally return empty lists
    // despite an existing successful run. Read bounded unfiltered history and
    // enforce the exact source SHA, branch, workflow, event and job below.
    const runs = [];
    for (let page = 1; page <= 5; page++) {
      const result = await read(`actions/workflows/${workflow}/runs?per_page=100&page=${page}`);
      if (!Array.isArray(result.workflow_runs) || result.workflow_runs.length > 100)
        throw new Error('Incomplete promotion evidence');
      runs.push(...result.workflow_runs);
      const found = runs.some(run => run.head_sha === evidenceSha && run.head_branch === 'prod'
        && run.path === `.github/workflows/${workflow}`
        && ['push', 'workflow_dispatch'].includes(run.event));
      if (found || result.workflow_runs.length < 100
        || (Number.isFinite(result.total_count) && page * 100 >= result.total_count)) break;
      if (page === 5) throw new Error('Production promotion history exceeded bounded 500-run lookup; publication blocked');
    }
    const candidates = runs.filter(run => run.head_sha === evidenceSha && run.head_branch === 'prod'
      && run.path === `.github/workflows/${workflow}` && ['push', 'workflow_dispatch'].includes(run.event))
      .sort((a, b) => b.id - a.id).slice(0, 5);
    const candidate = candidates[0];
    // Wait only while the promotion is still missing or running; a finished failure blocks at once.
    // Job details are read only once the newest run has finished, keeping polls to one request.
    const pending = !candidate || candidate.status !== 'completed';
    const remainingMs = deadline - Date.now();
    if (pending && remainingMs > 0) {
      console.log(`Waiting for ${job} to finish for ${evidenceSha.slice(0, 7)}...`);
      await sleep(Math.min(pollMs, remainingMs));
      continue;
    }
    const jobsByRun = {};
    for (const run of candidates) {
      const result = await read(`actions/runs/${run.id}/jobs?per_page=100`);
      if (!Array.isArray(result.jobs) || result.total_count > 100) throw new Error('Incomplete promotion job evidence');
      jobsByRun[run.id] = result.jobs;
    }
    assertPromotionEvidence(evidenceSha, workflow, job, runs, jobsByRun);
    break;
   }
  }
}

/** CLI wait for in-flight promotion runs, in ms; invalid values mean no wait. */
export function cliWaitMs(env) {
  const value = Number(env.PROD_PUBLICATION_GATE_WAIT_MS ?? 1800000);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

// One store build verifies the promotions once. The first step leaves a receipt
// on the build machine, bound to the exact build, commit, branch and target, and
// the web-app step reuses it instead of spending the shared GitHub read limit twice.
const receiptFacts = env => ({
  build: env.CM_BUILD_ID, sha: env.COMMIT_REF || env.CM_COMMIT || env.GITHUB_SHA,
  branch: env.BRANCH || env.CM_BRANCH || env.GITHUB_REF_NAME, target: env.IGNITE_PROD_PUBLICATION_TARGET || 'mainnet',
});
const receiptFile = (env, dir) => /^[A-Za-z0-9_-]{1,80}$/.test(env.CM_BUILD_ID ?? '')
  ? path.join(dir, `ignite-prod-publication-${env.CM_BUILD_ID}.json`) : null;
export function writePublicationReceipt(env, dir = os.tmpdir()) {
  const file = receiptFile(env, dir);
  if (file) writeFileSync(file, JSON.stringify(receiptFacts(env)), { mode: 0o600 });
}
/** True only for a full (not database-only) check that passed earlier in this same build. */
export function hasPublicationReceipt(env, dir = os.tmpdir()) {
  const file = receiptFile(env, dir);
  if (!file) return false;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')), now = receiptFacts(env);
    return now.branch === 'prod' && /^[a-f0-9]{40}$/.test(now.sha ?? '')
      && Object.keys(now).every(key => saved[key] === now[key]);
  } catch { return false; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const databaseOnly = process.argv.includes('--database-only');
    await verifyProdPublication(process.env, { databaseOnly, waitMs: cliWaitMs(process.env) });
    if (!databaseOnly) writePublicationReceipt(process.env);
  }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
