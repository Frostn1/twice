// The GitHub Action. One job runs it first; it answers "run" or "skip" for each job it was given.
// It never fails and never throws a job away on a guess: every problem ends in "run".
import { appendFileSync } from 'node:fs';
import { decide, fileFilter, keyFor, readConfig, readWorkflow, VERSION } from './core.mjs';
import { api, env, input, leave, mustRunAll, readRun, say, summary, workflowPath } from './github.mjs';

const NAME = (key) => `twice-${VERSION}-${key}`;

/** Earlier runs that recorded the same key. */
async function recordsFor(get, key, wfPath, wfSha) {
  const { actions_caches: saved = [] } = await get(`actions/caches?key=${NAME(key)}-&sort=created_at&direction=desc&per_page=30`);
  const runs = [...new Map(saved.map((c) => [c.key.slice(NAME(key).length + 1), c.ref]).filter(([id]) => /^\d+$/.test(id) && id !== env.GITHUB_RUN_ID))].slice(0, 10);
  const out = [];
  for (const [id, ref] of runs) out.push(await readRun(get, id, ref, wfPath, wfSha));
  return out.filter(Boolean);
}

async function answer() {
  const config = readConfig(input('jobs'));
  const ids = Object.keys(config);
  const all = (why) => ids.map((job) => ({ job, skip: false, why }));
  if (!ids.length) return { list: [], keys: {} };
  const get = api(input('token'));
  const event = env.GITHUB_EVENT_NAME;
  const wfPath = workflowPath();
  const commit = await get(`git/commits/${env.GITHUB_SHA}`);
  const tree = await get(`git/trees/${commit.tree.sha}?recursive=1`);
  if (tree.truncated) return { list: all('the repository is too big to list its files'), keys: {} };
  const entries = tree.tree.filter((e) => e.type !== 'tree').map((e) => ({ path: e.path, mode: e.mode, sha: e.sha })).sort((a, b) => (a.path < b.path ? -1 : 1));
  const wfSha = entries.find((e) => e.path === wfPath)?.sha;
  if (!wfSha) return { list: all('could not find this workflow file'), keys: {} };
  const wf = readWorkflow(Buffer.from((await get(`git/blobs/${wfSha}`)).content, 'base64').toString());
  const keys = Object.fromEntries(ids.map((job) => [job, keyFor({ entries, filter: fileFilter(config[job]), workflow: wfPath, job, extra: input('extra') }).key]));

  const everything = mustRunAll();
  if (everything) return { list: all(everything), keys };
  const maxAgeMs = Number(input('max-age-days', '7')) * 864e5;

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
  summary('Job', list, dry);
  const ran = new Set(list.filter((d) => (dry || !d.skip) && keys[d.job]).map((d) => `${NAME(keys[d.job])}-${env.GITHUB_RUN_ID}`));
  try { await leave([...ran]); } catch (e) { say(`::warning::twice could not leave a record: ${e.message}`); }
}
main().catch((e) => say(`::warning::twice: ${e.message}`)).finally(() => { process.exitCode = 0; });
