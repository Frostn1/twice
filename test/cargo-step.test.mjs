// The cargo step as GitHub would run it, in a real git checkout, with a stand-in GitHub. The last test hands its config to a real cargo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { run as withGithub, WF } from './stand-in.mjs';

const run = withGithub(test);
const crate = (name, dep = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${dep}`;
const BASE = {
  '.github/workflows/ci.yml': WF, 'Cargo.toml': '[workspace]\nmembers = ["base", "heavy", "alone"]\nresolver = "2"\n',
  'Cargo.lock': 'version = 4\n' + [['alone'], ['base'], ['heavy', 'base']].map(([n, d]) => `\n[[package]]\nname = "${n}"\nversion = "0.1.0"\n${d ? `dependencies = [\n "${d}",\n]\n` : ''}`).join(''),
  'base/Cargo.toml': crate('base'), 'base/src/lib.rs': '#[test] fn base_test() {}\n',
  'heavy/Cargo.toml': crate('heavy', '[dependencies]\nbase = { path = "../base" }\n'), 'heavy/src/lib.rs': 'pub use base as _;\n#[test] fn heavy_test() {}\n',
  'alone/Cargo.toml': crate('alone'), 'alone/src/lib.rs': '#[test] fn alone_test() {}\n',
};
function checkout(files) {
  const dir = mkdtempSync(join(tmpdir(), 'co-')), git = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
  for (const [p, b] of Object.entries({ ...BASE, ...files })) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), b); }
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x'); return dir;
}
/** One run: returns the crates whose tests the step says not to run. */
const step = (g, push) => async (files = {}, o = {}) => {
  const { 'Cargo.toml': _, ...rest } = files, dir = o.dir ?? checkout(files);
  const r = await push(g.commit({ ...BASE, ...rest }), { main: 'dist/cargo.cjs', job: 'rust', ...o, input: { GITHUB_WORKSPACE: dir, ...o.input } });
  const config = readFileSync(join(r.dir, 'env'), 'utf8').match(/^TWICE_CARGO=(.*)$/m)[1], text = readFileSync(config, 'utf8');
  const skip = text ? Object.keys(JSON.parse(readFileSync(JSON.parse(text.match(/runner = (.*)/)[1])[1], 'utf8').match(/const skip = (.*);/)[1])).sort().join(' ') : '';
  return { ...r, skip, config, checkout: dir };
};

run('skips the crates a change cannot reach, and only on a real pass', async (g, push) => {
  const ci = step(g, push);
  assert.equal((await ci()).skip, '');
  assert.equal(g.saved.length, 1, 'one record for the whole run');
  assert.equal((await ci()).skip, 'alone base heavy');
  assert.equal((await ci({ 'heavy/src/lib.rs': '// 2\n' })).skip, 'alone base');
  const broken = { 'base/src/lib.rs': '// broken\n' };
  assert.equal((await ci(broken, { results: { rust: 'failure' } })).skip, 'alone');
  assert.equal((await ci(broken)).skip, 'alone', 'the tests that failed run again');
  assert.equal((await ci({}, { event: 'push' })).skip, 'alone base heavy', 'after the merge');
});
run('a red job counts against the crate its log blames, not the others', async (g, push) => {
  const ci = step(g, push), red = await ci({}, { results: { rust: 'failure' } });
  g.logs[red.id * 10] = 'test alone_test ... FAILED\nerror: test failed, to rerun pass `-p alone --lib`\n';
  assert.equal((await ci()).skip, '', 'nothing passed yet');
  assert.equal((await ci()).skip, 'base heavy', 'alone passed once and failed once');
  g.logs[red.id * 10] = 'the runner went away'; assert.equal((await ci()).skip, '', 'nobody to blame, so it counts against all');
});
run('a crate that was skipped is not proof for the next run', async (g, push) => {
  const ci = step(g, push), first = await ci(); await ci();
  assert.match((await ci()).log, new RegExp(`skip  heavy: .*run ${first.id}`));
});
run('a re-run, a changed checkout, a dry run or a broken GitHub runs every crate', async (g, push) => {
  const ci = step(g, push); await ci();
  assert.equal((await ci({}, { attempt: 2 })).skip, '');
  const dry = await ci({}, { input: { 'INPUT_DRY-RUN': 'true' } }); assert.equal(dry.skip, ''); assert.match(dry.log, /would skip {2}heavy/);
  const dir = checkout({}); writeFileSync(join(dir, 'base/src/lib.rs'), '// patched\n'); assert.equal((await ci({}, { dir })).skip, '');
  for (const broken of [/./, /caches/, /runs\/\d+$/, /jobs$/, /contents/]) { g.broken = broken; const r = await ci(); assert.deepEqual([r.code, r.skip], [0, '']); }
});
run('no Cargo workspace: cargo is left alone', async (g, push) => { const r = await step(g, push)({ 'Cargo.toml': crate('x') }); assert.deepEqual([r.code, r.skip], [0, '']); });

const cargo = spawnSync('cargo', ['--version']).status === 0;
run('a real cargo builds everything and leaves out the tests that passed', { skip: !cargo && 'no cargo here' }, async (g, push) => {
  const ci = step(g, push); await ci();
  const go = (r) => spawnSync('cargo', ['test', '--offline', '--lib', '--workspace', '--config', r.config], { cwd: r.checkout, encoding: 'utf8' });
  const r = await ci({ 'heavy/src/lib.rs': '#[test] fn changed_test() {}\n' }), t = go(r);
  assert.equal(t.status, 0, t.stderr);
  assert.match(t.stdout, /test changed_test \.\.\. ok/); assert.doesNotMatch(t.stdout, /base_test|alone_test/); assert.match(t.stdout, /twice: not running these base tests/);
  assert.equal(go(await ci({ 'heavy/src/lib.rs': '#[test] fn changed_test() { panic!() }\n' })).status, 101, 'a failing test still fails');
  assert.equal(go(await ci({ 'heavy/src/lib.rs': 'fn broken( {\n' })).status, 101, 'so does a broken build');
});
