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

