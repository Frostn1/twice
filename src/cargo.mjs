// Which files can change the tests of each crate in a Cargo workspace. No network in it: the action and the replay both use this file.
// When something can't be worked out, a crate counts every file in the repository.
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import picomatch from 'picomatch';
import { parse } from 'smol-toml';
import { VERSION } from './core.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const LIB = ['dependencies', 'build-dependencies'], DEV = ['dev-dependencies'];
const tables = (m, which = [...LIB, ...DEV]) => [m, ...Object.values(m.target ?? {})].flatMap((t) => which.map((d) => t[d]).filter(Boolean));
const norm = (p) => { const n = posix.normalize(p).replace(/\/+$/, ''); return n === '.' ? '' : n; };

/** Paths in a source file that climb out with `../`, and whether it climbs out in a way we can't follow. */
export function climbs(text) {
  text = text.replace(/^[ \t]*\/\/.*$/gm, ''); // comments point at files too, but don't read them
  const paths = [...new Set([...text.matchAll(/(?:\.\.(?:\\\\|[\\/]))+[^"'`\s{}()<>|*?,;]*|(?<=["'][\\/]?)(?:\.\.[\\/])*\.\.(?=["'])/g)].map((m) => m[0].replace(/\\+/g, '/')))].filter((p) => p !== '..');
  // the crate's own folder, then up: directly, or through a variable
  const up = String.raw`\s*\.(parent|ancestors|pop)\(`, here = String.raw`CARGO_MANIFEST_DIR"\s*\)(?:\.unwrap\(\)|\.unwrap_or_default\(\)|\?|\)|\.into\(\)|\.to_path_buf\(\)|\s)*`;
  const bound = [...text.matchAll(new RegExp(String.raw`let\s+(?:mut\s+)?(\w+)[^=;]*=[^;]*?${here};`, 'g'))].map((m) => m[1]);
  const lost = /\b(join|push)\(\s*r?"\.\."\s*\)|--show-toplevel|CARGO_WORKSPACE_DIR/.test(text)
    || new RegExp(here + up).test(text) || bound.some((v) => new RegExp(String.raw`\b(?:Path::new\(&?)?${v}\)?${up}`).test(text));
  return { paths, lost };
}

