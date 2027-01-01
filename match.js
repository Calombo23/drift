// Plays engines against each other, and uses that to tune numbers.
'use strict';
const fs = require('fs'), { spawn } = require('child_process');

// ------------------------------------------------------------ referee: simple, slow, independent of the engine
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const STEPS = { n: [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]], b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] };
STEPS.q = STEPS.k = [...STEPS.b, ...STEPS.r];
const name = s => 'abcdefgh'[s & 7] + ((s >> 3) + 1), white = p => p < 'a';
class Game {
  constructor(fen = START) {
    const [b, t, c, e, h] = fen.split(' ');
    this.at = Array(64).fill(''); this.fen = fen; this.moves = []; this.turn = t === 'w'; this.castle = c; this.ep = e === '-' ? -1 : 'abcdefgh'.indexOf(e[0]) + 8 * (e[1] - 1); this.half = +h || 0;
    b.split('/').forEach((row, i) => { let s = 56 - 8 * i; for (const x of row) if (x > '0' && x < '9') s += +x; else this.at[s++] = x; });
    this.known = null; this.seen = new Map(); this.see();
  }
  key() { const e = this.ep >= 0 && this.legal().some(m => m.ep) ? this.ep : ''; return this.at.map(x => x || '.').join('') + this.turn + this.castle + e; }
  see() { const k = this.key(), n = (this.seen.get(k) || 0) + 1; this.seen.set(k, n); this.times = n; }
  attacked(s, by) {
    const { at } = this, x = s & 7, y = s >> 3, is = (dx, dy, p) => x + dx >= 0 && x + dx < 8 && y + dy >= 0 && y + dy < 8 && at[s + dx + 8 * dy] === p;
    const P = by ? c => c.toUpperCase() : c => c, d = by ? -1 : 1;
    if (is(1, d, P('p')) || is(-1, d, P('p')) || STEPS.n.some(([a, b]) => is(a, b, P('n'))) || STEPS.q.some(([a, b]) => is(a, b, P('k')))) return true;
    for (const t of 'br') for (const [a, b] of STEPS[t]) for (let i = 1; ; i++) {
      const u = x + a * i, v = y + b * i;
      if (u < 0 || u > 7 || v < 0 || v > 7) break;
      const p = at[u + 8 * v];
      if (p) { if (p === P(t) || p === P('q')) return true; break; }
    }
    return false;
  }
  king(side) { return this.at.indexOf(side ? 'K' : 'k'); }
  check() { return this.attacked(this.king(this.turn), !this.turn); }
  legal() { return this.known ??= this.find(); } // the same until a move is played
  find() {
    const { at, turn } = this, out = [], add = (from, to, more) => {
      const saved = [at[from], at[to]], v = more?.ep ? to + (turn ? -8 : 8) : -1, cap = v >= 0 ? at[v] : '';
      at[to] = at[from]; at[from] = ''; if (v >= 0) at[v] = '';
      if (!this.attacked(this.king(turn), !turn)) out.push({ from, to, ...more });
      [at[from], at[to]] = saved; if (v >= 0) at[v] = cap;
    };
    for (let s = 0; s < 64; s++) {
      const p = at[s]; if (!p || white(p) !== turn) continue;
      const t = p.toLowerCase(), x = s & 7, y = s >> 3;
      if (t === 'p') {
        const d = turn ? 8 : -8, go = (to, m) => { if (to > 55 || to < 8) for (const pr of 'qrbn') add(s, to, { pr }); else add(s, to, m); };
        if (!at[s + d]) { go(s + d); if (y === (turn ? 1 : 6) && !at[s + 2 * d]) add(s, s + 2 * d, { two: true }); }
        for (const dx of [-1, 1]) if (x + dx >= 0 && x + dx < 8) { const to = s + d + dx; if (at[to] && white(at[to]) !== turn) go(to); else if (to === this.ep && !at[to]) add(s, to, { ep: true }); }
        continue;
      }
      for (const [a, b] of STEPS[t]) for (let i = 1; ; i++) {
        const u = x + a * i, v = y + b * i; if (u < 0 || u > 7 || v < 0 || v > 7) break;
        const to = u + 8 * v; if (at[to] && white(at[to]) === turn) break;
        add(s, to); if (at[to] || 'nk'.includes(t)) break;
      }
      if (t === 'k' && !this.attacked(s, !turn)) {
        const free = q => !at[q] && !this.attacked(q, !turn);
        if (this.castle.includes(turn ? 'K' : 'k') && free(s + 1) && free(s + 2)) add(s, s + 2, { rook: [s + 3, s + 1] });
        if (this.castle.includes(turn ? 'Q' : 'q') && free(s - 1) && free(s - 2) && !at[s - 3]) add(s, s - 2, { rook: [s - 4, s - 1] });
      }
    }
    return out;
  }
  play(m) {
    const { at } = this, p = at[m.from];
    this.known = null;
    this.half = p.toLowerCase() === 'p' || at[m.to] ? 0 : this.half + 1;
    at[m.to] = m.pr ? (this.turn ? m.pr.toUpperCase() : m.pr) : p; at[m.from] = '';
    if (m.ep) at[m.to + (this.turn ? -8 : 8)] = '';
    if (m.rook) { at[m.rook[1]] = at[m.rook[0]]; at[m.rook[0]] = ''; }
    const lose = { 0: 'Q', 7: 'K', 56: 'q', 63: 'k', 4: 'KQ', 60: 'kq' };
    for (const s of [m.from, m.to]) for (const c of lose[s] || '') this.castle = this.castle.replace(c, '');
    this.ep = m.two ? (m.from + m.to) / 2 : -1; this.turn = !this.turn;
    this.moves.push(name(m.from) + name(m.to) + (m.pr || '')); this.see();
  }
  // 1 White won, 0 Black won, 0.5 draw, null still going
  result() {
    if (!this.legal().length) return this.check() ? (this.turn ? 0 : 1) : 0.5;
    const left = this.at.filter(p => p && !'kK'.includes(p));
    return this.half >= 100 || this.times >= 3 || !left.length || (left.length === 1 && 'nNbB'.includes(left[0])) ? 0.5 : null;
  }
}

