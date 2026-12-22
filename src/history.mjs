// Reads a repository's own CI history: runs and jobs from the GitHub API (through `gh`), files from a local clone.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

const gh = async (path) => {
  for (let i = 0; ; i++) {
    try { return JSON.parse((await exec('gh', ['api', path], { maxBuffer: 1 << 28 })).stdout); }
    catch (e) { if (i === 2) throw new Error(`gh api ${path}: ${String(e.stderr || e.message).slice(0, 200)}`); }
  }
};

export async function fetchHistory(repo, days, log = () => {}) {
  const weeks = [], today = Date.now(), day = 864e5, iso = (t) => new Date(t).toISOString().slice(0, 10);
  // the API stops at 1,000 runs per query, so ask in three-day slices
  for (let t = today - days * day; t <= today; t += 3 * day) weeks.push([iso(t), iso(Math.min(t + 2 * day, today))]);
  const repoId = (await gh(`repos/${repo}`)).id;
  const runs = new Map();
  await pool(weeks.flatMap((w) => ['pull_request', 'push'].map((e) => [...w, e])), 10, async ([a, b, event]) => {
    for (let p = 1; ; p++) {
      const r = (await gh(`repos/${repo}/actions/runs?event=${event}&created=${a}..${b}&per_page=100&page=${p}`)).workflow_runs;
      for (const x of r) runs.set(x.id, x);
      if (r.length < 100) break;
    }
  });
  log(`${runs.size} runs, reading their jobs`);
  return pool([...runs.values()], 16, async (r) => {
    const jobs = [];
    for (let p = 1; ; p++) {
      const j = (await gh(`repos/${repo}/actions/runs/${r.id}/jobs?filter=all&per_page=100&page=${p}`)).jobs;
      jobs.push(...j); if (j.length < 100) break;
    }
    return {
      id: r.id, path: r.path.split('@')[0], event: r.event, branch: r.head_branch, sha: r.head_sha, created_at: r.created_at,
      sameRepo: r.head_repository?.id === repoId, headTree: r.head_commit?.tree_id, conclusion: r.conclusion,
      jobs: jobs.map((j) => ({ name: j.name, conclusion: j.conclusion, started_at: j.started_at, completed_at: j.completed_at, attempt: j.run_attempt, steps: j.steps?.length ?? 0, failed: j.steps?.filter((s) => s.conclusion === 'failure').map((s) => s.name) })),
    };
  });
}

/** For every run, the tree its jobs really checked out: a pull request run tests the merge with the base branch, not the branch itself. */
export async function testedTrees(dir, runs, base) {
  const git = async (...a) => (await exec('git', ['-C', dir, ...a], { maxBuffer: 1 << 28 })).stdout;
  const mainline = (await git('log', '--first-parent', '--format=%H %ct', base)).trim().split('\n').map((l) => { const [h, t] = l.split(' '); return [h, +t * 1000]; });
  const tipAt = (t) => (mainline.find((m) => m[1] <= t) ?? mainline.at(-1))[0];
  const cat = spawn('git', ['-C', dir, 'cat-file', '--batch-check']);
  const have = new Map(); let buf = '';
  cat.stdout.on('data', (d) => (buf += d));
  const done = new Promise((r) => cat.on('close', r));
  const shas = [...new Set(runs.map((r) => r.sha))];
  cat.stdin.end(shas.map((s) => s + '^{tree}').join('\n') + '\n'); await done;
  buf.trim().split('\n').forEach((l, i) => { const m = l.match(/^([0-9a-f]{40}) tree/); if (m) have.set(shas[i], m[1]); });
  // A force-push can leave a commit we can't fetch any more. Another commit with exactly the same files stands in for it.
  const twin = new Map();
  for (const r of runs) if (have.has(r.sha)) twin.set(have.get(r.sha), r.sha);
  const memo = new Map();
  await pool(runs, 4, async (r) => {
    const sha = have.has(r.sha) ? r.sha : twin.get(r.headTree);
    r.tree = null; r.ownTree = sha ? have.get(sha) : null;
    if (!sha) return;
    if (r.event === 'push') { r.tree = r.ownTree; return; }
    const b = tipAt(Date.parse(r.created_at)), k = b + sha;
    if (!memo.has(k)) memo.set(k, git('merge-tree', '--write-tree', b, sha).then((s) => s.slice(0, 40), () => null));
    r.tree = await memo.get(k);
  });
}

const lsMemo = new Map();
export async function lsTree(dir, tree) {
  if (!lsMemo.has(tree)) {
    const { stdout } = await exec('git', ['-C', dir, 'ls-tree', '-r', '-z', tree], { maxBuffer: 1 << 28 });
    lsMemo.set(tree, stdout.split('\0').filter(Boolean).map((l) => { const t = l.indexOf('\t'), [mode, , sha] = l.slice(0, t).split(' '); return { mode, sha, path: l.slice(t + 1) }; }));
  }
  return lsMemo.get(tree);
}
export const blob = async (dir, sha) => (await exec('git', ['-C', dir, 'cat-file', 'blob', sha], { maxBuffer: 1 << 26 })).stdout;
