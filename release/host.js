// The few parts of Node.js that Drift uses, built on the functions in host.c
'use strict';
const WIN = host.windows, SEP = WIN ? '\\' : '/';
const slashes = p => WIN ? p.replace(/\//g, '\\') : p;
const path = {
  sep: SEP,
  basename(p, ext = '') { const b = slashes(String(p)).replace(WIN ? /\\+$/ : /\/+$/, '').split(SEP).pop(); return ext && b !== ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; },
  dirname(p) { p = slashes(p); const i = p.lastIndexOf(SEP); return i < 0 ? '.' : WIN && /^[A-Za-z]:$/.test(p.slice(0, i)) ? p.slice(0, i + 1) : p.slice(0, i) || SEP; },
  isAbsolute: p => WIN ? /^([A-Za-z]:[\\/]|[\\/])/.test(p) : p.startsWith('/'),
  normalize(p) {
    p = slashes(p); let root = WIN ? /^(\\\\[^\\]+\\[^\\]+\\?|[A-Za-z]:\\|\\)?/.exec(p)[0] : /^\/?/.exec(p)[0]; const out = [];
    for (const x of p.slice(root.length).split(SEP)) if (x === '..' && out.length && out.at(-1) !== '..') out.pop(); else if (x === '..' ? !root : x && x !== '.') out.push(x);
    if (root.length > 3 && !root.endsWith(SEP)) root += SEP;
    return root + out.join(SEP) || '.';
  },
  join: (...l) => path.normalize(l.filter(Boolean).join(SEP)),
  resolve(...l) {
    let r = '';
    for (const p of [host.cwd(), ...l]) if (p) r = WIN && /^[\\/](?![\\/])/.test(p) ? r.slice(0, 2) + p : path.isAbsolute(p) ? p : r + SEP + p;
    return path.normalize(r);
  },
};
// Raw bytes, as far as putting network files into a program needs them
class Buffer extends Uint8Array {
  static alloc(n) { return new Buffer(n); }
  static concat(l) { const r = new Buffer(l.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of l) { r.set(x, i); i += x.length; } return r; }
  readBigUInt64LE(i) { return new DataView(this.buffer, this.byteOffset).getBigUint64(i, true); }
}
const missing = f => Object.assign(new Error(`Can't read ${f}`), { code: 'ENOENT' });
const fs = {
  existsSync: p => host.kind(p) > 0,
  readFileSync(p, how) { const r = host.read(p, !!how); if (r === null) throw missing(p); return how ? r.replace(/^\uFEFF/, '') : new Buffer(r); },
  writeFileSync(p, s) { if (!host.write(p, s)) throw new Error(`Can't write ${p}`); },
  mkdtempSync(p) { for (let i = 0; i < 100; i++) { const d = p + Math.random().toString(36).slice(2, 8).padEnd(6, 'x'); if (host.mkdir(d)) return d; } throw new Error(`Can't make a folder at ${p}`); },
  rmSync: p => host.sweep(p),
};
const os = { tmpdir: () => (WIN ? host.env('TEMP') || host.env('TMP') || 'C:\\Windows\\Temp' : host.env('TMPDIR') || '/tmp').replace(/(.)[\\/]$/, '$1') };
const process = { platform: WIN ? 'win32' : 'linux', arch: host.arch, argv: ['drift', 'drift', ...host.args], env: new Proxy({}, { get: (_, k) => host.env(k) }), exit: c => host.exit(c ?? 0) };
const show = l => l.map(x => x instanceof Error ? x.stack || String(x) : String(x)).join(' ') + '\n';
const console = { log: (...l) => host.print(show(l), false), error: (...l) => host.print(show(l), true) };

// ---- time
let timers = [], running = new Map();
const setTimeout = (f, ms) => { const t = { at: host.ms() + ms, f, keep: true, unref() { t.keep = false; return t; } }; timers.push(t); return t; };
const clearTimeout = t => { timers = timers.filter(x => x !== t); };

// ---- programs
const child_process = {
  spawnSync(exe, args = [], o = {}) {
    const way = o.stdio === 'inherit' ? ['inherit', 'inherit', 'inherit'] : o.stdio ?? ['pipe', 'pipe', 'pipe'], k = x => ({ ignore: 0, pipe: 1, inherit: 2 })[x];
    const r = host.run([exe, ...args], k(way[1]), k(way[2]));
    return r ? { status: r[0], stdout: r[1], stderr: r[2] } : { error: new Error(`Can't start ${exe}`), status: null, stdout: '', stderr: '' };
  },
  spawn(exe, args = [], o = {}) {
    const on = {}, hear = {}, old = {};
    // A program started now gets a copy of our settings, so change them just for that moment
    for (const [k, v] of Object.entries(o.extra ?? {})) { old[k] = host.env(k) ?? ''; host.env(k, v); }
    const id = host.start([exe, ...args]);
    for (const k in old) host.env(k, old[k]);
    const p = { stdin: { on() {}, write: s => { if (running.has(id)) host.send(id, s); } }, stdout: { on: (w, f) => { hear[w] = f; } }, on: (w, f) => { on[w] = f; }, kill: () => { if (running.has(id)) host.kill(id); } };
    if (id < 0) setTimeout(() => on.error?.(new Error("can't be started")), 0);
    else running.set(id, { text: s => hear.data?.(s), end: c => on.exit?.(c) });
    return p;
  },
};
globalThis.turn = () => { // one round of waiting: true while there is still something to wait for
  const keep = timers.some(t => t.keep), now = host.ms(), next = Math.min(...timers.map(t => t.at));
  if (!keep && !running.size) return false;
  for (const [id, text, code] of host.wait(next === Infinity ? -1 : Math.max(next - now, 0))) {
    const r = running.get(id);
    if (text !== null) r?.text(text); else { running.delete(id); host.done(id); r?.end(code); }
  }
  const late = host.ms(), due = timers.filter(t => t.at <= late);
  timers = timers.filter(t => t.at > late);
  for (const t of due) t.f();
  return true;
};

// The gcc that comes with the Windows download goes first
{ const kit = path.join(path.dirname(host.self()), 'gcc', 'bin'); if (host.kind(kit) === 2) host.env('PATH', kit + (WIN ? ';' : ':') + (host.env('PATH') ?? '')); }

const MODULES = {}, READY = { fs: fs, path: path, os: os, child_process: child_process };
const load_module = name => {
  if (READY[name]) return READY[name];
  const f = MODULES[name]; if (!f) throw new Error(`This download doesn't have ${name}`);
  const m = { exports: {} }; f(m, n => load_module(n.replace('./', '')), '.'); return READY[name] = m.exports;
};
