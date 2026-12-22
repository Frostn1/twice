// The GitHub Action. One job runs it first; it answers "run" or "skip" for each job it was given.
// It never fails and never throws a job away on a guess: every problem ends in "run".
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DefaultArtifactClient } from '@actions/artifact';
import { decide, fileFilter, keyFor, readConfig, readWorkflow, VERSION } from './core.mjs';

const env = process.env;
const input = (n, d = '') => (env[`INPUT_${n.toUpperCase()}`] ?? '').trim() || d;
const say = (s) => console.log(s);
const NAME = (key) => `twice-${VERSION}-${key}`;

function api(token) {
  const base = env.GITHUB_API_URL ?? 'https://api.github.com';
  return async (path) => {
    const res = await fetch(`${base}/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path.split('?')[0]}`);
    return res.json();
  };
}

/** Earlier runs that recorded the same key, read back from GitHub itself. The record only says where to look; GitHub's job result is the proof. */
async function recordsFor(get, key, wfPath, wfSha) {
  const { artifacts = [] } = await get(`actions/artifacts?name=${NAME(key)}&per_page=30`);
  const out = [];
  const runs = [...new Map(artifacts.filter((a) => a.workflow_run && !a.expired).map((a) => [a.workflow_run.id, a.workflow_run])).values()]
    .filter((r) => String(r.id) !== env.GITHUB_RUN_ID).slice(0, 10);
  for (const w of runs) {
    // a fork can upload a record too, so only runs of this repository's own branches count
    if (w.head_repository_id !== w.repository_id) continue;
    const run = await get(`actions/runs/${w.id}`);
    if (run.path?.split('@')[0] !== wfPath) continue;
    // the workflow that made the record has to be the one in use now, or a branch could edit the check and vouch for itself
    const file = await get(`contents/${wfPath}?ref=${run.head_sha}`);
    const jobs = [];
    for (let p = 1; ; p++) {
      const j = await get(`actions/runs/${w.id}/jobs?filter=latest&per_page=100&page=${p}`);
      jobs.push(...j.jobs); if (j.jobs.length < 100) break;
    }
    const ends = jobs.map((j) => Date.parse(j.completed_at)).filter(Boolean);
    out.push({ runId: w.id, event: run.event, sameRepo: true, sameWorkflow: file.sha === wfSha, finishedAt: Math.max(0, ...ends), jobs: jobs.map((j) => ({ name: j.name, conclusion: j.conclusion })) });
  }
  return out;
}

async function answer() {
  const config = readConfig(input('jobs'));
  const ids = Object.keys(config);
  const all = (why) => ids.map((job) => ({ job, skip: false, why }));
  if (!ids.length) return { list: [], keys: {} };
  const get = api(input('token'));
  const event = env.GITHUB_EVENT_NAME;
  const wfPath = env.GITHUB_WORKFLOW_REF?.split('@')[0].split('/').slice(2).join('/');
  const commit = await get(`git/commits/${env.GITHUB_SHA}`);
  const tree = await get(`git/trees/${commit.tree.sha}?recursive=1`);
  if (tree.truncated) return { list: all('the repository is too big to list its files'), keys: {} };
  const entries = tree.tree.filter((e) => e.type !== 'tree').map((e) => ({ path: e.path, mode: e.mode, sha: e.sha })).sort((a, b) => (a.path < b.path ? -1 : 1));
  const wfSha = entries.find((e) => e.path === wfPath)?.sha;
  if (!wfSha) return { list: all('could not find this workflow file'), keys: {} };
  const wf = readWorkflow(Buffer.from((await get(`git/blobs/${wfSha}`)).content, 'base64').toString());
  const keys = Object.fromEntries(ids.map((job) => [job, keyFor({ entries, filter: fileFilter(config[job]), workflow: wfPath, job, extra: input('extra') }).key]));

  // someone pressed "Re-run", started it by hand, or it's the nightly full run: do all of it
  if (!['pull_request', 'push'].includes(event)) return { list: all(`a ${event} run always runs everything`), keys };
  if (Number(env.GITHUB_RUN_ATTEMPT ?? 1) > 1) return { list: all('this is a re-run, so everything runs'), keys };
  const maxAgeMs = Number(input('max-age-days', '7')) * 864e5;
  if (!(maxAgeMs >= 0)) return { list: all('`max-age-days` is not a number'), keys };

  const list = await Promise.all(ids.map(async (job) => {
    try {
      const args = { job, info: wf[job], key: keys[job], event, now: Date.now(), maxAgeMs };
      const early = decide({ ...args, records: [] });
      if (early.why !== 'no earlier pass on these files') return early; // ruled out before asking GitHub anything
      return decide({ ...args, records: await recordsFor(get, keys[job], wfPath, wfSha) });
    } catch (e) { return { job, skip: false, why: `couldn't check: ${e.message}` }; }
  }));
  return { list, keys };
}

async function record(list, keys) {
  const dir = mkdtempSync(join(tmpdir(), 'twice-')), file = join(dir, 'twice.txt');
  writeFileSync(file, 'This run tested these files. Its job results on GitHub are the proof.\n');
  const client = new DefaultArtifactClient();
  const days = Math.max(1, Math.ceil(Number(input('max-age-days', '7'))));
  await Promise.all([...new Set(list.filter((d) => !d.skip && keys[d.job]).map((d) => keys[d.job]))].map((k) =>
    client.uploadArtifact(NAME(k), [file], dir, { retentionDays: Math.min(days, 90) }).catch((e) => say(`::warning::twice could not leave a record, so a later run can't reuse this one: ${e.message}`))));
}

async function main() {
  let list = [], keys = {};
  try { ({ list, keys } = await answer()); }
  catch (e) {
    say(`::warning::twice could not decide, so every job runs: ${e.message}`);
    try { list = Object.keys(readConfig(input('jobs'))).map((job) => ({ job, skip: false, why: 'could not decide' })); } catch { /* no outputs at all also means run */ }
  }
  const dry = input('dry-run') === 'true';
  for (const d of list) say(`${d.skip ? 'skip' : 'run '}  ${d.job}: ${d.why}`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, list.map((d) => `${d.job}=${d.skip && !dry ? 'skip' : 'run'}\n`).join(''));
  if (env.GITHUB_STEP_SUMMARY) {
    const url = (id) => `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${id}`;
    appendFileSync(env.GITHUB_STEP_SUMMARY, `| Job | Answer | Why |\n|---|---|---|\n` + list.map((d) => `| ${d.job} | ${d.skip ? (dry ? 'would skip' : 'skip') : 'run'} | ${d.proof ? d.why.replace(/run \d+$/, `[run ${d.proof}](${url(d.proof)})`) : d.why} |\n`).join(''));
  }
  try { await record(dry ? list.map((d) => ({ ...d, skip: false })) : list, keys); } catch (e) { say(`::warning::twice could not leave a record: ${e.message}`); }
}
main().catch((e) => say(`::warning::twice: ${e.message}`)).finally(() => { process.exitCode = 0; });
