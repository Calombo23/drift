// Turns the simple C that driftc writes into WebAssembly, with no other tools. Runs in a browser or in Node.
// C text -> tokens -> typed tree -> bytes
const CWasm = (() => {
  'use strict';
  class CError extends Error {}
  const bad = m => { throw new CError(m); };

  // ---------------------------------------------------------- types
  const int = (bits, signed, name) => ({ k: 'i', bits, signed, size: bits / 8, align: bits / 8, name });
  const I8 = int(8, true), I16 = int(16, true), I32 = int(32, true), I64 = int(64, true), U8 = int(8, false), U16 = int(16, false), U32 = int(32, false), U64 = int(64, false);
  const F32 = { k: 'f', bits: 32, size: 4, align: 4 }, F64 = { k: 'f', bits: 64, size: 8, align: 8 };
  const BOOL = { ...U8, bool: true }, VOID = { k: 'v', size: 0, align: 1 };
  const ptr = to => ({ k: 'p', to, size: 4, align: 4 }), arr = (of, n) => ({ k: 'a', of, n, size: of.size * n, align: of.align }), TEXT = ptr(I8);
  const wide = t => t.k === 'i' && t.bits === 64, VT = t => t.k === 'f' ? (t.bits === 64 ? 0x7c : 0x7d) : wide(t) ? 0x7e : 0x7f, inMem = t => t.k === 'a' || t.k === 's';
  const promote = t => t.k === 'i' && t.bits < 32 ? I32 : t;
  const usual = (a, b) => { a = promote(a); b = promote(b); if (a.k === 'f' || b.k === 'f') return a === F64 || b === F64 ? F64 : F32; if (a.k !== 'i') return a; if (b.k !== 'i') return b; if (a.bits !== b.bits) return a.bits > b.bits ? a : b; return a.signed ? b : a; };
  const same = (a, b) => a === b || (a.k === 'i' && b.k === 'i' && a.bits === b.bits && a.signed === b.signed && !a.bool === !b.bool);

  // ---------------------------------------------------------- tokens
  function lex(src) {
    const T = [], re = /\s+|\/\*[^]*?\*\/|("(?:\\.|[^"\\])*")|(\d+(?:\.\d+(?:e[+-]?\d+)?|e[+-]?\d+)f?)|(0x[0-9a-fA-F]+|\d+)([uUlL]*)|([A-Za-z_]\w*)|(<<=|>>=|\+\+|--|&&|\|\||<<|>>|<=|>=|==|!=|\+=|-=|\*=|&=|\|=|\^=|[-+*\/%&|^~!<>=?:;,.(){}\[\]])/y;
    let m;
    while (re.lastIndex < src.length) {
      const at = re.lastIndex; m = re.exec(src);
      if (!m) bad(`can't read: ${src.slice(at, at + 30)}`);
      if (m[1]) T.push({ t: 's', v: JSON.parse(m[1]) });
      else if (m[2]) T.push({ t: 'f', v: parseFloat(m[2]), small: m[2].endsWith('f') });
      else if (m[3]) T.push({ t: 'n', v: BigInt(m[3]), hex: m[3][1] === 'x', suf: m[4].toUpperCase() });
      else if (m[5]) T.push({ t: 'w', v: m[5] });
      else if (m[6]) T.push({ t: 'o', v: m[6], tight: /\S/.test(src[re.lastIndex] ?? ' ') });
    }
    T.push({ t: 'e', v: '' });
    return T;
  }

  // ---------------------------------------------------------- bytes
  const uleb = n => { const o = []; n = Number(n); do { let b = n % 128; n = Math.floor(n / 128); o.push(n ? b | 128 : b); } while (n); return o; };
  const sleb = v => { v = BigInt(v); const o = []; for (;;) { const b = Number(v & 127n); v >>= 7n; if ((v === 0n && !(b & 64)) || (v === -1n && b & 64)) { o.push(b); return o; } o.push(b | 128); } };
  const str = s => { const b = new TextEncoder().encode(s); return [...uleb(b.length), ...b]; };
  const vec = l => [...uleb(l.length), ...l.flat()];

  const HOST = { text: [[TEXT], VOID], num: [[I64], VOID], unum: [[U64], VOID], hex: [[U64], VOID], chr: [[I32], VOID], dr_ms: [[], I64], dr_line: [[], TEXT], dr_word: [[TEXT, I32], TEXT], dr_arg: [[I32], TEXT],
    strcmp: [[TEXT, TEXT], I32], atoll: [[TEXT], I64], dr_ready: [[], BOOL], is_eof: [[], BOOL], die: [[], VOID], dr_most: [[I64], I64],
    dr_new: [[I64, I32], ptr(VOID)], text_open: [[], VOID], text_close: [[], TEXT], dr_char: [[TEXT, I64], I32], dr_length: [[TEXT], I32], dr_part: [[TEXT, I64, I64], TEXT], dr_find: [[TEXT, TEXT, I64], I32], dr_letter: [[I64], TEXT],
    dr_dec: [[F64], TEXT], dr_dec32: [[F32], TEXT], dr_digits: [[F64, I64], TEXT], dr_number: [[TEXT], F64], round: [[F64], F64], exp: [[F64], F64], log: [[F64], F64], sin: [[F64], F64], cos: [[F64], F64], pow: [[F64, F64], F64],
    dr_open: [[TEXT, I32], I32], dr_file_line: [[I64, TEXT, I32], TEXT], dr_file_more: [[I64, TEXT, I32], BOOL], dr_get: [[I64, TEXT, I32, ptr(VOID), I64], I64], dr_put: [[I64, TEXT, I32, ptr(VOID), I64], BOOL], dr_put_text: [[I64, TEXT, I32, TEXT], VOID], dr_close: [[I64, TEXT, I32], BOOL],
    dr_file_size: [[TEXT], I64], dr_read_file: [[TEXT], TEXT], dr_write_file: [[TEXT, TEXT], BOOL], outside: [[I64, I64, TEXT, I32], VOID] };
  const PRELUDE = `
static uint64_t dr_pext(uint64_t a, uint64_t m) { uint64_t r = 0; for (uint64_t b = 1; m; b <<= 1, m &= m - 1) if (a & m & (0 - m)) r |= b; return r; }
static uint64_t dr_pdep(uint64_t a, uint64_t m) { uint64_t r = 0; for (uint64_t b = 1; m; b <<= 1, m &= m - 1) if (a & b) r |= m & (0 - m); return r; }
static uint64_t dr_mulhi(uint64_t a, uint64_t b) { uint64_t al = a & 0xffffffffULL; uint64_t ah = a >> 32; uint64_t bl = b & 0xffffffffULL; uint64_t bh = b >> 32; uint64_t x = al * bl; uint64_t y = ah * bl + (x >> 32); uint64_t z = al * bh + (y & 0xffffffffULL); return ah * bh + (y >> 32) + (z >> 32); }
static uint64_t __builtin_bswap64(uint64_t x) { x = (x & 0x00ff00ff00ff00ffULL) << 8 | ((x >> 8) & 0x00ff00ff00ff00ffULL); x = (x & 0x0000ffff0000ffffULL) << 16 | ((x >> 16) & 0x0000ffff0000ffffULL); return x << 32 | x >> 32; }
static int64_t __builtin_llabs(int64_t x) { return (x ^ (x >> 63)) - (x >> 63); }
static int64_t dr_at(int64_t i, int64_t n, const char *f, int32_t l) { if (i < 0 || i >= n) { outside(i, n, f, l); } return i; }
static int64_t dr_more(int64_t n) { if (n < 8) { return 8; } return dr_most(n + n / 2); }
static double dr_cut(double x, double lo, double hi) { if (x != x) { return 0.0; } if (x < lo) { return lo; } if (x > hi) { return hi; } return x; }
static void dr_lost(void) { text("A value in [ ] is outside its range"); chr(10); die(); }
static const char * dr_name(const char *const *l, int32_t n, int32_t i) { if (i < n) { return l[i]; } return "?"; }
static int32_t dr_highest(const int32_t *s, int32_t i, int32_t n) { int32_t top = i; for (int32_t j = i + 1; j < n; j++) { if (s[j] > s[top]) { top = j; } } return top; }
`;
  const IO = 1024, DATA = 80 * 1024, STACK = 16 << 20;

  function compile(source, blobs = []) {
    const structs = new Map(), globals = new Map(), funcs = new Map(), segs = [], strings = new Map();
    let T, p, top = DATA;
    const place = (size, align) => { top = Math.ceil(top / align) * align; const a = top; top += size; return a; };
    const string = s => { if (!strings.has(s)) { const b = [...new TextEncoder().encode(s), 0], a = place(b.length, 1); segs.push([a, b]); strings.set(s, a); } return strings.get(s); };
    for (const [n, [ps, ret]] of Object.entries(HOST)) funcs.set(n, { name: n, id: funcs.size, ps: ps.map(t => ({ t })), ret, host: true });
    for (const t of [['int32_t', I32], ['int64_t', I64]]) void t;
    const NAMED = { int8_t: I8, int16_t: I16, int32_t: I32, int64_t: I64, uint8_t: U8, uint16_t: U16, uint32_t: U32, uint64_t: U64, bool: BOOL, char: I8, int: I32, void: VOID, float: F32, double: F64 };

    // ---- parser helpers
    const is = (v, n = 0) => T[p + n].v === v && T[p + n].t !== 's' && T[p + n].t !== 'n' && T[p + n].t !== 'f';
    const take = v => is(v) ? (p++, true) : false;
    const need = v => take(v) || bad(`expected ${v}, found ${T.slice(p, p + 6).map(t => t.v).join(' ')}`);
    const word = () => T[p].t === 'w' ? T[p++].v : bad(`expected a name, found ${T.slice(p, p + 6).map(t => t.v).join(' ')}`);
    const isType = (n = 0) => { const t = T[p + n]; return t.t === 'w' && (t.v === 'const' || t.v in NAMED || structs.has(t.v)); };
    const skipQual = () => { for (;;) { if (take('static') || take('const') || take('_Thread_local') || take('inline')) continue; if (is('_Alignas')) { p += 2; while (!take(')')) p++; continue; } return; } };
    function base() { skipQual(); const n = word(); let t = NAMED[n] ?? structs.get(n) ?? bad(`unknown type ${n}`); take('const'); while (take('*')) { t = ptr(t); take('const'); } return t; }
    const dims = t => { const l = []; while (take('[')) { l.push(is(']') ? 0 : Number(T[p++].v)); need(']'); } return l.reduceRight((a, n) => arr(a, n), t); };
    function declarator(t) { // name, name[3], (*name), (*name)[3]
      if (is('(') && is('*', 1)) { p += 2; const n = word(); need(')'); return [n, ptr(dims(t))]; }
      const n = word(); return [n, dims(t)];
    }

    // ---- expressions become typed trees
    let scope, F;
    const find = n => { for (let s = scope; s; s = s.up) if (s.v.has(n)) return s.v.get(n); return globals.get(n); };
    const num = (v, t) => ({ op: 'num', v: t.signed ? BigInt.asIntN(t.bits, v) : BigInt.asUintN(t.bits, v), t });
    const real = (v, t) => ({ op: 'real', v: t === F32 ? Math.fround(v) : v, t });
    const cast = (e, t) => {
      if (t.k === 'v' || same(e.t, t)) return e;
      if (t.k === 'f') { if (e.op === 'num') return real(Number(e.v), t); if (e.op === 'real') return real(e.v, t); }
      if (e.op === 'num' && t.k === 'i') return t.bool ? num(e.v ? 1n : 0n, t) : num(e.v, t);
      return { op: 'cast', e, t };
    };
    const lv = e => ['var', 'index', 'field', 'deref'].includes(e.op);
    function bin(op, a, b) {
      if (['==', '!=', '<', '>', '<=', '>='].includes(op)) { const t = usual(a.t, b.t); return { op: 'cmp', c: op, a: cast(a, t), b: cast(b, t), t: I32 }; }
      if (op === '<<' || op === '>>') { const t = promote(a.t); return { op: 'bin', c: op, a: cast(a, t), b: cast(b, t), t }; }
      const t = usual(a.t, b.t), x = cast(a, t), y = cast(b, t);
      if (x.op === 'num' && y.op === 'num' && '+-*&|^'.includes(op)) return num({ '+': x.v + y.v, '-': x.v - y.v, '*': x.v * y.v, '&': x.v & y.v, '|': x.v | y.v, '^': x.v ^ y.v }[op], t);
      return { op: 'bin', c: op, a: x, b: y, t };
    }
    const LV = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
    const logic = e => ({ op: 'test', e, t: I32 });
    const sure = c => { while (c.op === 'test' || c.op === 'cast') c = c.e; return c.op === 'num' ? c.v !== 0n : null; }; // is a condition already known?
    function level(l) {
      if (l === LV.length) return unary();
      let a = level(l + 1);
      for (;;) {
        const o = T[p]; if (o.t !== 'o' || !LV[l].includes(o.v)) return a;
        p++; const b = level(l + 1);
        a = l === 0 ? { op: 'or', a: logic(a), b: logic(b), t: I32 } : l === 1 ? { op: 'and', a: logic(a), b: logic(b), t: I32 } : bin(o.v, a, b);
      }
    }
    function ternary() {
      const c = level(0); if (!take('?')) return c;
      const a = assign(); need(':'); const b = ternary(), t = same(a.t, b.t) ? a.t : usual(a.t, b.t);
      if (sure(c) !== null) return cast(sure(c) ? a : b, t);
      return { op: 'pick', c: logic(c), a: cast(a, t), b: cast(b, t), t };
    }
    function assign() {
      const a = ternary(), o = T[p];
      if (o.t !== 'o') return a;
      if (o.v === '=') { p++; return { op: 'set', a, b: cast(assign(), a.t), t: VOID }; }
      if (/^(<<|>>|[-+*&|^])=$/.test(o.v)) { p++; return { op: 'set', a, b: cast(bin(o.v.slice(0, -1), a, assign()), a.t), t: VOID }; }
      return a;
    }
    const comma = () => { const l = [assign()]; while (take(',')) l.push(assign()); return l.length === 1 ? l[0] : { op: 'seq', l, t: l.at(-1).t }; };
    function unary() {
      const o = T[p];
      if (o.t === 'o') {
        if (o.v === '-') { p++; const e = unary(), t = promote(e.t); if (t.k === 'f') return e.op === 'real' ? real(-e.v, t) : { op: 'neg', e, t }; return e.op === 'num' ? num(-e.v, t) : bin('-', num(0n, t), e); }
        if (o.v === '~') { p++; const e = unary(); return bin('^', e, num(-1n, promote(e.t))); }
        if (o.v === '!') { p++; return { op: 'not', e: logic(unary()), t: I32 }; }
        if (o.v === '&') { p++; const e = unary(); if (e.op === 'deref') return e.e; if (!lv(e)) bad('& needs a stored value'); return { op: 'addr', e, t: ptr(e.t) }; }
        if (o.v === '*') { p++; const e = unary(); return { op: 'deref', e, t: e.t.to }; }
        if (o.v === '(' && isType(1)) { p++; let t = base(); if (is('(')) bad('unsupported cast'); need(')'); const e = unary(); return t.k === 'p' && e.t.k === 'a' ? { op: 'addr', e, t } : cast(e, t); }
      }
      let e = primary();
      for (;;) {
        if (take('[')) { const i = cast(comma(), I32); need(']'); e = { op: 'index', e, i, t: e.t.k === 'p' ? e.t.to : e.t.k === 'a' ? e.t.of : bad('can\'t index this') }; }
        else if (take('.')) { const n = word(), f = e.t.fields?.get(n) ?? bad(`no field ${n}`); e = { op: 'field', e, at: f.at, t: f.t }; }
        else if (take('++')) e = { op: 'set', a: e, b: cast(bin('+', e, num(1n, I32)), e.t), t: VOID };
        else return e;
      }
    }
    // A small function whose only "return" is its last line is copied to where it is used, so there is no call to pay for
    const MANY = 260, DEEP = 6;
    let nested = 0;
    function simple(w) {
      if (w.simple !== undefined) return w.simple;
      let d = 0, i = w.p, returns = 0, last = false, loops = false; const { T } = w, plain = new Set(w.names.filter((_, k) => w.f.ps[k].t.k === 'i' || w.f.ps[k].t.k === 'f'));
      w.simple = false;
      if (w.f.ret.k === 's') return false;
      for (; ; i++) {
        const t = T[i];
        if (t.t === 'o' && t.v === '{') d++;
        if (t.t === 'o' && t.v === '}' && !--d) break;
        if (i - w.p > MANY) return false;
        if (t.t === 'w' && t.v === 'return') { returns++; last = d === 1; }
        if (t.t === 'w' && t.v === w.f.name) return false;
        if (t.t === 'w' && (t.v === 'for' || t.v === 'while')) loops = true;
        if (t.t === 'o' && t.v === '&' && t.tight && plain.has(T[i + 1].v)) return false; // needs an address
      }
      // Browsers only speed up a function after several calls, so long loops stay in functions of their own
      if (loops && i - w.p > 90) return false;
      return w.simple = w.f.ret.k === 'v' ? returns === 0 : returns === 1 && last;
    }
    function inline(w, args) {
      const saved = [T, p, scope, F.f, F.taken], ps = w.f.ps, l = [], v = new Map(); nested++;
      T = w.T; p = w.p + 1; F.f = w.f; F.taken = addressed(w);
      args.forEach((a, i) => { const x = { t: ps[i].t, name: w.names[i], loc: F.local(ps[i].t) }; v.set(w.names[i], x); l.push({ s: 'expr', e: { op: 'set', a: { op: 'var', v: x, t: x.t }, b: a, t: VOID } }); });
      scope = { v, up: null };
      let val = null;
      while (!is('}')) { if (take('return')) { val = cast(comma(), w.f.ret); need(';'); } else l.push(stmt()); }
      [T, p, scope, F.f, F.taken] = saved; nested--;
      return { op: 'block', l, val, t: w.f.ret };
    }
    const callF = (n, args) => { const f = funcs.get(n) ?? bad(`unknown function ${n}`), w = bodyOf.get(n);
      args = args.map((a, i) => f.ps[i].t.k === 'i' || f.ps[i].t.k === 'f' ? cast(a, f.ps[i].t) : a);
      if (w && F && F.f.name !== 'f_main' && F.f.name !== 'dr_main' && nested < DEEP && simple(w)) return inline(w, args);
      return { op: 'call', f, args, t: f.ret }; };
    const SEQ = l => ({ op: 'seq', l, t: VOID });
    function primary() {
      const o = T[p++];
      if (o.t === 'n') { const big = o.suf.includes('U') ? U64 : o.suf ? I64 : o.v < 2n ** 31n ? I32 : I64; return num(o.v, big); }
      if (o.t === 'f') return real(o.v, o.small ? F32 : F64);
      if (o.t === 's') return { op: 'num', v: BigInt(string(o.v)), t: TEXT };
      if (o.v === '(') {
        if (take('{')) { // ({ statements; value; })
          scope = { v: new Map(), up: scope }; const l = []; while (!take('}')) l.push(stmt()); need(')'); scope = scope.up;
          const last = l.at(-1), val = last?.s === 'expr' ? l.pop().e : null;
          return { op: 'block', l, val, t: val ? val.t : VOID };
        }
        const e = comma(); need(')'); return e;
      }
      if (o.t !== 'w') bad(`didn't expect ${o.v} near ${T.slice(Math.max(0, p - 6), p + 6).map(t => t.v).join(' ')}`);
      if (o.v === 'sizeof') { need('('); const t = isType() ? base() : comma().t; need(')'); return num(BigInt(t.size), I32); }
      if (!is('(')) { if (o.v === 'dr_eof') return callF('is_eof', []); if (o.v === 'DR_FLUSH') return SEQ([]); if (o.v === 'DR_FAST_PEXT') return num(0n, I32); const v = find(o.v); if (v) return { op: 'var', v, t: v.t }; if (funcs.has(o.v)) return { op: 'fn', f: funcs.get(o.v), t: VOID }; return bad(`unknown name ${o.v}`); }
      need('('); const n = o.v;
      if (n === 'printf' || n === 'dr_make') {
        const parts = T[p++].v, pre = []; let args = []; while (take(',')) args.push(assign()); need(')');
        // For new text the parts are worked out before it is begun: they may print, or make text themselves
        if (n === 'dr_make') args = args.map(a => { const v = { t: a.t, name: 'part', loc: F.local(a.t) }; pre.push({ s: 'expr', e: { op: 'set', a: { op: 'var', v, t: v.t }, b: a, t: VOID } }); return { op: 'var', v, t: v.t }; });
        const l = []; let i = 0;
        for (const x of parts.split(/(%s|%016llx|%llu|%lld)/)) if (x[0] === '%') l.push(callF({ '%s': 'text', '%016llx': 'hex', '%llu': 'unum', '%lld': 'num' }[x], [args[i++]])); else if (x) l.push(callF('text', [{ op: 'num', v: BigInt(string(x)), t: TEXT }]));
        if (n === 'dr_make') return { op: 'block', l: [...pre, { s: 'expr', e: SEQ([callF('text_open', []), ...l]) }], val: callF('text_close', []), t: TEXT };
        return SEQ(l);
      }
      const args = []; while (!take(')')) { args.push(assign()); take(','); }
      const at = a => a.op === 'addr' ? a.e : { op: 'deref', e: a, t: a.t.to };
      let m;
      if (n === '__atomic_load_n') return at(args[0]);
      if (n === '__atomic_store_n') { const a = at(args[0]); return { op: 'set', a, b: cast(args[1], a.t), t: VOID }; }
      if ((m = /^__atomic_fetch_(\w+)$/.exec(n))) { const a = at(args[0]); return { op: 'set', a, b: cast(bin({ add: '+', sub: '-', or: '|', and: '&', xor: '^' }[m[1]], a, args[1]), a.t), t: VOID }; }
      if ((m = /^(MIN|MAX)_(\w+)$/.exec(n))) { const t = NAMED[m[2]]; return { op: 'minmax', min: m[1] === 'MIN', a: cast(args[0], t), b: cast(args[1], t), t }; }
      if (n === '__builtin_popcountll') return { op: 'un64', c: 0x7b, e: cast(args[0], U64), t: I32 };
      if (n === '__builtin_ctzll') return { op: 'un64', c: 0x7a, e: cast(args[0], U64), t: I32 };
      if (n === '__builtin_clzll') return { op: 'un64', c: 0x79, e: cast(args[0], U64), t: I32 };
      if (n === '__builtin_prefetch' || n === 'fflush' || n === 'dr_huge') return SEQ([]);
      if (n === '__builtin_unreachable') return { op: 'trap', t: VOID };
      if (n === 'exit') return callF('die', []);
      if (n === 'putchar') return callF('chr', args);
      if (n === 'memcpy') return { op: 'copy', a: args[0], b: args[1], n: Number(args[2].v), t: VOID };
      if (n === 'memset') return { op: 'clear', a: args[0], n: Number(args[2].v), t: VOID }; // Drift only ever fills with zeros
      if (n === 'dr_move') return { op: 'move', a: args[0], b: args[1], n: cast(args[2], I32), t: VOID };
      if (n === 'dr_zero') return { op: 'wipe', a: args[0], n: cast(args[1], I32), t: VOID };
      if (n === 'dr_i64' || n === 'dr_u64') return cast(cast(args[0], F64), n === 'dr_i64' ? I64 : U64);
      if (['sqrt', 'floor', 'ceil', 'fabs', 'fabsf'].includes(n)) { const t = n === 'fabsf' ? F32 : F64; return { op: 'math', c: { sqrt: 0x9f, floor: 0x9c, ceil: 0x9b, fabs: 0x99, fabsf: 0x8b }[n], e: cast(args[0], t), t }; }
      if (n === 'dr_parallel') return { op: 'par', n: cast(args[0], I32), f: args[1].f, t: VOID };
      return callF(n, args);
    }

    // ---- statements
    const local = (n, t) => { const v = { t, name: n }; if (inMem(t) || F.taken.has(n)) { F.frame = Math.ceil(F.frame / 16) * 16; v.at = F.frame; F.frame += t.size; } else v.loc = F.local(t); scope.v.set(n, v); return v; };
    function decl() {
      const l = []; let t;
      if (take('__auto_type')) t = null; else t = base();
      do {
        const [n, full] = t ? declarator(t) : [word(), null];
        if (take('=')) {
          if (is('{')) { while (!take('}')) p++; const v = local(n, full); l.push({ s: 'zero', v }); }
          else { const e = assign(), v = local(n, full ?? e.t); l.push({ s: 'expr', e: { op: 'set', a: { op: 'var', v, t: v.t }, b: full && !inMem(full) ? cast(e, full) : e, t: VOID } }); }
        } else { local(n, full); }
      } while (take(','));
      need(';');
      return l.length === 1 ? l[0] : { s: 'list', l };
    }
    function stmt() {
      if (take(';') || take('UNROLL')) return { s: 'list', l: [] };
      if (take('{')) { scope = { v: new Map(), up: scope }; const l = []; while (!take('}')) l.push(stmt()); scope = scope.up; return { s: 'list', l }; }
      if (take('if')) { need('('); const c = logic(comma()); need(')'); const a = stmt(), b = take('else') ? stmt() : null; if (sure(c) !== null) return sure(c) ? a : b ?? { s: 'list', l: [] }; return { s: 'if', c, a, b }; }
      if (take('while')) { need('('); const c = logic(comma()); need(')'); return { s: 'loop', c, step: null, body: stmt() }; }
      if (take('for')) {
        need('('); scope = { v: new Map(), up: scope };
        const init = isType() ? decl() : (() => { const e = is(';') ? SEQ([]) : comma(); need(';'); return { s: 'expr', e }; })();
        const c = is(';') ? null : logic(comma()); need(';'); const step = is(')') ? null : comma(); need(')');
        const body = stmt(); scope = scope.up; return { s: 'loop', init, c, step, body };
      }
      if (take('return')) { const e = is(';') ? null : comma(); need(';'); return { s: 'return', e: e && (F.f.ret.k === 'i' || F.f.ret.k === 'f') ? cast(e, F.f.ret) : e }; }
      if (take('break')) { need(';'); return { s: 'break' }; }
      if (take('continue')) { need(';'); return { s: 'continue' }; }
      if (take('switch')) {
        need('('); const e = cast(comma(), I32); need(')'); need('{'); const cases = [];
        while (!take('}')) { let k = null; if (take('case')) k = Number(T[p++].v); else need('default'); need(':'); const l = []; while (!is('case') && !is('default') && !is('}')) { if (take('break')) { need(';'); break; } l.push(stmt()); } cases.push({ k, l }); }
        return { s: 'switch', e, cases, tmp: F.local(I32) };
      }
      if (isType() || is('_Alignas') || is('__auto_type')) return decl();
      const e = comma(); need(';'); return { s: 'expr', e };
    }

    // ---------------------------------------------------------- code
    let out, depth, breaks, sees;
    const op = (...b) => out.push(...b), LL = { get: i => op(0x20, ...uleb(i)), set: i => op(0x21, ...uleb(i)) };
    const kreal = (v, t) => { const d = new DataView(new ArrayBuffer(8)); if (t === F32) d.setFloat32(0, v, true); else d.setFloat64(0, v, true); op(t === F32 ? 0x43 : 0x44, ...new Uint8Array(d.buffer, 0, t.size)); };
    const k32 = v => op(0x41, ...sleb(BigInt.asIntN(32, BigInt(v)))), k64 = v => op(0x42, ...sleb(BigInt.asIntN(64, BigInt(v))));
    const mem = (c, at, align) => op(c, align, ...uleb(at)), simd = (...b) => op(0xfd, ...b);
    const AL = { 1: 0, 2: 1, 4: 2, 8: 3 };
    const loadOp = t => t.k === 'f' ? (t.size === 8 ? 0x2b : 0x2a) : t.size === 8 ? 0x29 : t.size === 4 ? 0x28 : t.size === 2 ? (t.signed ? 0x2e : 0x2f) : (t.signed ? 0x2c : 0x2d);
    const storeOp = t => t.k === 'f' ? (t.size === 8 ? 0x39 : 0x38) : t.size === 8 ? 0x37 : t.size === 4 ? 0x36 : t.size === 2 ? 0x3b : 0x3a;
    // Puts an address on the stack and returns a fixed offset to add to it
    function addr(e) {
      switch (e.op) {
        case 'var': if (e.v.at !== undefined) { LL.get(F.fp); return e.v.at; } if (e.v.g !== undefined) { k32(0); return e.v.g; } return bad(`${e.v.name} has no address`);
        case 'deref': gen(e.e); return 0;
        case 'field': return addr(e.e) + e.at;
        case 'index': {
          const size = e.t.size; let o = 0;
          if (e.e.t.k === 'p') gen(e.e); else o = addr(e.e);
          if (e.i.op === 'num' && e.i.v >= 0n) return o + Number(e.i.v) * size;
          gen(e.i); if (size > 1) { if ((size & (size - 1)) === 0) { k32(Math.log2(size)); op(0x74); } else { k32(size); op(0x6c); } }
          op(0x6a); return o;
        }
        case 'call': gen(e); return 0; // a struct result: the call leaves its address
        case 'addr': return addr(e.e);
      }
      return bad(`no address for ${e.op}`);
    }
    const flat = e => { const o = addr(e); if (o) { k32(o); op(0x6a); } };
    function copy(a, b, n) { // memory to memory
      if (n > 512) { a(); b(); k32(n); op(0xfc, 10, 0, 0); return; }
      const x = F.local(I32), y = F.local(I32); a(); LL.set(x); b(); LL.set(y);
      let i = 0; const whole = [];
      for (; i + 16 <= n; i += 16) whole.push(i);
      for (const o of whole) { LL.get(x); LL.get(y); simd(0, 0, ...uleb(o)); simd(11, 0, ...uleb(o)); }
      for (const [s, l, w] of [[8, 0x29, 0x37], [4, 0x28, 0x36], [2, 0x2f, 0x3b], [1, 0x2d, 0x3a]]) while (i + s <= n) { LL.get(x); LL.get(y); mem(l, i, 0); mem(w, i, 0); i += s; }
    }
    const norm = t => { // cut an i32 down to a small type
      if (t.bits === 8) t.signed ? op(0xc0) : (k32(255), op(0x71)); else if (t.bits === 16) t.signed ? op(0xc1) : (k32(65535), op(0x71));
    };
    function test(e) { // leaves 0 or 1 (or any non-zero i32) for a branch
      if (e.op === 'test') return test(e.e);
      gen(e); if (wide(e.t)) { k64(0); op(0x52); }
    }
    const isTest = e => e.op === 'cmp' || e.op === 'not' || e.op === 'and' || e.op === 'or' || e.t.bool;
    const BIN = { '+': [0x6a, 0x7c], '-': [0x6b, 0x7d], '*': [0x6c, 0x7e], '&': [0x71, 0x83], '|': [0x72, 0x84], '^': [0x73, 0x85], '<<': [0x74, 0x86] };
    function gen(e) {
      const t = e.t, w = wide(t) ? 1 : 0;
      switch (e.op) {
        case 'num': return w ? k64(e.v) : k32(e.v);
        case 'real': return kreal(e.v, t);
        case 'neg': gen(e.e); return op(t === F64 ? 0x9a : 0x8c);
        case 'math': gen(e.e); return op(e.c);
        case 'move': gen(e.a); gen(e.b); gen(e.n); return op(0xfc, 10, 0, 0);
        case 'wipe': gen(e.a); k32(0); gen(e.n); return op(0xfc, 11, 0);
        case 'var': if (e.v.loc !== undefined) return LL.get(e.v.loc); // falls through
        case 'index': case 'field': case 'deref': { if (inMem(t)) return flat(e); const o = addr(e); return mem(t.k === 'p' ? 0x28 : loadOp(t), o, AL[t.size]); }
        case 'addr': return flat(e.e);
        case 'cast': {
          const f = e.e.t; gen(e.e);
          if (t.k === 'f') { if (f.k === 'f') return op(t === F64 ? 0xbb : 0xb6); return op((t === F64 ? 0xb7 : 0xb2) + (wide(f) ? 2 : 0) + (f.signed ? 0 : 1)); }
          if (f.k === 'f') { op(0xfc, (wide(t) ? 4 : 0) + (f === F64 ? 2 : 0) + (t.signed ? 0 : 1)); if (!wide(t)) norm(t); return; }
          if (t.bool) { if (isTest(e.e)) return; k32(0); if (wide(f)) { out.splice(out.length - 2, 2); k64(0); op(0x52); } else op(0x47); return; }
          if (wide(t)) { if (!wide(f)) op(f.signed ? 0xac : 0xad); return; }
          if (wide(f)) op(0xa7);
          if (t.k === 'i' && t.bits < 32 && !(f.k === 'i' && f.bits < t.bits && (t.signed || !f.signed)) && !(f.bits === t.bits && f.signed === t.signed)) norm(t);
          return;
        }
        case 'test': gen(e.e); if (!isTest(e.e)) { if (wide(e.e.t)) { k64(0); op(0x52); } else { k32(0); op(0x47); } } return;
        case 'not': test(e.e); op(0x45); return;
        case 'and': case 'or': gen(e.a); op(0x04, 0x7f); depth++; if (e.op === 'and') { gen(e.b); op(0x05); k32(0); } else { k32(1); op(0x05); gen(e.b); } depth--; op(0x0b); return;
        case 'pick': test(e.c); op(0x04, VT(t)); depth++; gen(e.a); op(0x05); gen(e.b); depth--; op(0x0b); return;
        case 'cmp': {
          const u = e.a.t, W = wide(u), s = u.k === 'i' && u.signed; gen(e.a); gen(e.b);
          if (u.k === 'f') return op((u === F64 ? 0x61 : 0x5b) + ['==', '!=', '<', '>', '<=', '>='].indexOf(e.c));
          const i = { '==': 0, '!=': 1, '<': s ? 2 : 3, '>': s ? 4 : 5, '<=': s ? 6 : 7, '>=': s ? 8 : 9 }[e.c]; return op((W ? 0x51 : 0x46) + i);
        }
        case 'bin': {
          if (e.c === '^' && e.a.op === 'num' && e.a.v === 0n) return gen(e.b);
          gen(e.a); gen(e.b);
          if (t.k === 'f') return op((t === F64 ? 0xa0 : 0x92) + '+-*/'.indexOf(e.c));
          if (e.c === '>>') return op(t.signed ? (w ? 0x87 : 0x75) : (w ? 0x88 : 0x76));
          if (e.c === '/') return op((w ? 0x7f : 0x6d) + (t.signed ? 0 : 1)); if (e.c === '%') return op((w ? 0x81 : 0x6f) + (t.signed ? 0 : 1));
          return op(BIN[e.c][w]);
        }
        case 'un64': gen(e.e); return op(e.c, 0xa7);
        case 'minmax': {
          const a = F.local(t), b = F.local(t); gen(e.a); LL.set(a); gen(e.b); LL.set(b); LL.get(a); LL.get(b); LL.get(a); LL.get(b);
          if (t.k === 'f') return op((t === F64 ? 0x63 : 0x5d) + (e.min ? 0 : 1), 0x1b);
          const s = t.signed; op((w ? 0x51 : 0x46) + (e.min ? (s ? 2 : 3) : (s ? 4 : 5)), 0x1b); return;
        }
        case 'set': {
          const { a, b } = e;
          if (inMem(a.t)) return copy(() => flat(a), () => gen(b), a.t.size);
          if (a.op === 'var' && a.v.loc !== undefined) { gen(b); return LL.set(a.v.loc); }
          const o = addr(a); gen(b); return mem(a.t.k === 'p' ? 0x36 : storeOp(a.t), o, AL[a.t.size]);
        }
        case 'clear': gen(e.a); k32(0); k32(e.n); return op(0xfc, 11, 0);
        case 'copy': return copy(() => flat(e.a), () => flat(e.b), e.n);
        case 'seq': for (const x of e.l) drop(x); return;
        case 'block': for (const s of e.l) code(s); if (e.val) gen(e.val); return;
        case 'trap': return op(0x00);
        case 'call': {
          let tmp;
          if (e.f.ret.k === 's') { F.frame = Math.ceil(F.frame / 16) * 16; tmp = F.frame; F.frame += e.f.ret.size; LL.get(F.fp); k32(tmp); op(0x6a); }
          for (const a of e.args) inMem(a.t) ? flat(a) : gen(a);
          F.calls.push(out.length); op(0x10, ...fixed(e.f.id));
          if (e.f.ret.k === 's') { LL.get(F.fp); k32(tmp); op(0x6a); } return;
        }
        case 'par': { // no threads here: take turns
          const i = F.local(I32), n = F.local(I32); gen(e.n); LL.set(n); k32(0); LL.set(i);
          op(0x03, 0x40); LL.get(i); op(0x10, ...fixed(e.f.id)); LL.get(i); k32(1); op(0x6a, 0x22, ...uleb(i)); LL.get(n); op(0x48, 0x0d, 0, 0x0b); return;
        }
      }
      bad(`can't make code for ${e.op}`);
    }
    const fixed = n => [n & 127 | 128, n >> 7 & 127 | 128, n >> 14 & 127]; // function numbers, always 3 bytes
    const drop = e => { gen(e); if (e.t.k !== 'v' && !(e.op === 'seq')) op(0x1a); };

    // ---- array formulas, eight 16-bit numbers at a time
    const uses = (e, v) => { let r = false; const go = x => { if (!x || typeof x !== 'object' || r) return; if (x.op === 'var') { if (x.v === v) r = true; return; } if (x.op === 'call' || x.op === 'set' || x.op === 'block') { r = true; return; } for (const k of ['a', 'b', 'c', 'e', 'i']) go(x[k]); }; go(e); return r; };
    const i16 = t => t.k === 'i' && t.bits === 16 && t.signed;
    const peel = e => e.op === 'cast' && e.t.k === 'i' && e.t.bits >= 16 && e.e.t.k === 'i' && e.e.t.bits >= 16 ? peel(e.e) : e;
    let before = [], lane = 0; // work done once ahead of the loop, and the byte offset of an unrolled step
    const fromBase = e => { const b = F.local(I32); before.push(() => { if (e.e.t.k === 'p') gen(e.e); else flat(e.e); LL.set(b); }); return b; }; // where an array starts
    const atStep = (b, i) => { LL.get(b); LL.get(i.loc); k32(1); op(0x74, 0x6a); };
    function v16(e, i) { // a function that leaves 8 lanes, right in their low 16 bits, or null
      e = peel(e);
      if (e.op === 'index' && i16(e.t) && e.i.op === 'var' && e.i.v === i && !uses(e.e, i)) { const b = fromBase(e); return () => { atStep(b, i); simd(0, 1, ...uleb(lane)); }; }
      if (e.op === 'bin' && '+-*&|^'.includes(e.c)) { const a = v16(e.a, i), b = v16(e.b, i); return a && b && (() => { a(); b(); simd(...{ '+': [0x8e, 1], '-': [0x91, 1], '*': [0x95, 1], '&': [0x4e], '|': [0x50], '^': [0x51] }[e.c]); }); }
      if (e.op === 'minmax' && i16(e.t)) { const a = v16(e.a, i), b = v16(e.b, i); return a && b && (() => { a(); b(); simd(e.min ? 0x96 : 0x98, 1); }); }
      if (!uses(e, i) && e.t.k === 'i') { const x = F.local('v'); before.push(() => { gen(e); if (wide(e.t)) op(0xa7); simd(16); LL.set(x); }); return () => LL.get(x); }
      return null;
    }
    const exact = e => { while (e.op === 'cast' && !i16(e.t)) e = e.e; return i16(e.t) ? e : null; }; // truly fits in 16 bits
    function vectorise(s) {
      const v = s.init?.e?.a?.v, c = s.c?.e; if (!v || v.loc === undefined || c?.op !== 'cmp' || c.c !== '<' || c.b.op !== 'num' || c.a.op !== 'var' || c.a.v !== v) return false;
      if (s.init.e.b.op !== 'num' || s.init.e.b.v !== 0n || s.step?.op !== 'set' || s.step.a.v !== v) return false;
      let b = s.body; while (b.s === 'list' && b.l.length === 1) b = b.l[0];
      const N = Number(c.b.v), n = N & ~7, e = b.e; if (b.s !== 'expr' || e.op !== 'set' || n < 8) return false;
      before = [];
      let body, total = null;
      if (e.a.op === 'index' && i16(e.a.t) && e.a.i.op === 'var' && e.a.i.v === v && !uses(e.a.e, v)) { const r = v16(e.b, v); if (!r) return false; const b = fromBase(e.a); body = () => { atStep(b, v); r(); simd(11, 1, ...uleb(lane)); }; }
      else if (e.a.op === 'var' && e.a.v.loc !== undefined && e.a.t.k === 'i' && e.a.t.bits === 32 && e.b.op === 'bin' && e.b.c === '+' && e.b.a.op === 'var' && e.b.a.v === e.a.v) {
        let x = e.b.b; while (x.op === 'cast' && x.t.bits === 32 && x.e.t.k === 'i' && x.e.t.bits === 32) x = x.e;
        total = F.local('v');
        if (x.op === 'bin' && x.c === '*' && exact(x.a) && exact(x.b)) { const p1 = v16(x.a, v), p2 = v16(x.b, v); if (!p1 || !p2) return false; body = () => { p1(); p2(); simd(0xba, 1); LL.get(total); simd(0xae, 1); LL.set(total); }; }
        else if (exact(x)) { const p1 = v16(x, v); if (!p1) return false; body = () => { p1(); simd(0x7e); LL.get(total); simd(0xae, 1); LL.set(total); }; }
        else return false;
      } else return false;
      k32(0); LL.set(v.loc); if (total !== null) { simd(12, ...Array(16).fill(0)); LL.set(total); }
      for (const x of before) x();
      const step = n % 32 === 0 ? 32 : 8;
      op(0x03, 0x40); for (lane = 0; lane < step * 2; lane += 16) body(); lane = 0; LL.get(v.loc); k32(step); op(0x6a, 0x22, ...uleb(v.loc)); k32(n); op(0x48, 0x0d, 0, 0x0b);
      if (total !== null) { LL.get(e.a.v.loc); for (let k = 0; k < 4; k++) { LL.get(total); simd(27, k); op(0x6a); } LL.set(e.a.v.loc); }
      if (n < N) loop({ ...s, init: null });
      return true;
    }
    function loop(s) {
      if (s.init) code(s.init);
      op(0x02, 0x40); depth++; const brk = depth; op(0x03, 0x40); depth++; const again = depth;
      if (s.c) { test(s.c); op(0x45, 0x0d, ...uleb(depth - brk)); }
      op(0x02, 0x40); depth++; breaks.push([brk, depth]); code(s.body); breaks.pop(); op(0x0b); depth--;
      if (s.step) drop(s.step);
      op(0x0c, ...uleb(depth - again), 0x0b); depth--; op(0x0b); depth--;
    }
    const leave = () => { if (F.light) return; LL.get(F.fp); op(0x41, ...FRAME, 0x6a, 0x24, 0); };
    const FRAME = [0xAA, 0xAA, 0xAA, 0xAA]; // filled in once the size is known
    function code(s) {
      switch (s.s) {
        case 'list': for (const x of s.l) code(x); return;
        case 'expr': return drop(s.e);
        case 'zero': if (!inMem(s.v.t)) { s.v.t.k === 'f' ? kreal(0, s.v.t) : wide(s.v.t) ? k64(0) : k32(0); return LL.set(s.v.loc); } LL.get(F.fp); k32(s.v.at); op(0x6a); k32(0); k32(s.v.t.size); return op(0xfc, 11, 0);
        case 'if': test(s.c); op(0x04, 0x40); depth++; code(s.a); if (s.b) { op(0x05); code(s.b); } depth--; op(0x0b); return;
        case 'loop': if (!vectorise(s)) loop(s); return;
        case 'break': return op(0x0c, ...uleb(depth - breaks.at(-1)[0]));
        case 'continue': return op(0x0c, ...uleb(depth - breaks.at(-1)[1]));
        case 'return':
          if (s.e && F.f.ret.k === 's') copy(() => LL.get(0), () => gen(s.e), F.f.ret.size); else if (s.e) gen(s.e);
          leave(); return op(0x0f);
        case 'switch':
          gen(s.e); LL.set(s.tmp);
          for (const c of s.cases) { if (c.k !== null) { LL.get(s.tmp); k32(c.k); op(0x46, 0x04, 0x40); depth++; } c.l.forEach(code); if (c.k !== null) op(0x05); }
          for (const c of s.cases) if (c.k !== null) { op(0x0b); depth--; }
      }
    }

    function addressed(w) {
      if (w.taken) return w.taken;
      let d = 0; const { T } = w, taken = w.taken = new Set();
      for (let i = w.p; ; i++) { const t = T[i]; if (t.t === 'o') { if (t.v === '{') d++; if (t.v === '}' && !--d) break; if (t.v === '&' && t.tight && T[i + 1].t === 'w' && !['.', '['].includes(T[i + 2].v)) taken.add(T[i + 1].v); } }
      return taken;
    }
    function func(w) {
      const { f, names } = w, taken = addressed(w);
      const locals = [], np = f.ps.length + (f.ret.k === 's' ? 1 : 0);
      F = { f, taken, frame: 0, calls: [], local: t => { locals.push(t === 'v' ? 0x7b : VT(t)); return np + locals.length - 1; } };
      F.fp = F.local(I32); scope = { v: new Map(), up: null };
      const spill = [];
      f.ps.forEach((x, i) => { const loc = i + np - f.ps.length; if (taken.has(names[i])) { const v = local(names[i], x.t); spill.push([v, loc]); } else scope.v.set(names[i], { t: x.t, loc, name: names[i] }); });
      const tree = stmt();
      const write = () => {
        out = []; depth = 0; breaks = [];
        if (!F.light) {
          op(0x23, 0, 0x41, ...FRAME, 0x6b, 0x22, ...uleb(F.fp), 0x24, 0);
          LL.get(F.fp); k32(STACK_LOW()); op(0x48, 0x04, 0x40, 0x00, 0x0b); // out of stack
        }
        for (const [v, loc] of spill) { LL.get(F.fp); LL.get(loc); mem(v.t.k === 'p' ? 0x36 : storeOp(v.t), v.at, AL[v.t.size]); }
        code(tree); leave(); if (f.ret.k !== 'v' && f.ret.k !== 's') op(0x00);
        op(0x0b);
      };
      write();
      if (F.frame === 0) { F.light = true; write(); }
      const size = Math.ceil(F.frame / 16) * 16, enc = [size & 127 | 128, size >> 7 & 127 | 128, size >> 14 & 127 | 128, size >> 21 & 63];
      for (let i = 0; i + 3 < out.length; i++) if (out[i] === 0xAA && out[i + 1] === 0xAA && out[i + 2] === 0xAA && out[i + 3] === 0xAA && out[i - 1] === 0x41) { for (let j = 0; j < 4; j++) out[i + j] = enc[j]; i += 3; }
      const body = [...uleb(locals.length), ...locals.flatMap(t => [1, t])];
      f.code = body.concat(out);
    }
    const STACK_LOW = () => stackLow;
    let stackLow = 0;

    // ---- the whole file. Globals are placed first, so the first pass skips function bodies.
    const work = [], bodyOf = new Map();
    function file(src) {
      T = lex(src); p = 0;
      while (T[p].t !== 'e') {
        if (take(';') || take('UNROLL')) continue;
        if (take('typedef')) {
          need('struct'); need('{'); const fields = new Map(); let at = 0, align = 1;
          while (!take('}')) { const [n, t] = declarator(base()); need(';'); at = Math.ceil(at / t.align) * t.align; fields.set(n, { t, at }); at += t.size; align = Math.max(align, t.align); }
          structs.set(word(), { k: 's', fields, size: Math.ceil(at / align) * align, align }); need(';'); continue;
        }
        if (take('_Static_assert')) { p += 2; need('('); const t = structs.get(word()); need(')'); need('=='); const n = Number(T[p++].v); need(','); const msg = T[p++].v; need(')'); need(';'); if (t.size !== n) bad(msg); continue; }
        const t = base(); const [n, full] = declarator(t);
        if (take('(')) {
          const names = [], ps = [];
          if (is('void') && is(')', 1)) p++;
          while (!take(')')) { const [pn, pt] = declarator(base()); names.push(pn); ps.push({ t: pt }); take(','); }
          if (!funcs.has(n)) funcs.set(n, { name: n, id: funcs.size, ps, ret: t });
          if (take(';')) continue;
          work.push({ f: funcs.get(n), names, T, p }); bodyOf.set(n, work.at(-1)); let d = 0; do { if (is('{')) d++; if (is('}')) d--; p++; } while (d);
          continue;
        }
        let ty = full;
        if (take('=')) {
          if (take('__data')) { need('('); const b = blobs[Number(T[p++].v)]; need(')'); const at = place(b.length, 64); segs.push([at, b]); globals.set(n, { t: ty, g: at, name: n }); }
          else {
            const vals = []; let of = ty; while (of.k === 'a') of = of.of;
            const v = () => { let e = ternary(); return e.op === 'real' || (e.op === 'num' && of.k === 'f') ? cast(e, of).v : e.op === 'num' ? e.v : bad(`${n} needs plain numbers`); };
            if (take('{')) { while (!take('}')) { vals.push(v()); take(','); } } else vals.push(v());
            if (ty.k === 'a' && ty.n === 0) ty = arr(ty.of, vals.length);
            const at = place(ty.size, 16), bytes = new Uint8Array(ty.size), dv = new DataView(bytes.buffer);
            vals.forEach((x, i) => { if (of.k === 'f') { of === F32 ? dv.setFloat32(i * 4, x, true) : dv.setFloat64(i * 8, x, true); return; } for (let j = 0; j < of.size; j++) dv.setUint8(i * of.size + j, Number(BigInt.asUintN(64, x) >> BigInt(8 * j) & 255n)); });
            segs.push([at, bytes]); globals.set(n, { t: ty, g: at, name: n });
          }
        } else globals.set(n, { t: ty, name: n, g: null });
        need(';');
      }
    }
    file(PRELUDE); file(source.replace(/unsigned long long/g, 'uint64_t').replace(/long long/g, 'int64_t').replace(/__ATOMIC_RELAXED/g, '0').replace(/fflush\(stdout\)/g, 'fflush(0)'));
    for (const v of globals.values()) if (v.g === null) v.g = place(v.t.size, 64);
    // Strings met inside functions go after the globals, so the stack is placed at the very end of memory
    stackLow = Math.ceil(top / 65536) * 65536 + (1 << 20);
    for (const w of work) { T = w.T; p = w.p; func(w); }
    if (top > stackLow - 4096) bad('too much text in this program');
    const high = stackLow + STACK, pages = Math.ceil(high / 65536);

    // ---------------------------------------------------------- the module
    const all = [...funcs.values()], mine = all.filter(f => !f.host), hosts = all.filter(f => f.host), types = [], typeId = f => {
      const s = JSON.stringify([[...(f.ret.k === 's' ? [0x7f] : []), ...f.ps.map(x => VT(x.t))], f.ret.k === 'v' || f.ret.k === 's' ? [] : [VT(f.ret)]]); let i = types.indexOf(s); if (i < 0) i = types.push(s) - 1; return i;
    };
    for (const f of mine) if (!f.code) bad(`${f.name} was never written`);
    const imp = hosts.map(f => [...str('env'), ...str(f.name), 0, ...uleb(typeId(f))]), fn = mine.map(f => uleb(typeId(f)));
    const sec = (id, body) => [id, ...uleb(body.length), ...body], chunks = [Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0])];
    const add = b => chunks.push(Uint8Array.from(b));
    add(sec(1, vec(types.map(s => { const [a, r] = JSON.parse(s); return [0x60, ...uleb(a.length), ...a, ...uleb(r.length), ...r]; }))));
    add(sec(2, vec(imp))); add(sec(3, vec(fn))); add(sec(5, [1, 0, ...uleb(pages)]));
    add(sec(6, [1, 0x7f, 1, 0x41, ...sleb(high), 0x0b]));
    add(sec(7, vec([[...str('memory'), 2, 0], [...str('main'), 0, ...uleb(funcs.get('dr_main').id)]])));
    const big = (id, parts) => { const head = uleb(parts.length), n = parts.reduce((a, b) => a + b.length, head.length); add([id, ...uleb(n), ...head]); for (const b of parts) chunks.push(b); };
    big(10, mine.map(f => { const h = uleb(f.code.length), b = new Uint8Array(h.length + f.code.length); b.set(h); b.set(f.code, h.length); return b; }));
    big(11, segs.map(([at, b]) => { const h = [0, 0x41, ...sleb(at), 0x0b, ...uleb(b.length)], o = new Uint8Array(h.length + b.length); o.set(h); o.set(b, h.length); return o; }));
    const bytes = new Uint8Array(chunks.reduce((a, b) => a + b.length, 0)); let at = 0; for (const c of chunks) { bytes.set(c, at); at += c.length; }
    return bytes;
  }

  // Runs a compiled program. `print` gets pieces of text. Says whether it came to its own end.
  // `files` stands in for a disk: names and their bytes
  const DONE = {};
  function run(module, { args = [], input = '', print, limit = Infinity, main = '', files = new Map() }) {
    let mem, at = 0, eof = false, buf = '', printed = 0, heap = 0, stopped = false;
    const enc = new TextEncoder(), dec = new TextDecoder(), src = enc.encode(input), t0 = performance.now(), making = [], open = [null];
    // Text is handled as its bytes, one character each, so cutting it anywhere does no harm
    const u8 = () => new Uint8Array(mem.buffer), toBytes = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
    const fromBytes = b => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return s; };
    const end = a => { const m = u8(), e = m.indexOf(0, a); return e; }, read = a => fromBytes(u8().subarray(a, end(a))), name = a => dec.decode(u8().slice(a, end(a)));
    const flush = () => { if (buf) { print(dec.decode(toBytes(buf), { stream: true })); buf = ''; } };
    const emit = s => { if (making.length) { making[making.length - 1] += s; return; } buf += s; printed += s.length; if (printed > limit) { buf += '\n(stopped: too much output)\n'; throw DONE; } if (buf.length > 4000 || s.includes('\n')) flush(); };
    const die = s => { making.length = 0; stopped = true; if (s) emit(s + '\n'); throw DONE; };
    const room = n => { const a = Math.ceil(heap / 16) * 16; heap = a + n; const more = heap - mem.buffer.byteLength; if (heap > 1.9 * 2 ** 30) die('Out of memory'); if (more > 0) try { mem.grow(Math.ceil(Math.max(more, Math.min(heap / 4, 1 << 26)) / 65536)); } catch { die('Out of memory'); } return a; };
    const keep = s => { const a = room(s.length + 1), m = u8(); m.set(typeof s === 'string' ? toBytes(s) : s, a); m[a + s.length] = 0; return a; };
    const shortest = (x, small) => {
      if (Number.isNaN(x)) return 'nan'; if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf'; if (x === 0) return '0';
      let t; for (let p = 0; p < 15; p++) { t = x.toExponential(p); if ((small ? Math.fround(+t) : +t) === x) break; }
      let [d, e] = t.replace(/^-/, '').split('e'); d = d.replace('.', '').replace(/0+$/, '') || '0'; e = +e; const sign = x < 0 ? '-' : '';
      if (e < -5 || e > 15) return `${sign}${d[0]}${d.length > 1 ? '.' + d.slice(1) : ''}e${e}`;
      if (e < 0) return `${sign}0.${'0'.repeat(-e - 1)}${d}`;
      d = d.padEnd(e + 1, '0'); return sign + d.slice(0, e + 1) + (d.length > e + 1 ? '.' + d.slice(e + 1) : '');
    };
    const fixed = (x, n) => { // exactly half way goes to the even digit, as in C
      if (!Number.isFinite(x)) return shortest(x); n = Math.min(Math.max(Number(n), 0), 50);
      let s = Math.abs(x) >= 1e21 ? BigInt(x) + (n ? '.' + '0'.repeat(n) : '') : x.toFixed(n);
      const all = Math.abs(x) < 1e21 ? x.toFixed(Math.min(n + 45, 100)) : '', rest = all.slice(all.indexOf('.') + 1 + n);
      if (/^50*$/.test(rest) && /[13579]$/.test(s)) { const cut = all.slice(0, all.indexOf('.') + (n ? 1 + n : 0)); if (/[02468]$/.test(cut)) s = cut; }
      return /^-[0.]*$/.test(s) ? s.slice(1) : s;
    };
    const whole = (f, where, line) => { const h = open[Number(f)]; return h || die(`${main && name(where) !== main ? `In ${name(where)}, line` : 'Line'} ${line}: this file isn't open. Opening a file gives 0 when it can't be done`); };
    const join = l => { const b = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of l) { b.set(x, i); i += x.length; } return b; };
    const shut = h => { if (h.out) files.set(h.name, join(h.out)); };
    const put = (h, b) => { if (!h.out) return false; h.out.push(b); return true; };
    const env = {
      text: a => emit(read(a)), num: v => emit(String(v)), unum: v => emit(String(BigInt.asUintN(64, v))), hex: v => emit(BigInt.asUintN(64, v).toString(16).padStart(16, '0')), chr: c => emit(String.fromCharCode(c & 255)),
      dr_ms: () => BigInt(Math.floor(performance.now() - t0) + 1000), is_eof: () => eof ? 1 : 0, dr_ready: () => 0, die: () => die(''),
      dr_line() { if (at >= src.length) { eof = true; return keep(''); } let e = src.indexOf(10, at); if (e < 0) { e = src.length; eof = true; } const b = src.subarray(at, e); at = e + 1; return keep(b); },
      dr_word: (a, i) => keep(i < 0 ? '' : read(a).replace(/^[ \t]+/, '').split(/[ \t]+/)[i] ?? ''), dr_arg: i => keep(enc.encode(args[i] ?? '')),
      strcmp(a, b) { const x = read(a), y = read(b); return x < y ? -1 : x > y ? 1 : 0; },
      atoll: a => { const m = /^\s*[-+]?\d+/.exec(read(a)); return m ? BigInt.asIntN(64, BigInt(m[0].trim().replace('+', ''))) : 0n; },
      outside: (i, n, f, l) => { const file = name(f); die(`${main && file !== main ? `In ${file}, line` : 'Line'} ${l}: position ${i} is outside 0 to ${n - 1n}`); },
      dr_new: n => room(Number(n)), dr_most: n => n > 2147483647n ? die('A list can hold about 2 billion values at most') : n,
      text_open: () => { making.push(''); }, text_close: () => keep(making.pop()),
      dr_length: a => end(a) - a, dr_char: (a, i) => { const k = BigInt(end(a) - a); return i >= 0n && i < k ? u8()[a + Number(i)] << 24 >> 24 : 0; },
      dr_part: (a, i, n) => { const s = read(a); i = Number(i); n = Number(n); if (i < 0) { n += i; i = 0; } return keep(n > 0 ? s.slice(i, i + n) : ''); },
      dr_find: (a, b, from) => read(a).indexOf(read(b), Number(from)), dr_letter: c => keep((c & 255n) === 0n ? '' : String.fromCharCode(Number(c & 255n))),
      dr_dec: x => keep(shortest(x, false)), dr_dec32: x => keep(shortest(x, true)), dr_digits: (x, n) => keep(fixed(x, n)),
      dr_number: a => parseFloat(/^[ \t]*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(read(a))?.[0] ?? '0'),
      round: x => Math.abs(x - Math.trunc(x)) >= 0.5 ? Math.trunc(x) + Math.sign(x) : Math.trunc(x), exp: Math.exp, log: Math.log, sin: Math.sin, cos: Math.cos, pow: Math.pow,
      dr_open(a, how) { const n = name(a), old = files.get(n); if (!n || (how === 0 && !old)) return 0; let i = 1; while (open[i]) i++; if (i > 255) return 0; open[i] = how === 0 ? { name: n, data: old, at: 0 } : { name: n, out: how === 2 && old ? [old] : [] }; if (how) shut(open[i]); return i; },
      dr_file_line(f, w, l) { const h = whole(f, w, l); if (!h.data || h.at >= h.data.length) return keep(''); let e = h.data.indexOf(10, h.at); if (e < 0) e = h.data.length; const b = h.data.subarray(h.at, e > h.at && h.data[e - 1] === 13 ? e - 1 : e); h.at = e + 1; return keep(b); },
      dr_file_more(f, w, l) { const h = whole(f, w, l); return h.data && h.at < h.data.length ? 1 : 0; },
      dr_get(f, w, l, p, n) { const h = whole(f, w, l); if (!h.data) return 0n; const b = h.data.subarray(h.at, h.at + Number(n)); u8().set(b, p); h.at += b.length; return BigInt(b.length); },
      dr_put(f, w, l, p, n) { const h = whole(f, w, l); return n <= 0n || put(h, u8().slice(p, p + Number(n))) ? 1 : 0; }, dr_put_text(f, w, l, a) { put(whole(f, w, l), toBytes(read(a))); },
      dr_close(f, w, l) { shut(whole(f, w, l)); open[Number(f)] = null; return 1; },
      dr_file_size: a => { const b = files.get(name(a)); return BigInt(b ? b.length : -1); }, dr_read_file: a => { const b = files.get(name(a)), z = b ? b.indexOf(0) : 0; return keep(!b ? '' : z < 0 ? b : b.subarray(0, z)); }, dr_write_file(a, b) { const n = name(a); if (!n) return 0; files.set(n, toBytes(read(b))); return 1; },
    };
    const inst = new WebAssembly.Instance(module, { env }); mem = inst.exports.memory; heap = mem.buffer.byteLength;
    try { inst.exports.main(); }
    catch (e) { if (e !== DONE) { stopped = true; making.length = 0; flush(); print(/unreachable|stack/i.test(e.message) ? 'Stopped: a function calls itself too deeply, or a value was impossible\n' : `Stopped: ${/divide|remainder/.test(e.message) ? 'division by zero' : /bounds/.test(e.message) ? 'read outside memory' : e.message}\n`); } }
    for (const h of open) if (h) shut(h);
    flush(); return !stopped;
  }
  return { compile, run, CError };
})();
if (typeof module !== 'undefined') module.exports = CWasm;
