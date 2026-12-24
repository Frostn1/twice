// What both actions ask GitHub: who left a record, and did that run's job really pass?
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { saveCache } from '@actions/cache';

export const env = process.env;
export const input = (n, d = '') => (env[`INPUT_${n.toUpperCase()}`] ?? '').trim() || d;
export const say = (s) => console.log(s);
export const runUrl = (id) => `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${id}`;
export const workflowPath = () => env.GITHUB_WORKFLOW_REF?.split('@')[0].split('/').slice(2).join('/');

export function api(token) {
  const base = env.GITHUB_API_URL ?? 'https://api.github.com';
  return async (path) => {
    const res = await fetch(`${base}/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path.split('?')[0]}`);
    return path.endsWith('/logs') ? res.text() : res.json();
  };
}

/** Is this pull request's code from a fork? Unknown counts as yes. */
function fromFork() {
  try { const { head, base } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).pull_request; return head.repo?.id !== base.repo.id; } catch { return true; }
}

/**
 * A record is a tiny cache entry named after the key and the run. GitHub says which branch or pull request saved it,
 * but the run in its name is only a claim, so the two have to belong together. Otherwise a fork could save an entry
 * from its own pull request and name somebody else's run.
 */
async function belongs(get, ref, run) {
  if (!run.repository?.id || run.head_repository?.id !== run.repository.id) return false;
  if (run.event !== 'pull_request') return ref === `refs/heads/${run.head_branch}`;
  if (ref === env.GITHUB_REF) return run.head_branch === env.GITHUB_HEAD_REF && !fromFork();
  const n = ref?.match(/^refs\/pull\/(\d+)\/merge$/)?.[1];
  if (!n) return false;
  // whose branch is that pull request? Ask by its last commit, and believe it only if no fork ever ran that commit
  const { workflow_runs: seen = [] } = await get(`actions/runs?event=pull_request&head_sha=${(await get(`git/ref/pull/${n}/head`)).object.sha}&per_page=100`);
  return seen.some((r) => r.head_branch === run.head_branch) && seen.every((r) => r.head_repository?.id === run.repository.id);
}

/** The run a record names, read back from GitHub itself, or null when it can't vouch for anything. The record only says where to look; GitHub's job result is the proof. */
export async function readRun(get, id, ref, wfPath, wfSha) {
  const run = await get(`actions/runs/${id}`);
  if (run.path?.split('@')[0] !== wfPath || !(await belongs(get, ref, run))) return null;
  // the workflow that made the record has to be the one in use now, or a branch could edit the check and vouch for itself
  const file = await get(`contents/${wfPath}?ref=${run.head_sha}`);
  const jobs = [];
  for (let p = 1; ; p++) {
    const j = await get(`actions/runs/${id}/jobs?filter=latest&per_page=100&page=${p}`);
    jobs.push(...j.jobs); if (j.jobs.length < 100) break;
  }
  const ends = jobs.map((j) => Date.parse(j.completed_at)).filter(Boolean);
  return { runId: Number(id), event: run.event, sameRepo: true, sameWorkflow: file.sha === wfSha, finishedAt: Math.max(0, ...ends), jobs: jobs.map((j) => ({ id: j.id, name: j.name, conclusion: j.conclusion })) };
}

/** Why this run has to do everything, or null. */
export function mustRunAll() {
  const event = env.GITHUB_EVENT_NAME;
  // someone pressed "Re-run", started it by hand, or it's the nightly full run: do all of it
  if (!['pull_request', 'push'].includes(event)) return `a ${event} run always runs everything`;
  if (Number(env.GITHUB_RUN_ATTEMPT ?? 1) > 1) return 'this is a re-run, so everything runs';
  if (!(Number(input('max-age-days', '7')) >= 0)) return '`max-age-days` is not a number';
  return null;
}

/** Leaves records for later runs, as cache entries that are all name and almost no content. */
export async function leave(names) {
  const dir = mkdtempSync(join(tmpdir(), 'twice-')), file = join(dir, 'twice.txt');
  writeFileSync(file, 'This run tested these files. Its job results on GitHub are the proof.\n');
  await Promise.all(names.map(async (name) => {
    // saveCache answers -1 when GitHub refused, and mostly doesn't throw
    const id = await saveCache([file], name).catch((e) => { say(`  ${e.message}`); return -1; });
    // a re-run finds its own record from the first try, which is fine
    if (id === -1 && !(Number(env.GITHUB_RUN_ATTEMPT) > 1)) say("::warning::twice could not leave a record, so a later run can't reuse this one");
  }));
}

export function summary(what, list, dry) {
  if (!env.GITHUB_STEP_SUMMARY) return;
  appendFileSync(env.GITHUB_STEP_SUMMARY, `| ${what} | Answer | Why |\n|---|---|---|\n` + list.map((d) => `| ${d.job} | ${d.skip ? (dry ? 'would skip' : 'skip') : 'run'} | ${d.proof ? d.why.replace(/run \d+$/, `[run ${d.proof}](${runUrl(d.proof)})`) : d.why} |\n`).join('') + '\n');
}
