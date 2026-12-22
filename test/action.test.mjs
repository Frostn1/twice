// Runs the built action as GitHub would, against a stand-in GitHub on localhost: same env, same inputs, the real artifact client.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';

const sha = (s) => createHash('sha1').update(s).digest('hex');
const WF = `jobs:
  twice: {runs-on: x}
  rust: {name: Rust, steps: [{run: a}]}
  web: {name: Web, steps: [{run: a}]}
`;
const JOBS = "rust: ['**', '!web/**', '!**/*.md']\nweb: ['web/**']\n";

function github() {
  const s = { commits: {}, blobs: {}, runs: {}, artifacts: [], broken: null, calls: 0 };
  s.commit = (files) => {
    const all = { '.github/workflows/ci.yml': WF, ...files };
    const entries = Object.entries(all).map(([path, body]) => { s.blobs[sha(body)] = body; return { path, mode: '100644', type: 'blob', sha: sha(body) }; });
    const id = sha(JSON.stringify(all) + Object.keys(s.commits).length);
    s.commits[id] = entries; return id;
  };
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      s.calls++;
      const url = new URL(req.url, 'http://x'), p = url.pathname, body = Buffer.concat(chunks);
      const send = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (p.includes('/twirp/')) {
        const b = JSON.parse(body);
        if (p.endsWith('CreateArtifact')) return send({ ok: true, signed_upload_url: `http://127.0.0.1:${srv.address().port}/acct/box/record?sig=x` });
        if (p.endsWith('FinalizeArtifact')) {
          const run = s.runs[s.current];
          s.artifacts.unshift({ name: b.name, expired: false, workflow_run: { id: run.id, repository_id: 1, head_repository_id: run.fork ? 2 : 1, head_sha: run.head_sha } });
          return send({ ok: true, artifact_id: '5' });
        }
      }
      if (p.startsWith("/acct/")) { res.writeHead(201, { etag: '"1"', 'last-modified': new Date().toUTCString() }); return res.end(); }
      if (s.broken?.test(p)) return send({ message: 'boom' }, 500);
      let m;
      if ((m = p.match(/git\/commits\/(\w+)$/))) return send({ tree: { sha: m[1] } });
      if ((m = p.match(/git\/trees\/(\w+)$/))) return send({ truncated: !!s.truncated, tree: s.commits[m[1]] });
      if ((m = p.match(/git\/blobs\/(\w+)$/))) return send({ content: Buffer.from(s.blobs[m[1]]).toString('base64') });
      if ((m = p.match(/contents\/(.+)$/))) return send(s.commits[url.searchParams.get('ref')].find((e) => e.path === m[1]));
      if (p.endsWith('actions/artifacts')) return send({ artifacts: s.artifacts.filter((a) => a.name === url.searchParams.get('name')) });
      if ((m = p.match(/actions\/runs\/(\d+)\/jobs$/))) return send({ jobs: s.runs[m[1]].jobs });
      if ((m = p.match(/actions\/runs\/(\d+)$/))) return send(s.runs[m[1]]);
      send({ message: 'not found ' + p }, 404);
    });
  });
  s.listen = () => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
  s.close = () => { srv.closeAllConnections(); srv.close(); };
  let n = 100;
  /** One workflow run: ask the action, then "run" the jobs it said to run. results: {rust:'failure'} overrides success. */
  s.push = async (port, commit, { event = 'pull_request', results = {}, attempt = 1, input = {}, fork = false } = {}) => {
    const id = ++n; s.current = id;
    s.runs[id] = { id, path: '.github/workflows/ci.yml', event, head_sha: commit, jobs: [], fork };
    const dir = mkdtempSync(join(tmpdir(), 'gh-')), out = join(dir, 'out'), sum = join(dir, 'sum'); writeFileSync(out, ''); writeFileSync(sum, '');
    const jwt = ['{}', JSON.stringify({ scp: `Actions.Results:${id}:job1` }), 'x'].map((x) => Buffer.from(x).toString('base64url')).join('.');
    const env = {
      PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir, GITHUB_API_URL: `http://127.0.0.1:${port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: commit, GITHUB_RUN_ID: String(id), GITHUB_RUN_ATTEMPT: String(attempt),
      GITHUB_EVENT_NAME: event, GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/ci.yml@refs/heads/x', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum, GITHUB_SERVER_URL: 'https://github.com',
      ACTIONS_RUNTIME_TOKEN: jwt, ACTIONS_RESULTS_URL: `http://127.0.0.1:${port}/`, INPUT_JOBS: JOBS, INPUT_TOKEN: 't', 'INPUT_MAX-AGE-DAYS': '7', 'INPUT_DRY-RUN': 'false', ...input,
    };
    const { code, log } = await new Promise((r) => { const c = spawn(process.execPath, ['dist/gate.cjs'], { env }); let log = ''; c.stdout.on('data', (d) => (log += d)); c.stderr.on('data', (d) => (log += d)); c.on('close', (code) => r({ code, log })); });
    const o = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('=')));
    for (const [job, name] of [['rust', 'Rust'], ['web', 'Web']]) s.runs[id].jobs.push({ name, conclusion: o[job] === 'skip' ? 'skipped' : results[job] ?? 'success', completed_at: new Date().toISOString() });
    return { id, code, log, ...o, summary: readFileSync(sum, 'utf8') };
  };
  return s;
}
const files = (o = {}) => ({ 'src/a.rs': '1', 'web/a.ts': '1', 'README.md': '1', ...o });
const run = (name, fn) => test(name, async () => { const g = github(), port = await g.listen(); try { await fn(g, (...a) => g.push(port, ...a)); } finally { g.close(); } });