/** The source without its `#[cfg(test)] mod x { }` blocks: those are only built when the crate itself is tested. Leaves a block in when it isn't sure where it ends. */
export function withoutTests(text) {
  return text.replace(/^#\[cfg\((?:test|all\(test,[^\]]*\))\)\]\s*\n(?:#\[[^\n]*\]\s*\n)*(?:pub(?:\([^)]*\))? )?mod \w+ \{\r?\n([\s\S]*?)^\}/gm,
    (all, body) => (/^(?:pub|fn|mod|use|impl|struct|enum|const|static|trait|type|#\[)\b/m.test(body) ? all : ''));
}

/** The crates a red cargo test job blames in its log, or null when it doesn't say. The others in that run neither passed nor failed. */
export function blamed(log) {
  const all = [...log.matchAll(/to rerun pass `-p ([\w-]+)|could not compile `([\w-]+)`/g)].map((m) => m[1] ?? m[2]);
  return all.length ? new Set(all) : null;
}

/** Has this file tests, and does it start one of the crate's own commands? */
const hasTests = (t) => ({ some: /#\[[^\]]*test|\b(proptest|quickcheck|rstest)\b/.test(t), starts: /CARGO_BIN_EXE|cargo_bin/.test(t) });

/** The packages in Cargo.lock a crate is built from, with their exact versions. */
function locked(lock) {
  const by = new Map();
  for (const p of lock.package ?? []) by.set(p.name, [...(by.get(p.name) ?? []), p]);
  /** unused(crate name) gives the workspace crates it lists but never names. */
  return (name, unused) => {
    const start = (by.get(name) ?? []).find((p) => !p.source);
    if (!start) return null;
    const seen = new Set([start]), todo = [start];
    while (todo.length) {
      const from = todo.pop(), no = from.source ? null : unused(from.name);
      for (const d of from.dependencies ?? []) {
        const [n, v, src] = d.split(' ');
        for (const p of by.get(n) ?? []) if ((!v || p.version === v) && (!src || `(${p.source})` === src) && !(no?.has(n) && !p.source) && !seen.has(p)) { seen.add(p); todo.push(p); }
      }
    }
    return [...seen].map((p) => `${p.name} ${p.version} ${p.source ?? ''} ${p.checksum ?? ''}`).sort().join('\n');
  };
}

/**
 * entries: [{path, mode, sha}] of the tree, sorted. read(entry) gives a file's text. body: the job in the workflow file, as text.
 * Returns {crate: key}, or null when this isn't a workspace it understands.
 */
export async function crateKeys({ entries, read, workflow, job, body = '', extra = '', memo = new Map() }) {
  const once = (kind, e, f) => { const k = kind + e.sha; if (!memo.has(k)) memo.set(k, Promise.resolve(read(e)).then(f)); return memo.get(k); };
  const at = new Map(entries.map((e) => [e.path, e]));
  if (!at.has('Cargo.toml') || !at.has('Cargo.lock')) return null;
  const root = parse(await read(at.get('Cargo.toml')));
  if (!root.workspace) return null;

  // every package of the workspace, by folder
  const crates = new Map();
  const add = async (dir) => {
    if (crates.has(dir)) return;
    const e = at.get(dir ? `${dir}/Cargo.toml` : 'Cargo.toml');
    const m = e && (e.path === 'Cargo.toml' ? root : parse(await read(e)));
    if (!m?.package?.name) throw new Error(`no package in ${dir || 'the root folder'}`);
    crates.set(dir, { dir, name: m.package.name, m, needs: new Map(), devNeeds: new Map() });
    for (const [kind, which] of [['needs', LIB], ['devNeeds', DEV]]) for (const t of tables(m, which)) for (const [k, d] of Object.entries(t)) {
      const via = d?.workspace ? root.workspace.dependencies?.[k] : d;
      if (!via?.path) continue;
      const to = norm(posix.join(d.workspace ? '' : dir, via.path));
      if (to.startsWith('..')) throw new Error(`${m.package.name} uses ${via.path}, outside the repository`);
      crates.get(dir)[kind].set(to, { as: via.package || d.package ? k : null, build: t === m['build-dependencies'] || Object.values(m.target ?? {}).some((x) => x['build-dependencies'] === t) || crates.get(dir)[kind].get(to)?.build }); await add(to);
    }
  };
  const out = (root.workspace.exclude ?? []).map(norm), hit = (root.workspace.members ?? []).map((g) => picomatch(norm(g)));
  if (root.package) await add('');
  for (const e of entries) {
    if (!e.path.endsWith('/Cargo.toml')) continue;
    const dir = posix.dirname(e.path);
    if (hit.some((h) => h(dir)) && !out.some((x) => dir === x || dir.startsWith(x + '/'))) await add(dir);
  }
  const members = [...crates.values()], names = new Set(members.map((c) => c.name));
  if (names.size !== members.length) throw new Error('two crates have the same name');

  // what every crate depends on. Cargo builds a shared dependency with the features all crates ask for together, so everyone's dependency lists count
  // Of .github only this workflow and what it can use count: a changed release workflow can't break a test
  const global = new Set(entries.filter((e) => e.path === workflow || /^(Cargo\.toml|rust-toolchain(\.toml)?|\.cargo\/.*|\.github\/actions\/.*)$/.test(e.path)).map((e) => e.path));
  for (const w of body.split(/[\s"'`=:;,()[\]{}\\]+/)) { const p = norm(w || '.'); if (p && at.has(p)) global.add(p); } // a script the job itself runs
  const lists = members.map((c) => JSON.stringify([c.name, c.m.features, tables(c.m)])).sort().join('\n');
  const patched = Object.values(root.patch ?? {}).flatMap((t) => Object.values(t)).filter((p) => p.path).map((p) => norm(p.path));
  const line = (e) => `${e.mode} ${e.sha} ${e.path}`;
  const base = sha(JSON.stringify([VERSION, 'cargo', workflow, job, extra, lists, [...global].sort().map((p) => line(at.get(p))), entries.filter((e) => patched.some((d) => e.path.startsWith(d + '/'))).map(line)]));

  // each crate's own folder, and the files outside it that its sources point at
  const folders = new Set(); for (const e of entries) for (let d = posix.dirname(e.path); d !== '.' && !folders.has(d); d = posix.dirname(d)) folders.add(d);
  for (const c of members) {
    const own = entries.filter((e) => !c.dir || e.path.startsWith(c.dir + '/'));
    // its tests, benches and examples are built for itself only, not for the crates that use it
    const lib = own.filter((e) => !/^(tests|benches|examples)\//.test(e.path.slice(c.dir ? c.dir.length + 1 : 0)));
    c.self = { digest: sha(own.map(line).join('\n')), refs: [], lost: false }; c.lib = { digest: sha(lib.map(line).join('\n')), refs: [], lost: false };
    if (own.some((e) => e.mode === '120000')) c.self.lost = c.lib.lost = true; // a link can lead anywhere
    const testFiles = new Set(), sources = own.filter((e) => e.type !== 'commit' && /(\.rs|\.toml|\.conf\.json)$/.test(e.path));
    for (const e of sources) if (e.path.endsWith('.rs')) for (const name of await once('mods', e, (t) => [...t.matchAll(/^#\[cfg\(test\)\]\s*\n(?:pub(?:\([^)]*\))? )?mod (\w+);/gm)].map((m) => m[1]))) {
      const d = posix.dirname(e.path), b = posix.basename(e.path, '.rs'), in_ = ['mod', 'lib', 'main'].includes(b) ? d : `${d}/${b}`;
      testFiles.add(`${in_}/${name}.rs`).add(`${in_}/${name}/mod.rs`);
    }
    const inLib = new Set(lib), at_ = (e) => e.path.slice(c.dir ? c.dir.length + 1 : 0), rs = sources.filter((e) => e.path.endsWith('.rs'));
    // Commands in src/bin with no tests in them, and no test that starts them, don't matter to the tests
    const bins = rs.filter((e) => at_(e).startsWith('src/bin/')), noisy = await Promise.all(rs.map(async (e) => (await once('tests', e, hasTests))[bins.includes(e) ? 'some' : 'starts']));
    const quiet = new Set(noisy.some(Boolean) ? [] : bins);
    const names = async (list) => { const out = new Set(); for (const e of list) for (const w of await once('words', e, (t) => new Set(t.match(/\b[A-Za-z_]\w*/g)))) out.add(w); return out; };
    c.self.words = await names(rs.filter((e) => !quiet.has(e)));
    c.lib.words = await names(rs.filter((e) => inLib.has(e) && !at_(e).startsWith('src/bin/') && at_(e) !== 'build.rs'));
    for (const e of sources) {
      const put = (to, r) => { if (r.lost) to.lost = true; for (const p of r.paths) to.refs.push([posix.dirname(e.path), p]); };
      // a manifest's paths to other crates are followed as dependencies, the rest of it (`[lib] path`, `build`) as files
      const plain = (t) => { if (!e.path.endsWith('Cargo.toml')) return t; const { dependencies, target, 'dev-dependencies': dev, 'build-dependencies': build, workspace: ws, patch, ...rest } = parse(t); return JSON.stringify(rest); };
      put(c.self, await once('all', e, (t) => climbs(plain(t))));
      if (inLib.has(e) && !testFiles.has(e.path)) put(c.lib, await once('lib', e, (t) => climbs(e.path.endsWith('.rs') ? withoutTests(t) : plain(t))));
    }
  }
  // Rust links a crate only when the source names it, so one that is listed but never named can't change a test
  const split = (c, part, lists) => {
    const used = [], unused = new Set();
    for (const l of lists) for (const [dir, d] of l) { const to = crates.get(dir); if (d.build || part.words.has((d.as ?? to.m.lib?.name ?? to.name).replace(/-/g, '_'))) used.push(to); else unused.add(to.name); }
    for (const u of used) unused.delete(u.name);
    return { used, unused };
  };
  for (const c of members) { Object.assign(c.self, split(c, c.self, [c.needs, c.devNeeds])); Object.assign(c.lib, split(c, c.lib, [c.needs])); }
  const byName = new Map(members.map((c) => [c.name, c]));
  const lockOf = locked(parse(await read(at.get('Cargo.lock')))), all = sha(entries.map(line).join('\n'));
  const keys = {}, why = {};
  for (const c of members) {
    const used = new Set(c.self.used);
    for (const u of used) for (const d of u.lib.used) used.add(d);
    const parts = [[c, c.self], ...[...used].filter((u) => u !== c).map((u) => [u, u.lib])];
    const outside = new Map(), done = new Set();
    const blind = parts.find(([, p]) => p.lost);
    let lost = blind ? `${blind[0].name} looks for files in a way that can't be followed` : null;
    const follow = async (from, p, bases) => {
      for (const b of bases) {
        const to = norm(posix.join(b, p));
        if (to.startsWith('..') || done.has(to)) continue;
        done.add(to);
        if (!to) { lost ??= `${from} points at the whole repository`; continue; }
        if (at.has(to)) {
          outside.set(to, at.get(to));
          if (to.endsWith('.rs')) for (const q of (await once('all', at.get(to), climbs)).paths) await follow(to, q, [posix.dirname(to)]);
        } else if (folders.has(to)) for (const e of entries) if (e.path.startsWith(to + '/')) outside.set(e.path, e);
      }
    };
    for (const [u, part] of parts) for (const [dir, p] of part.refs) await follow(u.name, p, [dir, u.dir, c.dir]);
    const lock = lockOf(c.name, (n) => (n === c.name ? c.self : byName.get(n)?.lib)?.unused);
    if (!lock) lost ??= 'it is not in Cargo.lock';
    keys[c.name] = sha(JSON.stringify([base, c.name, lock, lost ? all : [parts.map(([, p]) => p.digest).sort(), [...outside.values()].map(line).sort()]])).slice(0, 16);
    why[c.name] = { uses: parts.slice(1).map(([u]) => u.name).sort(), outside: [...outside.keys()].sort(), lost };
  }
  return { keys, why };
}
