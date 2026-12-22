#!/usr/bin/env node
// `twice replay`: runs the skip rule over a repository's real CI history and checks every skip against what really happened.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { readConfig } from '../src/core.mjs';
import { backtest } from '../src/backtest.mjs';
import { fetchHistory } from '../src/history.mjs';

const { values: o, positionals: [cmd, repoArg] } = parseArgs({ allowPositionals: true, options: {
  dir: { type: 'string', default: '.' }, days: { type: 'string', default: '90' }, workflow: { type: 'string' }, jobs: { type: 'string' },
  history: { type: 'string' }, json: { type: 'string' }, 'max-age-days': { type: 'string', default: '7' }, help: { type: 'boolean' },
} });
if (cmd !== 'replay' || o.help) {
  console.log(`twice replay [owner/repo] [--dir clone] [--days 90] [--workflow ci.yml] [--jobs jobs.yml] [--json out.json]

Reads the repository's past runs with \`gh\`, and its files from a local clone. It changes nothing on GitHub.
--jobs   the same list the action takes: job ids, each with the files it reads. Without it, every file counts.`);
  process.exit(cmd ? 1 : 0);
}
const git = (...a) => execFileSync('git', ['-C', o.dir, ...a], { encoding: 'utf8' }).trim();
const note = (s) => console.error(s);
const repo = repoArg ?? git('remote', 'get-url', 'origin').match(/([^/:]+\/[^/]+?)(\.git)?$/)[1];
const base = git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
let runs;
if (o.history && existsSync(o.history)) runs = JSON.parse(readFileSync(o.history, 'utf8'));
else {
  note(`Reading ${o.days} days of runs from ${repo}`);
  runs = await fetchHistory(repo, +o.days, note);
  if (o.history) writeFileSync(o.history, JSON.stringify(runs));
}
note('Getting the pull request commits');
execFileSync('git', ['-C', o.dir, 'fetch', '-q', 'origin', '+refs/pull/*/head:refs/twice/*'], { stdio: 'inherit' });
const paths = [...new Set(runs.map((r) => r.path))];
const count = (p) => runs.filter((r) => r.path === p).length;
const path = o.workflow ? paths.find((p) => p.endsWith('/' + o.workflow)) : paths.sort((a, b) => count(b) - count(a))[0];
if (!path) { note('No runs found.'); process.exit(1); }
const r = await backtest({ dir: o.dir, runs, base, path, config: o.jobs ? readConfig(readFileSync(o.jobs, 'utf8')) : {}, maxAgeDays: +o['max-age-days'] });
if (o.json) writeFileSync(o.json, JSON.stringify(r, null, 1));

const n = (x) => Math.round(x).toLocaleString('en-US'), pc = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '0%');
const all = r.total.pull_request + r.total.push, saved = r.saved.pull_request + r.saved.push;
console.log(`
${repo} ${path.split('/').pop()}, ${r.from.slice(0, 10)} to ${r.to.slice(0, 10)}: ${n(r.runs)} runs, ${n(all)} minutes

Would have been skipped   ${n(saved)} minutes, ${pc(saved, all)}
  on pull requests        ${n(r.saved.pull_request)} of ${n(r.total.pull_request)}
  after the merge         ${n(r.saved.push)} of ${n(r.total.push)}
  after paying for the check itself at ${r.gateMinutes / r.runs * 60 | 0} s a run: ${pc(saved - r.gateMinutes, all)}

By job`);
for (const [j, v] of Object.entries(r.byJob).sort((a, b) => b[1].total - a[1].total)) console.log(`  ${j.padEnd(28)}${n(v.saved).padStart(8)} of ${n(v.total).padStart(8)}  ${pc(v.saved, v.total)}`);
const holes = r.wrong.filter((w) => w.kind === 'possible hole');
console.log(`
${n(r.skips.agreed + r.skips.failed)} skips could be checked against the real result. ${n(r.skips.agreed)} passed, ${r.skips.failed} failed${r.skips.failed ? ':' : '.'}`);
const same = r.wrong.filter((w) => w.kind === 'same code').length, again = r.wrong.length - same - holes.length;
if (same) console.log(`  ${same} failed on exactly the code that had passed, so the test is flaky or the runner had a problem`);
if (again) console.log(`  ${again} had other changes outside the job's list, and passed again later on the same files, so probably flaky too`);
for (const h of holes) console.log(`  HOLE? ${h.job} in run ${h.run}: failed at "${h.steps.join('", "')}" with nothing in its list changed.\n        Changed outside the list: ${h.outside.slice(0, 5).join(', ')}${h.outside.length > 5 ? ` and ${h.outside.length - 5} more` : ''}`);
if (r.noTree) console.log(`\n${r.noTree} runs couldn't be rebuilt (their commits are gone), so they count as no saving.`);
if (holes.length) console.log(`\nFix the list for ${[...new Set(holes.map((h) => h.job))].join(', ')} before turning skipping on.`);
