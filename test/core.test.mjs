import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, fileFilter, keyFor, readConfig, readWorkflow, verdict } from '../src/core.mjs';

const WF = `
jobs:
  twice: {runs-on: x}
  web: {name: "Web (typecheck, build)", needs: twice, if: "\${{ !cancelled() && needs.twice.outputs.web != 'skip' }}", steps: [{run: a}]}
  test: {strategy: {matrix: {os: [a, b]}}, name: "Test - \${{ matrix.os }}", steps: [{run: a}]}
  any: {name: "\${{ matrix.x }}"}
  onmain: {steps: [{run: a, if: "github.event_name == 'push'"}]}
  ship: {name: Deploy site, needs: build}
  soft: {continue-on-error: true}
  build: {steps: [{run: a}]}
  lint: {steps: [{run: a}]}
  after: {needs: [lint], if: always()}
`;
const wf = readWorkflow(WF);
const now = Date.parse('2026-12-20T12:00:00Z'), H = 36e5;
const ok = (o = {}) => ({ runId: 7, event: 'pull_request', sameRepo: true, sameWorkflow: true, finishedAt: now - H, jobs: [{ name: 'Web (typecheck, build)', conclusion: 'success' }], ...o });
const ask = (records, o = {}) => decide({ job: 'web', info: wf.web, key: 'k', records, event: 'push', now, maxAgeMs: 7 * 24 * H, ...o });

test('skips on a real pass, and says which run', () => { const d = ask([ok()]); assert.equal(d.skip, true); assert.equal(d.proof, 7); });
for (const [name, records, o] of [
  ['nothing on record', []],
  ['the run is from a fork', [ok({ sameRepo: false })]],
  ['the workflow was different then', [ok({ sameWorkflow: false })]],
  ['the pass is too old', [ok({ finishedAt: now - 8 * 24 * H })]],
  ['the job is still running', [ok({ jobs: [{ name: 'Web (typecheck, build)', conclusion: null }] })]],
  ['the job was cancelled', [ok({ jobs: [{ name: 'Web (typecheck, build)', conclusion: 'cancelled' }] })]],
  ['the job was itself skipped', [ok({ jobs: [{ name: 'Web (typecheck, build)', conclusion: 'skipped' }] })]],
  ['only another job passed', [ok({ jobs: [{ name: 'lint', conclusion: 'success' }] })]],
  ['it passed once and failed once', [ok(), ok({ runId: 8, jobs: [{ name: 'Web (typecheck, build)', conclusion: 'failure' }] })]],
  ['there is no key', [ok()], { key: null }],
  ['the job is not in the workflow', [ok()], { info: undefined }],
]) test(`runs when ${name}`, () => assert.equal(ask(records, o).skip, false));

test('one red matrix leg means no pass', () => {
  assert.equal(verdict(wf.test.names, [{ name: 'Test - a', conclusion: 'success' }, { name: 'Test - b', conclusion: 'failure' }]), 'failure');
  assert.equal(verdict(wf.test.names, [{ name: 'Test - a', conclusion: 'success' }, { name: 'Test - b', conclusion: 'cancelled' }]), 'unknown');
});
test('jobs it refuses to skip', () => {
  const pass = (name) => [ok({ jobs: [{ name, conclusion: 'success' }] })];
  const go = (id, name = id) => decide({ job: id, info: wf[id], key: 'k', records: pass(name), event: 'push', now, maxAgeMs: 1e12 }).skip;
  assert.equal(go('any'), false);      // can't be told apart by name
  assert.equal(go('ship', 'Deploy site'), false);
  assert.equal(go('soft'), false);
  assert.equal(go('build'), false);    // the deploy waits for it and would be skipped with it
  assert.equal(go('onmain'), false);   // does something else on a push
  assert.equal(go('lint'), true);      // its dependent runs always()
});
const T = (o) => Object.entries(o).map(([path, sha]) => ({ path, sha, mode: '100644' }));
const k = (files, pats = ['**'], extra) => keyFor({ entries: T(files), filter: fileFilter(pats), workflow: 'w', job: 'j', extra }).key;
test('the key follows the files the job reads', () => {
  const a = { 'src/a.ts': '1', 'docs/x.md': '2', '.github/workflows/ci.yml': '3' };
  const f = ['**', '!docs/**'];
  assert.equal(k(a, f), k({ ...a, 'docs/x.md': '9' }, f));
  assert.notEqual(k(a), k({ ...a, 'docs/x.md': '9' }));
  assert.notEqual(k(a, f), k({ ...a, 'src/a.ts': '9' }, f));
  assert.notEqual(k(a, f), k({ ...a, 'src/b.ts': '1' }, f), 'a new file');
  assert.notEqual(k(a, f), k({ ...a, '.github/workflows/ci.yml': '9' }, f), 'the workflow always counts');
  assert.notEqual(k(a, ['src/**']), k({ ...a, '.github/actions/x/action.yml': '9' }, ['src/**']));
  assert.notEqual(k(a, f), k(a, f, 'extra'));
  assert.equal(k(a, ['scr/**']), null, 'a typo matches nothing, so no key');
});
test('config', () => {
  assert.deepEqual(readConfig("rust: ['**', '!docs/**']\nweb:\none: a/**"), { rust: ['**', '!docs/**'], web: ['**'], one: ['a/**'] });
  for (const bad of ['- a', 'a b: [x]', 'a: []', 'a: [1]', 'a: {b: c}']) assert.throws(() => readConfig(bad));
});
