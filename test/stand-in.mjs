// A stand-in GitHub on localhost for the built actions: same env, same inputs, the real cache client.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const sha = (s) => createHash('sha1').update(s).digest('hex');
const blob = (s) => sha(`blob ${Buffer.byteLength(s)}\0${s}`); // as git names it
export const WF = `jobs:
  twice: {runs-on: x}
  rust: {name: Rust, steps: [{run: a}]}
  web: {name: Web, steps: [{run: a}]}
`;
const JOBS = "rust: ['**', '!web/**', '!**/*.md']\nweb: ['web/**']\n";

export function github() {
  const s = { commits: {}, blobs: {}, runs: {}, saved: [], heads: {}, logs: {}, broken: null, calls: 0 };
  s.commit = (files) => {
    const all = { '.github/workflows/ci.yml': WF, ...files };
    const entries = Object.entries(all).map(([path, body]) => { s.blobs[blob(body)] = body; return { path, mode: '100644', type: 'blob', sha: blob(body) }; });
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
        // an account that is out of artifact storage, which private repositories run into easily
        if (p.endsWith('CreateArtifact')) return send({ code: 'resource_exhausted', msg: 'insufficient usage to create artifact' }, 403);
        if (p.endsWith('CreateCacheEntry')) return s.full ? send({ ok: false, message: 'no room' }) : send({ ok: true, signed_upload_url: `http://127.0.0.1:${srv.address().port}/acct/box/record?sig=x` });
        if (p.endsWith('FinalizeCacheEntryUpload')) { s.saved.unshift({ key: b.key, ref: s.ref }); return send({ ok: true, entry_id: '5' }); }
      }
      if (p.startsWith("/acct/")) { res.writeHead(201, { etag: '"1"', 'last-modified': new Date().toUTCString() }); return res.end(); }
      if (s.broken?.test(p)) return send({ message: 'boom' }, 500);
      let m;
      if ((m = p.match(/git\/commits\/(\w+)$/))) return send({ tree: { sha: m[1] } });
      if ((m = p.match(/git\/trees\/(\w+)$/))) return send({ truncated: !!s.truncated, tree: s.commits[m[1]] });
      if ((m = p.match(/git\/blobs\/(\w+)$/))) return send({ content: Buffer.from(s.blobs[m[1]]).toString('base64') });
      if ((m = p.match(/contents\/(.+)$/))) return send(s.commits[url.searchParams.get('ref')].find((e) => e.path === m[1]));
      if (p.endsWith('actions/caches')) return send({ actions_caches: s.saved.filter((c) => c.key.startsWith(url.searchParams.get('key'))) });
      if ((m = p.match(/git\/ref\/pull\/(\d+)\/head$/))) return send({ object: { sha: s.heads[m[1]] } });
      if (p.endsWith('actions/runs')) return send({ workflow_runs: Object.values(s.runs).filter((r) => r.event === url.searchParams.get('event') && r.head_sha === url.searchParams.get('head_sha')) });
      if ((m = p.match(/actions\/jobs\/(\d+)\/logs$/))) { res.writeHead(200); return res.end(s.logs[m[1]] ?? ''); }
      if ((m = p.match(/actions\/runs\/(\d+)\/jobs$/))) return send({ jobs: s.runs[m[1]].jobs });
      if ((m = p.match(/actions\/runs\/(\d+)$/))) return send(s.runs[m[1]]);
      send({ message: 'not found ' + p }, 404);
    });
  });
  s.listen = () => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
  s.close = () => { srv.closeAllConnections(); srv.close(); };
  let n = 100;
  /** One workflow run: ask the action, then "run" the jobs it said to run. results: {rust:'failure'} overrides success. */
  s.push = async (port, commit, { event = 'pull_request', results = {}, attempt = 1, input = {}, fork = false, pr = 7, main = 'dist/gate.cjs', job = 'twice' } = {}) => {
    const id = ++n, isPr = event === 'pull_request', branch = isPr ? `pr${pr}` : 'main';
    s.ref = isPr ? `refs/pull/${pr}/merge` : 'refs/heads/main';
    if (isPr) s.heads[pr] = commit;
    s.runs[id] = { id, path: '.github/workflows/ci.yml', event, head_sha: commit, head_branch: branch, repository: { id: 1 }, head_repository: { id: fork ? 2 : 1 }, jobs: [] };
    const dir = mkdtempSync(join(tmpdir(), 'gh-')), out = join(dir, 'out'), sum = join(dir, 'sum'), payload = join(dir, 'event.json'); writeFileSync(out, ''); writeFileSync(sum, '');
    writeFileSync(payload, JSON.stringify(isPr ? { pull_request: { head: { repo: { id: fork ? 2 : 1 } }, base: { repo: { id: 1 } } } } : {}));
    const jwt = ['{}', JSON.stringify({ scp: `Actions.Results:${id}:job1` }), 'x'].map((x) => Buffer.from(x).toString('base64url')).join('.');
    const env = {
      PATH: process.env.PATH, HOME: dir, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir, GITHUB_API_URL: `http://127.0.0.1:${port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: commit, GITHUB_RUN_ID: String(id), GITHUB_RUN_ATTEMPT: String(attempt), GITHUB_JOB: job, GITHUB_ENV: join(dir, 'env'),
      GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: payload, GITHUB_REF: s.ref, GITHUB_HEAD_REF: isPr ? branch : '', ACTIONS_CACHE_SERVICE_V2: 'true', GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/ci.yml@refs/heads/x', GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum, GITHUB_SERVER_URL: 'https://github.com',
      ACTIONS_RUNTIME_TOKEN: jwt, ACTIONS_RESULTS_URL: `http://127.0.0.1:${port}/`, INPUT_JOBS: JOBS, INPUT_TOKEN: 't', 'INPUT_MAX-AGE-DAYS': '7', 'INPUT_DRY-RUN': 'false', ...input,
    };
    const { code, log } = await new Promise((r) => { const c = spawn(process.execPath, [main], { env }); let log = ''; c.stdout.on('data', (d) => (log += d)); c.stderr.on('data', (d) => (log += d)); c.on('close', (code) => r({ code, log })); });
    const o = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split('=')));
    for (const [job, name] of [['rust', 'Rust'], ['web', 'Web']]) s.runs[id].jobs.push({ id: id * 10 + s.runs[id].jobs.length, name, conclusion: o[job] === 'skip' ? 'skipped' : results[job] ?? 'success', completed_at: new Date().toISOString() });
    return { id, code, log, dir, ...o, summary: readFileSync(sum, 'utf8') };
  };
  return s;
}
export const run = (test) => (name, o, fn = o) => test(name, typeof o === 'object' ? o : {}, async () => { const g = github(), port = await g.listen(); try { await fn(g, (...a) => g.push(port, ...a)); } finally { g.close(); } });
