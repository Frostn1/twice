// Replays past runs in order through the same decide() the action uses, and checks every skip against what really happened.
import { decide, fileFilter, keyFor, readWorkflow } from './core.mjs';
import { blob, lsTree, pool, testedTrees } from './history.mjs';

const mins = (j) => Math.max(0, (Date.parse(j.completed_at) - Date.parse(j.started_at)) / 6e4);

export async function backtest({ dir, runs, base, path, config = {}, maxAgeDays = 7, gateMinutes = 0.25, prepared = false }) {
  runs = runs.filter((r) => r.path === path).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  if (!prepared) await testedTrees(dir, runs, base);
  await pool([...new Set(runs.flatMap((r) => [r.tree, r.ownTree]).filter(Boolean))], 8, (t) => lsTree(dir, t));
  const wfs = new Map(), filters = new Map(), keys = new Map(), store = new Map(), every = new Map();
  const wfOf = async (tree) => {
    const e = (await lsTree(dir, tree)).find((x) => x.path === path);
    if (!e) return null;
    if (!wfs.has(e.sha)) wfs.set(e.sha, blob(dir, e.sha).then(readWorkflow).catch(() => null));
    return { sha: e.sha, jobs: await wfs.get(e.sha) };
  };
  const total = { pull_request: 0, push: 0 }, billed = { pull_request: 0, push: 0 }, saved = { pull_request: 0, push: 0 }, billedSaved = { pull_request: 0, push: 0 };
  const byJob = {}, whys = {}, wrong = [], skips = { agreed: 0, failed: 0, cancelled: 0 };
  let gate = 0, counted = 0, noTree = 0, dayTo = 0;
  for (const r of runs) {
    // a job with no steps never got a runner (no budget, or cancelled while queued), so it cost nothing
    const real = r.jobs.filter((j) => j.steps && j.completed_at && j.conclusion !== 'skipped');
    if (!real.length) continue;
    counted++; gate++; dayTo = Date.parse(r.created_at);
    for (const j of real) { total[r.event] += mins(j); billed[r.event] += Math.ceil(mins(j)); }
    const wf = r.tree && (await wfOf(r.tree));
    if (!wf?.jobs) { noTree++; continue; }
    const own = await wfOf(r.ownTree), entries = await lsTree(dir, r.tree), now = Date.parse(r.created_at);
    for (const [job, info] of Object.entries(wf.jobs)) {
      if (!info.names) continue;
      const mine = real.filter((j) => info.names.test(j.name));
      if (!mine.length) continue;
      const pats = config[job] ?? ['**'], fk = pats.join('\n');
      if (!filters.has(fk)) filters.set(fk, fileFilter(pats));
      const kk = `${r.tree} ${job}`;
      if (!keys.has(kk)) keys.set(kk, keyFor({ entries, filter: filters.get(fk), workflow: path, job }).key);
      const key = keys.get(kk);
      const seen = store.get(key) ?? store.set(key, []).get(key);
      const records = seen.map((p) => {
        const legs = p.run.jobs.filter((j) => j.steps && info.names.test(j.name) && Date.parse(j.started_at) <= now);
        const last = new Map(); for (const l of legs) if (!(last.get(l.name)?.attempt > l.attempt)) last.set(l.name, l);
        const jobs = [...last.values()].map((l) => ({ name: l.name, conclusion: l.completed_at && Date.parse(l.completed_at) <= now ? l.conclusion : null }));
        return { runId: p.run.id, event: p.run.event, sameRepo: p.run.sameRepo !== false, sameWorkflow: p.wf === wf.sha, finishedAt: Math.max(0, ...jobs.length ? [...last.values()].map((l) => Date.parse(l.completed_at)) : [0]), jobs };
      });
      const d = decide({ job, info, key, records, event: r.event, now, maxAgeMs: maxAgeDays * 864e5 });
      const first = mine.filter((j) => (j.attempt ?? 1) === 1);
      const row = (byJob[job] ??= { total: 0, saved: 0, skips: 0 });
      for (const j of mine) row.total += mins(j);
      if (d.skip) {
        for (const j of first) { saved[r.event] += mins(j); billedSaved[r.event] += Math.ceil(mins(j)); row.saved += mins(j); }
        row.skips++;
        const bad = first.filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out');
        if (bad.length) { skips.failed++; wrong.push({ sameCode: runs.find((x) => x.id === d.proof)?.tree === r.tree, job, run: r.id, event: r.event, proof: d.proof, steps: bad.flatMap((b) => b.failed ?? []), key, at: r.created_at }); }
        else if (first.some((j) => j.conclusion === 'cancelled')) skips.cancelled++; else skips.agreed++;
      } else { const w = d.why.replace(/ \(run.*| in run.*/, ''); whys[w] = (whys[w] ?? 0) + 1; }
      // a job that would have been skipped leaves no record, so later skips can't lean on it
      const item = { run: r, wf: own?.sha };
      if (!d.skip) seen.push(item);
      (every.get(key) ?? every.set(key, []).get(key)).push(item);
    }
  }
  // for each skip that disagreed with history: did the very same files pass again afterwards?
  const parsed = await Promise.all(wfs.values());
  const namesOf = (w, name) => parsed.find((v) => v?.[w.job]?.names)?.[w.job].names.test(name) ?? false;
  for (const w of wrong) w.passedAgain = (every.get(w.key) ?? []).some((p) => p.run.jobs.some((j) => j.steps && j.conclusion === 'success' && Date.parse(j.completed_at) > Date.parse(w.at) && namesOf(w, j.name)));
  // a skip that was wrong, on code that did change outside the job's file list, and that didn't pass again: the list has a hole
  for (const w of wrong) {
    w.kind = w.sameCode ? 'same code' : w.passedAgain ? 'passed again later' : 'possible hole';
    if (w.kind !== 'possible hole') continue;
    const [a, b] = [w.proof, w.run].map((id) => runs.find((r) => r.id === id).tree), f = filters.get((config[w.job] ?? ['**']).join('\n'));
    const old = new Map((await lsTree(dir, a)).map((e) => [e.path, e.sha])), now = new Map((await lsTree(dir, b)).map((e) => [e.path, e.sha]));
    w.outside = [...new Set([...old.keys(), ...now.keys()])].filter((p) => old.get(p) !== now.get(p) && !f(p));
  }
  const sum = (o) => o.pull_request + o.push;
  return { runs: counted, noTree, from: runs[0]?.created_at, to: runs.at(-1)?.created_at, total, saved, billed, billedSaved, gateMinutes: gate * gateMinutes, gateBilled: gate,
    pct: sum(saved) / sum(total), netPct: (sum(saved) - gate * gateMinutes) / sum(total), billedNetPct: (sum(billedSaved) - gate) / sum(billed), skips, wrong, byJob, whys };
}
