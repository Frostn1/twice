// The whole decision, with no network in it. The action and the backtest both call this file,
// so what the backtest measured is what the action does.
import { createHash } from 'node:crypto';
import picomatch from 'picomatch';
import { parse } from 'yaml';

export const VERSION = '1';

/** Jobs from the `jobs:` input. `rust: ['**', '!docs/**']`, or `rust:` alone for every file. */
export function readConfig(text) {
  const raw = parse(text ?? '') ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('`jobs` must be a list of job ids, each with its files');
  const out = {};
  for (const [id, files] of Object.entries(raw)) {
    if (!/^[A-Za-z_][\w-]*$/.test(id)) throw new Error(`"${id}" is not a job id`);
    const list = files == null ? ['**'] : [files].flat();
    if (!list.length || list.some((p) => typeof p !== 'string' || !p.trim())) throw new Error(`bad file list for "${id}"`);
    out[id] = list;
  }
  return out;
}

/** A file counts when a plain pattern matches it and no `!` pattern does. */
export function fileFilter(patterns) {
  const opt = { dot: true };
  const no = patterns.filter((p) => p.startsWith('!')).map((p) => picomatch(p.slice(1), opt));
  const plain = patterns.filter((p) => !p.startsWith('!'));
  const yes = (plain.length ? plain : ['**']).map((p) => picomatch(p, opt));
  const seen = new Map();
  return (path) => {
    let v = seen.get(path);
    // .github always counts: a changed workflow or local action is a changed check
    if (v === undefined) seen.set(path, (v = path.startsWith('.github/') || (yes.some((m) => m(path)) && !no.some((m) => m(path)))));
    return v;
  };
}

/** entries: [{path, mode, sha}] of the exact tree the job checks out. */
export function keyFor({ entries, filter, workflow, job, extra = '' }) {
  const h = createHash('sha256').update(JSON.stringify([VERSION, workflow, job, extra]) + '\n');
  let n = 0;
  for (const e of entries) if (filter(e.path)) { h.update(`${e.mode} ${e.sha} ${e.path}\0`); n++; }
  // a filter that matches nothing outside .github is a typo, not a proof
  const real = entries.some((e) => !e.path.startsWith('.github/') && filter(e.path));
  return real ? { key: h.digest('hex').slice(0, 40), files: n } : { key: null, files: n };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What the workflow file itself says about each job. */
export function readWorkflow(text) {
  const wf = parse(text);
  const jobs = {};
  // GitHub skips a job whose `needs` was skipped, unless its `if` asks for something else. Skipping a test
  // that a deploy waits for would quietly skip the deploy too.
  const waited = new Set();
  for (const j of Object.values(wf?.jobs ?? {})) {
    if (/always\(\)|!\s*(cancelled|failure)\(\)/.test(String(j?.if ?? ''))) continue;
    for (const n of [j?.needs ?? []].flat()) waited.add(n);
  }
  for (const [id, j] of Object.entries(wf?.jobs ?? {})) {
    const name = String(j?.name ?? id);
    const literal = name.replace(/\$\{\{.*?\}\}/g, '').replace(/[\s\W_]+/g, '');
    const body = JSON.stringify(j ?? {});
    jobs[id] = {
      // a name made only of ${{ }} can't be told apart from other jobs
      names: literal ? new RegExp('^' + name.split(/\$\{\{.*?\}\}/).map(esc).join('.*') + '( \\(.*\\))?( / .*)?$') : null,
      // steps that look at the event or branch do something else on main than on a pull request
      eventAware: /github\.(event|ref|head_ref|base_ref|actor|triggering_actor)|GITHUB_(EVENT|REF|HEAD_REF|BASE_REF)/.test(body),
      // a job that deploys has an effect, so having passed before is no reason not to run it
      waited: waited.has(id),
      acts: !!j?.environment || /\b(deploy|publish|release)\b/i.test(id + ' ' + name),
      allowsFailure: j?.['continue-on-error'] !== undefined && j['continue-on-error'] !== false,
    };
  }
  return jobs;
}

/** Did this job, all its matrix legs, pass in that run? */
export function verdict(names, runJobs) {
  const mine = runJobs.filter((j) => names.test(j.name));
  if (!mine.length) return 'none';
  if (mine.some((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out')) return 'failure';
  return mine.every((j) => j.conclusion === 'success') ? 'success' : 'unknown';
}

/**
 * One job. `records` are earlier runs that had the same key:
 * {runId, event, sameRepo, sameWorkflow, finishedAt, jobs:[{name, conclusion}]}
 * Anything missing or odd ends in "run".
 */
export function decide({ job, info, key, records, event, now, maxAgeMs }) {
  const run = (why) => ({ job, skip: false, why });
  if (!info) return run('no such job in the workflow file');
  if (!info.names) return run("can't tell the job by its name");
  if (info.acts) return run('it deploys or publishes');
  if (info.waited) return run('another job waits for it and would be skipped too');
  if (info.allowsFailure) return run('it is allowed to fail, so a pass proves nothing');
  if (!key) return run('its file list matches no files');
  let proof = null, stale = false, otherEvent = false;
  for (const r of records) {
    if (!r.sameRepo || !r.sameWorkflow) continue;
    const v = verdict(info.names, r.jobs);
    // the same files passed once and failed once: a flaky check gets no shortcut
    if (v === 'failure') return run(`it also failed on these same files (run ${r.runId})`);
    if (v !== 'success') continue;
    if (now - r.finishedAt > maxAgeMs) { stale = true; continue; }
    if (info.eventAware && r.event !== event) { otherEvent = true; continue; }
    if (!proof || r.finishedAt > proof.finishedAt) proof = r;
  }
  if (proof) return { job, skip: true, why: `passed on these same files in run ${proof.runId}`, proof: proof.runId };
  if (stale) return run('the last pass on these files is too old');
  if (otherEvent) return run('it does different things on a push and on a pull request');
  return run('no earlier pass on these files');
}