// ------------------------------------------------------------ talking to engines
class EngineError extends Error {} // the engine's fault, not ours
class Engine {
  constructor(exe, env = {}) {
    const [file, ...args] = fs.existsSync(exe) || fs.existsSync(exe + '.exe') ? [exe] : exe.split(' '); // a path may have spaces
    this.p = spawn(file, args, { env: { ...process.env, ...env }, extra: env, stdio: ['pipe', 'pipe', 'ignore'] });
    this.name = exe; this.buf = ''; this.wait = null;
    this.p.stdin.on('error', () => {}); this.p.on('error', e => this.dead(e.message)); this.p.on('exit', c => this.dead(`stopped (code ${c})`));
    this.p.stdout.on('data', d => { this.buf += d; let i; while ((i = this.buf.indexOf('\n')) >= 0) { const l = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1); this.wait?.(l); } });
  }
  dead(why) { this.gone = why; this.fail?.(new EngineError(`${this.name} ${why}`)); }
  until(send, done) {
    return new Promise((ok, no) => {
      if (this.gone) return no(new EngineError(`${this.name} ${this.gone}`));
      const t = setTimeout(() => no(new EngineError(`${this.name} didn't answer "${send}"`)), 60000), end = () => { clearTimeout(t); this.wait = this.fail = null; };
      this.wait = l => { const r = done(l); if (r !== undefined) { end(); ok(r); } }; this.fail = e => { end(); no(e); };
      this.p.stdin.write(send + '\n');
    });
  }
  hello() { return this.until('uci', l => l === 'uciok' || undefined); }
  fresh() { this.p.stdin.write('ucinewgame\n'); return this.until('isready', l => l === 'readyok' || undefined); }
  think(g, limit) {
    let score = 0;
    this.p.stdin.write(`position fen ${g.fen}${g.moves.length ? ' moves ' + g.moves.join(' ') : ''}\n`);
    return this.until('go ' + limit, l => {
      const s = / score (cp|mate) (-?\d+)/.exec(l); if (s) score = s[1] === 'cp' ? +s[2] : +s[2] > 0 ? 30000 : -30000;
      if (l.startsWith('bestmove')) return { move: l.split(' ')[1], score };
    });
  }
  quit() { this.p.stdin.write('quit\n'); const p = this.p; setTimeout(() => p.kill(), 500).unref(); }
}

