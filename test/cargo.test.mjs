import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { climbs, crateKeys, withoutTests } from '../src/cargo.mjs';

const sha = (s) => createHash('sha1').update(s).digest('hex');
const crate = (name, rest = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\n${rest}`;
const lock = (engine = '1.0.0') => `[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = ["core", "ui"]\n[[package]]\nname = "core"\nversion = "0.1.0"\ndependencies = ["engine"]\n[[package]]\nname = "heavy"\nversion = "0.1.0"\ndependencies = ["core"]\n[[package]]\nname = "alone"\nversion = "0.1.0"\n[[package]]\nname = "engine"\nversion = "${engine}"\nsource = "registry+x"\n[[package]]\nname = "ui"\nversion = "2.0.0"\nsource = "registry+x"\n`;
const BASE = {
  'Cargo.toml': '[workspace]\nmembers = ["crates/*", "app"]\nexclude = ["crates/skipme"]\n[workspace.dependencies]\ncore = { path = "crates/core" }\n',
  'Cargo.lock': lock(),
  'app/Cargo.toml': crate('app', '[dependencies]\ncore = { workspace = true }\nui = "2"\n'), 'app/src/main.rs': 'fn main() { core::a() }',
  'crates/core/Cargo.toml': crate('core', '[dependencies]\nengine = "1"\n'), 'crates/core/src/lib.rs': 'pub fn a() {}', 'crates/core/tests/all.rs': '#[test] fn t() {}',
  'crates/heavy/Cargo.toml': crate('heavy', "[target.'cfg(windows)'.dependencies]\ncore = { path = \"../core\" }\n"), 'crates/heavy/src/lib.rs': 'use core::a; const S: &str = include_str!("../../../schema/a.json");',
  'crates/alone/Cargo.toml': crate('alone'), 'crates/alone/src/lib.rs': '',
  'crates/skipme/Cargo.toml': crate('skipme'),
  'schema/a.json': '{}', 'docs/x.md': 'x', 'web/a.ts': '1', 'scripts/setup.sh': 'echo',
};
const keys = async (o = {}, body = '', link) => {
  const files = { ...BASE, ...o }, entries = Object.entries(files).filter(([, b]) => b !== null).map(([path, b]) => ({ path, mode: path === link ? '120000' : '100644', type: 'blob', sha: sha(b) })).sort((a, b) => (a.path < b.path ? -1 : 1));
  return crateKeys({ entries, read: async (e) => files[e.path], workflow: 'w', job: 'rust', body });
};
const base = (await keys()).keys;
const changed = async (o, body) => { const now = (await keys(o, body)).keys; return Object.keys(now).filter((n) => now[n] !== base[n]).sort().join(' '); };

test('finds the workspace crates', () => assert.deepEqual(Object.keys(base).sort(), ['alone', 'app', 'core', 'heavy']));
for (const [name, files, want] of [
  ["a crate's own change reaches it and what uses it", { 'crates/core/src/lib.rs': 'pub fn a() { }' }, 'app core heavy'],
  ['a crate nobody uses', { 'crates/alone/src/lib.rs': '//' }, 'alone'],
  ["a crate's own tests are its own business", { 'crates/core/tests/all.rs': '//' }, 'core'],
  ['a new file in a crate', { 'crates/heavy/data/new.bin': '1' }, 'heavy'],
  ['docs, website and an excluded crate reach nobody', { 'docs/x.md': 'y', 'web/a.ts': '2', 'crates/skipme/src/lib.rs': '1' }, ''],
  ['a file outside that a crate includes', { 'schema/a.json': '[]' }, 'heavy'],
  ['a new version of a package reaches whoever is built from it', { 'Cargo.lock': lock('1.0.1') }, 'app core heavy'],
  ['the root manifest reaches everyone', { 'Cargo.toml': BASE['Cargo.toml'] + '[profile.dev]\nopt-level = 1\n' }, 'alone app core heavy'],
  ['a changed dependency list reaches everyone, because cargo merges features', { 'app/Cargo.toml': crate('app', '[dependencies]\ncore = { workspace = true, features = ["x"] }\nui = "2"\n') }, 'alone app core heavy'],
  ['the toolchain reaches everyone', { 'rust-toolchain.toml': 'x' }, 'alone app core heavy'],
  ['this workflow and local actions reach everyone', { 'w': 'x', '.github/actions/a/action.yml': 'x' }, 'alone app core heavy'],
  ['another workflow reaches nobody', { '.github/workflows/release.yml': 'x' }, ''],
]) test(name, async () => assert.equal(await changed(files), want));

test('a crate that is listed but never named by the tests reaches nobody', async () => {
  const bin = { 'crates/heavy/src/lib.rs': '', 'crates/heavy/src/bin/tool.rs': 'use core::a; fn main() {}' }, core = { 'crates/core/src/lib.rs': 'pub fn a() { 1; }', 'Cargo.lock': lock('1.0.1') };
  const same = async (o) => (await keys(o)).keys.heavy === (await keys({ ...o, ...core })).keys.heavy;
  assert.equal(await same(bin), true, 'only a command without tests uses it');
  assert.equal(await same({ ...bin, 'crates/heavy/src/bin/tool.rs': 'use core::a; fn main() {}\n#[test] fn t() {}' }), false, 'the command has a test');
  assert.equal(await same({ ...bin, 'crates/heavy/tests/run.rs': '#[test] fn t() { Command::new(env!("CARGO_BIN_EXE_tool")); }' }), false, 'a test starts the command');
  assert.equal(await same({ ...bin, 'crates/heavy/src/lib.rs': 'pub use core::*;' }), false);
  assert.equal(await same({ ...bin, 'crates/heavy/Cargo.toml': crate('heavy', '[build-dependencies]\ncore = { path = "../core" }\n') }), false, 'its build script may use it');
  const renamed = crate('heavy', '[dependencies]\nother = { package = "core", path = "../core" }\n');
  assert.equal(await same({ ...bin, 'crates/heavy/Cargo.toml': renamed, 'crates/heavy/src/lib.rs': 'use other::a;' }), false, 'under another name');
});
test('a script the job runs reaches everyone', async () => {
  const body = '{"steps":[{"run":"bash ./scripts/setup.sh && cargo test"}]}';
  const a = (await keys({}, body)).keys, b = (await keys({ 'scripts/setup.sh': 'echo 2' }, body)).keys;
  assert.ok(Object.keys(a).every((n) => a[n] !== b[n]));
});
test("a crate that looks around in a way that can't be followed counts every file, and so do its users", async () => {
  for (const src of ['fn r() { let d = Path::new(env!("CARGO_MANIFEST_DIR")); d.parent().unwrap(); }', 'fn r() { Path::new(env!("CARGO_MANIFEST_DIR")).parent(); }', 'fn r() { p.join("..") }', 'const R: &str = "../..";']) {
    const o = { 'crates/core/src/lib.rs': src }, a = (await keys(o)).keys, b = (await keys({ ...o, 'docs/x.md': 'y' })).keys;
    assert.deepEqual(Object.keys(a).filter((n) => a[n] !== b[n]).sort(), ['app', 'core', 'heavy'], src);
  }
});
test('the same in its test module counts for itself only', async () => {
  const o = { 'crates/core/src/lib.rs': 'pub fn a() {}\n#[cfg(test)]\nmod tests {\n    fn r() { p.join("..") }\n}\n' }, a = (await keys(o)).keys, b = (await keys({ ...o, 'docs/x.md': 'y' })).keys;
  assert.deepEqual(Object.keys(a).filter((n) => a[n] !== b[n]), ['core']);
});
test('a symlink in a crate can lead anywhere, so every file counts', async () => {
  const o = { 'crates/alone/data': '../../web' }, a = (await keys(o, '', 'crates/alone/data')).keys, b = (await keys({ ...o, 'web/a.ts': '2' }, '', 'crates/alone/data')).keys;
  assert.deepEqual(Object.keys(a).filter((n) => a[n] !== b[n]), ['alone']);
});
test('a path in a comment is not a file it reads', () => assert.deepEqual(climbs('/// see [x](../../../docs/x.md)\nfn a() {}').paths, []));
test('a file next to the manifest is not a climb', () => assert.equal(climbs('let f = Path::new(env!("CARGO_MANIFEST_DIR")).join("a/b"); f.parent()').lost, false));
test('keeps a test module when its end is unclear', () => {
  assert.equal(withoutTests('#[cfg(test)]\nmod t {\n  x\n  }\npub fn real() {}\nfn b() {\n}\n').includes('real'), true);
  assert.equal(withoutTests('#[cfg(test)]\nmod t {\n  x\n}\npub fn real() {}\n').includes('mod t'), false);
});
test('no workspace, or one it cannot read, is no answer', async () => {
  assert.equal(await keys({ 'Cargo.lock': null }), null);
  await assert.rejects(keys({ 'app/Cargo.toml': crate('app', '[dependencies]\nx = { path = "../../elsewhere" }\n') }));
});