run('a pull request from first push to merge', async (g, push) => {
  const one = await push(g.commit(files()), { results: { web: 'failure' } });
  assert.deepEqual([one.code, one.rust, one.web], [0, 'run', 'run'], one.log);
  assert.equal(g.artifacts.length, 2, one.log);
  // the fix touches only web: rust passed on these files, web didn't
  const two = await push(g.commit(files({ 'web/a.ts': '2' })));
  assert.deepEqual([two.rust, two.web], ['skip', 'run'], two.log);
  assert.match(two.summary, new RegExp(`passed on these same files in \\[run ${one.id}\\]`));
  // merged: main has exactly what was tested. The proof for rust is still the first run, not the skip
  const main = await push(g.commit(files({ 'web/a.ts': '2' })), { event: 'push' });
  assert.deepEqual([main.rust, main.web], ['skip', 'skip'], main.log);
  assert.match(main.log, new RegExp(`rust: .*run ${one.id}`));
  // someone else's change to rust runs rust
  const next = await push(g.commit(files({ 'src/a.rs': '2', 'web/a.ts': '2' })));
  assert.deepEqual([next.rust, next.web], ['run', 'skip'], next.log);
});
run('a re-run and a scheduled run do everything', async (g, push) => {
  const c = g.commit(files()); await push(c);
  assert.equal((await push(c)).rust, 'skip');
  assert.equal((await push(c, { attempt: 2 })).rust, 'run');
  assert.equal((await push(c, { event: 'schedule' })).rust, 'run');
});
run("a fork's record is ignored", async (g, push) => { const c = g.commit(files()); await push(c, { fork: true }); assert.equal(g.artifacts.length, 2); assert.equal((await push(c)).rust, 'run'); assert.equal((await push(c)).rust, 'skip', 'our own record does count'); });
run('a branch that edits the workflow cannot vouch for itself', async (g, push) => {
  const good = g.commit(files()), forged = g.commit(files({ '.github/workflows/ci.yml': WF + '# edited' }));
  await push(good); assert.equal((await push(good)).rust, 'skip'); // the real record counts
  g.artifacts.forEach((a) => (g.runs[a.workflow_run.id].head_sha = forged)); // the same key, uploaded by a run with an edited workflow
  assert.equal((await push(good)).rust, 'run');
});
run('GitHub down, half down, or a huge repository: everything runs, nothing fails', async (g, push) => {
  const c = g.commit(files()); await push(c); assert.equal((await push(c)).rust, 'skip');
  for (const broken of [/./, /artifacts/, /runs\/\d+$/, /jobs$/, /contents/]) {
    g.broken = broken; const r = await push(c); assert.equal(r.code, 0); assert.deepEqual([r.rust, r.web], ['run', 'run'], r.log);
  }
  g.broken = null; g.truncated = true; assert.equal((await push(c)).rust, 'run');
});
run('dry run says it would skip, and runs', async (g, push) => {
  const c = g.commit(files()); await push(c); const r = await push(c, { input: { 'INPUT_DRY-RUN': 'true' } });
  assert.equal(r.rust, 'run'); assert.match(r.summary, /would skip/);
});
run('a broken jobs list never skips', async (g, push) => { const r = await push(g.commit(files()), { input: { INPUT_JOBS: '- nope' } }); assert.equal(r.code, 0); assert.notEqual(r.rust, 'skip'); });

test('action.yml is valid YAML and lists every input the action reads', () => {
  const a = parse(readFileSync('action.yml', 'utf8'));
  assert.equal(a.runs.main, 'dist/gate.cjs');
  assert.deepEqual(Object.keys(a.inputs).sort(), ['dry-run', 'extra', 'jobs', 'max-age-days', 'token']);
  for (const i of Object.values(a.inputs)) assert.equal(typeof i.description, 'string');
});
