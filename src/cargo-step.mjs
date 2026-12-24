// Runs inside a cargo test job, after the checkout. It works out which crates' tests already passed on the same files and writes
// a cargo config that skips running them. Everything is still built, so a change that breaks another crate's build is always caught.
// It never fails: every problem ends in "run every crate's tests".
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { decide, readWorkflow, VERSION } from './core.mjs';
import { blamed, crateKeys } from './cargo.mjs';
import { api, env, input, leave, mustRunAll, readRun, say, summary, workflowPath } from './github.mjs';

const RUNNER = `// Cargo starts each test program through this file (twice wrote it).
const skip = SKIP;
const [program, ...args] = process.argv.slice(2), name = process.env.CARGO_PKG_NAME;
if (Object.hasOwn(skip, name)) { console.log('twice: not running these ' + name + ' tests, ' + skip[name]); process.exit(0); }
const r = require('node:child_process').spawnSync(program, args, { stdio: 'inherit' });
if (r.error) console.error(r.error.message);
process.exit(r.status ?? 1);
`;

/** The cargo config the test command reads. Empty means cargo behaves as always. */
function writeConfig(skip) {
  const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'twice-')), file = join(dir, 'cargo.toml');
  let text = '';
  if (Object.keys(skip).length) {
    const runner = join(dir, 'runner.cjs');
    writeFileSync(runner, RUNNER.replace('SKIP', () => JSON.stringify(skip)));
    text = `[target.'cfg(all())']\nrunner = ${JSON.stringify([process.execPath, runner])}\n`;
  }
  writeFileSync(file, text);
  appendFileSync(env.GITHUB_ENV, `TWICE_CARGO=${file.replace(/\\/g, '/')}\n`);
}

async function answer(root, job) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { maxBuffer: 1 << 28 }).toString();
  if (git('status', '--porcelain', '--untracked-files=no').trim()) return { why: 'a step before this one changed files in the checkout' };
  const entries = git('ls-tree', '-r', '-z', 'HEAD').split('\0').filter(Boolean)
    .map((l) => { const t = l.indexOf('\t'), [mode, type, sha] = l.slice(0, t).split(' '); return { mode, type, sha, path: l.slice(t + 1) }; }).sort((a, b) => (a.path < b.path ? -1 : 1));
  const wfPath = workflowPath(), wfSha = entries.find((e) => e.path === wfPath)?.sha;
  if (!wfSha) return { why: 'could not find this workflow file' };
  const text = readFileSync(join(root, wfPath), 'utf8'), info = readWorkflow(text)[job];
  const crates = await crateKeys({ entries, read: (e) => readFileSync(join(root, e.path), 'utf8'), workflow: wfPath, job, body: JSON.stringify(parse(text).jobs[job] ?? {}), extra: input('extra') });
  if (!crates) return { why: 'there is no Cargo workspace with a Cargo.lock at the top of the repository' };
  const { keys } = crates, names = Object.keys(keys), prefix = `twice-${VERSION}-cargo-${createHash('sha256').update(wfPath + '\n' + job).digest('hex').slice(0, 8)}-`;

  const everything = mustRunAll();
  if (everything) return { list: names.map((job) => ({ job, skip: false, why: everything })), keys, prefix };
  const get = api(input('token')), args = { event: env.GITHUB_EVENT_NAME, now: Date.now(), maxAgeMs: Number(input('max-age-days', '7')) * 864e5 };
  // this job itself always runs, so it doesn't matter that another one waits for it
  const rule = (crate, records) => ({ ...decide({ ...args, job: crate, info: info && { ...info, waited: false }, key: keys[crate], records }) });
  const early = rule(names[0], []);
  if (early.why !== 'no earlier pass on these files') return { list: names.map((job) => ({ job, skip: false, why: early.why })), keys, prefix };

  // one record per run: its name lists the keys of all the crates whose tests ran
  const has = new Map(names.map((n) => [n, []]));
  for (let page = 1; page <= 3; page++) {
    const { actions_caches: saved = [] } = await get(`actions/caches?key=${prefix}&sort=created_at&direction=desc&per_page=100&page=${page}`);
    for (const c of saved) {
      const [id, ...rest] = c.key.slice(prefix.length).split('-'), ran = new Set(rest.join('-').split('.'));
      if (/^\d+$/.test(id) && id !== env.GITHUB_RUN_ID) for (const n of names) if (ran.has(keys[n]) && has.get(n).length < 5) has.get(n).push([id, c.ref]);
    }
    if (saved.length < 100 || [...has.values()].every((l) => l.length >= 5)) break;
  }
  const seen = new Map(), read = (id, ref) => { const k = `${id} ${ref}`; if (!seen.has(k)) seen.set(k, readRun(get, id, ref, wfPath, wfSha)); return seen.get(k); };
  // A red job says nothing about a crate when its log blames another one: cargo stops at the first that fails
  const logs = new Map(), blames = (j) => { if (!logs.has(j.id)) logs.set(j.id, get(`actions/jobs/${j.id}/logs`).then(blamed, () => null)); return logs.get(j.id); };
  const about = async (n, r) => ({ ...r, jobs: await Promise.all(r.jobs.map(async (j) => (j.conclusion === 'failure' && info.names.test(j.name) && (await blames(j))?.has(n) === false ? { ...j, conclusion: 'another crate failed' } : j))) });
  const list = await Promise.all(names.map(async (n) => {
    try { return rule(n, await Promise.all((await Promise.all(has.get(n).map(([id, ref]) => read(id, ref)))).filter(Boolean).map((r) => about(n, r)))); }
    catch (e) { return { job: n, skip: false, why: `couldn't check: ${e.message}` }; }
  }));
  return { list, keys, prefix };
}

async function main() {
  const dry = input('dry-run') === 'true';
  let a = {};
  try { a = await answer(env.GITHUB_WORKSPACE, env.GITHUB_JOB); } catch (e) { a = { why: e.message }; }
  if (!a.list) say(`::warning::twice could not tell the crates apart, so all their tests run: ${a.why}`);
  const list = (a.list ?? []).sort((x, y) => y.skip - x.skip);
  writeConfig(dry ? {} : Object.fromEntries(list.filter((d) => d.skip).map((d) => [d.job, `they ${d.why}`])));
  for (const d of list) say(`${d.skip ? (dry ? 'would skip' : 'skip') : 'run '}  ${d.job}: ${d.why}`);
  summary('Tests of crate', list, dry);
  const ran = [...new Set(list.filter((d) => dry || !d.skip).map((d) => a.keys[d.job]))], names = [];
  while (ran.length) names.push(`${a.prefix}${env.GITHUB_RUN_ID}-${ran.splice(0, 25).join('.')}`); // GitHub allows 512 characters
  try { await leave(names); } catch (e) { say(`::warning::twice could not leave a record: ${e.message}`); }
}
main().catch((e) => say(`::warning::twice: ${e.message}`)).finally(() => { process.exitCode = 0; });
