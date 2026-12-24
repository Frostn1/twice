// Runs the built action as GitHub would, against a stand-in GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { run as withGithub, WF } from './stand-in.mjs';

const run = withGithub(test);
const files = (o = {}) => ({ 'src/a.rs': '1', 'web/a.ts': '1', 'README.md': '1', ...o });

run('a pull request from first push to merge', async (g, push) => {
  const one = await push(g.commit(files()), { results: { web: 'failure' } });
  assert.deepEqual([one.code, one.rust, one.web], [0, 'run', 'run'], one.log);
  assert.equal(g.saved.length, 2, one.log);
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
run("a fork's record is ignored", async (g, push) => {
  const c = g.commit(files()); await push(c, { fork: true, pr: 8 }); assert.equal(g.saved.length, 2);
  assert.equal((await push(c)).rust, 'run'); assert.equal((await push(c)).rust, 'skip', 'our own record does count');
});
run("a fork can't name one of our runs in its record", async (g, push) => {
  const c = g.commit(files()), other = g.commit(files({ 'src/a.rs': 'theirs' })); await push(c);
  g.saved.forEach((r) => (r.ref = 'refs/pull/8/merge')); // the right key and a real, green run of ours, but saved from the fork's pull request
  await push(other, { fork: true, pr: 8 });
  assert.equal((await push(c, { event: 'push' })).rust, 'run');
  // even if the fork moves its pull request onto our own commit
  g.saved.length = 0; await push(c); g.saved.forEach((r) => (r.ref = 'refs/pull/8/merge')); await push(c, { fork: true, pr: 8 });
  g.saved = g.saved.filter((r) => r.key.endsWith(String(Math.min(...g.saved.map((x) => +x.key.split('-').at(-1))))));
  assert.equal((await push(c, { event: 'push' })).rust, 'run');
});
run("a fork's own second run doesn't trust its first", async (g, push) => {
  const c = g.commit(files()); await push(c, { fork: true }); assert.equal((await push(c, { fork: true })).rust, 'run');
});
run('a record only counts for the branch it came from', async (g, push) => {
  const c = g.commit(files()); await push(c, { pr: 7 }); await push(g.commit(files({ 'src/a.rs': '2', 'web/a.ts': '2' })), { pr: 9 });
  g.saved.forEach((r) => (r.ref = 'refs/pull/9/merge'));
  assert.equal((await push(c, { event: 'push' })).rust, 'run');
});
run('main can reuse main, and no room for a record means no skip later', async (g, push) => {
  const c = g.commit(files()); g.full = true; const r = await push(c, { event: 'push' });
  assert.equal(r.code, 0); assert.match(r.log, /could not leave a record/);
  g.full = false; assert.equal((await push(c, { event: 'push' })).rust, 'run'); assert.equal((await push(c, { event: 'push' })).rust, 'skip');
});
run('a branch that edits the workflow cannot vouch for itself', async (g, push) => {
  const good = g.commit(files()), forged = g.commit(files({ '.github/workflows/ci.yml': WF + '# edited' }));
  await push(good); assert.equal((await push(good)).rust, 'skip'); // the real record counts
  g.saved.forEach((r) => (g.runs[r.key.split('-').at(-1)].head_sha = forged)); g.heads[7] = forged; // the same key, uploaded by a run with an edited workflow
  assert.equal((await push(good)).rust, 'run');
});
run('GitHub down, half down, or a huge repository: everything runs, nothing fails', async (g, push) => {
  const c = g.commit(files()); await push(c); assert.equal((await push(c)).rust, 'skip');
  for (const broken of [/./, /caches/, /runs\/\d+$/, /jobs$/, /contents/]) {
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