const random = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// A balanced random start, so games differ
async function opening(engine, rnd) {
  for (;;) {
    const g = new Game();
    for (let i = 0; i < 8 && g.result() === null; i++) { const l = g.legal(); g.play(l[Math.floor(rnd() * l.length)]); }
    if (g.result() !== null) continue;
    if (Math.abs((await engine.think(g, 'depth 6')).score) <= 100) return g.moves;
  }
}
async function playGame(moves, w, b, limit) { // returns White's score
  const g = new Game();
  for (const m of moves) g.play(g.legal().find(x => name(x.from) + name(x.to) + (x.pr || '') === m));
  await w.fresh(); await b.fresh();
  let sure = 0, dull = 0;
  for (;;) {
    const r = g.result(); if (r !== null) return r;
    if (g.moves.length > 400) return 0.5;
    const e = g.turn ? w : b, a = await e.think(g, limit), m = g.legal().find(x => name(x.from) + name(x.to) + (x.pr || '') === a.move);
    if (!m) throw new EngineError(`${e.name} played an illegal move: ${a.move} after ${g.moves.join(' ')}`);
    // Both agree for several moves in a row that it is won, or level late on: stop there
    const s = g.turn ? a.score : -a.score;
    sure = s >= 700 ? Math.max(sure, 0) + 1 : s <= -700 ? Math.min(sure, 0) - 1 : 0;
    dull = g.moves.length > 80 && Math.abs(s) <= 8 ? dull + 1 : 0;
    if (Math.abs(sure) >= 6) return sure > 0 ? 1 : 0;
    if (dull >= 12) return 0.5;
    g.play(m);
  }
}
async function pair(a, b, rnd, limit) { // each side once; returns A's two results
  const o = await opening(a, rnd);
  return [await playGame(o, a, b, limit), 1 - await playGame(o, b, a, limit)];
}
const limitOf = o => o.ms ? `movetime ${o.ms}` : `nodes ${o.nodes || 5000}`;

// ------------------------------------------------------------ is it luck?
const elo = s => s <= 0 ? -Infinity : s >= 1 ? Infinity : -400 * Math.log10(1 / s - 1), expect = e => 1 / (1 + 10 ** (-e / 400));
const phi = x => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - d : d; };
class Stats { // counts pairs, not games: two games from one opening are not independent
  constructor() { this.n = 0; this.s = 0; this.q = 0; this.w = this.d = this.l = 0; }
  add(r) { const x = (r[0] + r[1]) / 2; this.n++; this.s += x; this.q += x * x; for (const g of r) g === 1 ? this.w++ : g === 0 ? this.l++ : this.d++; }
  get mean() { return this.s / this.n; }
  get err() { return Math.sqrt(Math.max(this.q / this.n - this.mean ** 2, 1e-4) / this.n); }
  get better() { return phi((this.mean - 0.5) / this.err); }
  // Weighs "at least 5 Elo better" against "no better"; +-2.94 means 95% sure
  get llr() { const a = expect(0), b = expect(5); return this.n < 100 ? 0 : (b - a) * (2 * this.mean - a - b) / (2 * this.err ** 2); }
  toString() {
    const f = x => (x > 0 ? '+' : '') + (Number.isFinite(x) ? x.toFixed(0) : x > 0 ? 'lots' : 'lots, worse'), m = this.mean, e = 1.96 * this.err;
    return `${this.w + this.d + this.l} games: ${this.w} won, ${this.d} drawn, ${this.l} lost (${(m * 100).toFixed(1)}%). Elo ${f(elo(m))}, likely between ${f(elo(Math.max(m - e, 0)))} and ${f(elo(Math.min(m + e, 1)))}`;
  }
}
async function match(A, B, o, envA, envB, log = console.log) {
  const st = new Stats(), games = +(o.games || 400), limit = limitOf(o), seed = +(o.seed || 1);
  let next = 0, verdict = '', shown = 0;
  const worker = async () => {
    const a = new Engine(A, envA), b = new Engine(B, envB);
    try {
      await a.hello(); await b.hello();
      while (next < games / 2 && !verdict) {
        st.add(await pair(a, b, random(seed * 100003 + next++), limit));
        if (st.n % 50 === 0 && st.n > shown) { shown = st.n; log('  ' + st); }
        if (!o.all && st.llr >= 2.94) verdict = 'A is better. This is very unlikely to be luck.';
        if (!o.all && st.llr <= -2.94) verdict = 'A is not better by 5 Elo or more.';
      }
    } finally { a.quit(); b.quit(); }
  };
  await Promise.all(Array.from({ length: +(o.threads || 1) }, worker));
  log(String(st));
  log(verdict || `Not settled. The chance that A is better at all is about ${Math.round(st.better * 100)}%. More --games would tell.`);
  return st;
}

// ------------------------------------------------------------ tuning (SPSA)
// Nudges every number at random, one way for A and the other for B, plays a pair, and leans towards the winner.
async function tune(exe, T, o) {
  const minutes = +(o.minutes || 10), limit = limitOf(o), t0 = Date.now(), v = T.map(t => t.v), base = v.join(','), rnd = random(+(o.seed || 7));
  const step = T.map(t => Math.max((t.hi - t.lo) / 20, 1)), clip = (x, t) => Math.min(t.hi, Math.max(t.lo, x)), gain = +(process.env.DRIFT_GAIN || 0.03);
  let pairs = 0, shown = 0;
  console.log(`Tuning ${T.length} numbers for ${minutes} minutes`);
  const worker = async () => {
    for (;;) {
      const f = Math.max((Date.now() - t0) / 60000 / minutes, 0.01); if (f >= 1) return;
      const c = step.map(s => s * f ** -0.101), way = T.map(() => rnd() < 0.5 ? -1 : 1), near = x => Math.floor(x + rnd());
      const side = k => T.map((t, i) => clip(near(v[i] + k * way[i] * c[i]), t)).join(',');
      const a = new Engine(exe, { DRIFT_TUNE: side(1) }), b = new Engine(exe, { DRIFT_TUNE: side(-1) });
      try {
        await a.hello(); await b.hello();
        const r = await pair(a, b, rnd, limit), y = r[0] + r[1] - 1, g = gain * (1.1 / (0.1 + f)) ** 0.602;
        T.forEach((t, i) => { v[i] = clip(v[i] + g * c[i] * y * way[i], t); });
      } finally { a.quit(); b.quit(); }
      if (++pairs % 500 === 0) console.log(`  ${pairs * 2} games: ${v.map(x => x.toFixed(1)).join(', ')}`);
    }
  };
  await Promise.all(Array.from({ length: +(o.threads || 1) }, worker));
  const best = v.map(Math.round);
  console.log(`${pairs * 2} games played`);
  T.forEach((t, i) => console.log(`  ${t.line.file}:${t.line.n}  ${t.v} -> ${best[i]}`));
  if (best.join(',') === base) return console.log('Nothing changed.');
  console.log('Checking the new numbers (A) against the old ones (B):');
  const st = await match(exe, exe, { ...o, games: o.games || 1000, seed: 99 }, { DRIFT_TUNE: best.join(',') }, { DRIFT_TUNE: base });
  if (!o.write) return console.log('Nothing was written. Add --write to put better numbers in your file.');
  if (st.better < 0.9) return console.log('Not clearly better, so your file is unchanged.');
  for (const full of new Set(T.map(t => t.full))) {
    let s = fs.readFileSync(full, 'utf8');
    T.map((t, i) => ({ ...t, best: best[i] })).filter(t => t.full === full).sort((a, b) => b.at - a.at)
      .forEach(t => { s = s.slice(0, t.at) + s.slice(t.at).replace(/^-?[\d_]+/, String(t.best)); });
    fs.writeFileSync(full, s);
  }
  console.log('Written to your file.');
}
module.exports = { match, tune, Game, Stats };
