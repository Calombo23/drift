#!/usr/bin/env node
/* driftc: compiler for Drift 2, a language for chess engines.
   source -> lex -> parse -> check + specialise -> C -> gcc/clang -> native program

   node driftc.js build engine.drift -o engine      optimised for this processor
   node driftc.js build engine.drift --pgo bench    also trains on "engine bench"
   node driftc.js build engine.drift --check        bounds checks, for debugging
   node driftc.js run perft.drift 5                 build and run
   node driftc.js c perft.drift                     print the generated C          */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { spawnSync } = require('child_process');

class DriftError extends Error {}
let FILE = '';
const ERRORS = [], TUNES = [], SOURCES = new Map(), NAMES = new Map(), USES = new Map(), TEXTS = new Map(); // USES: which files each file can see. TEXTS: files an editor has open but not saved
// Remember a mistake and carry on, so one run shows them all
const note = e => { if (!(e instanceof DriftError)) throw e; if (!ERRORS.includes(e.message)) ERRORS.push(e.message); if (ERRORS.length >= 20) stopIfWrong(); };
const stopIfWrong = () => { if (ERRORS.length) { const m = ERRORS.splice(0); throw new DriftError(m.join('\n') + (m.length > 1 ? `\n${m.length} mistakes` : '')); } };
const fail = (msg, line) => { throw new DriftError(`${line?.file ?? FILE}:${line?.n ?? line ?? '?'}: ${msg}`); };

// ------------------------------------------------------------ lexer
const KW = new Set('use const enum struct var own shared table startup fn if then else each in to upto while return stop skip end and or not yes no parallel search tune follow when is raw'.split(' '));
const OPS = ['->+', '->-', '->|', '->&', '->^', '->', '<<', '>>', '==', '!=', '<=', '>=', ...'+-*/%&|^~<>()[],.:='];
const JOIN = new Set(['+', '-', '*', '/', '%', '&', '|', '^', '<<', '>>', ',', '==', '!=', '<', '>', '<=', '>=', 'and', 'or', '=', '(', '[']);
// Where the text that starts at i ends, or -1. There may be more text inside its { }, like "{word("a b", 1)}"
function textEnd(s, i) {
  for (; i < s.length && s[i] !== '\n'; i++) {
    if (s[i] === '"') return i;
    if (s.startsWith('{{', i) || s.startsWith('}}', i)) { i++; continue; }
    if (s[i] === '{') { const e = braceEnd(s, i + 1); if (e < 0) return -1; i = e; }
  }
  return -1;
}
function braceEnd(s, i) { for (; i < s.length && s[i] !== '\n'; i++) { if (s[i] === '}') return i; if (s[i] === '"') { const e = textEnd(s, i + 1); if (e < 0) return -1; i = e; } } return -1; }
function lex(src, file, full) {
  const T = [];
  let i = 0, n = 1, depth = 0;
  let bol = 0;
  const push = (t, v) => T.push({ t, v, line: { file, n }, at: i, full, left: i === bol });
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') {
      const last = T[T.length - 1];
      if (!depth && last && last.t !== 'nl' && !(JOIN.has(last.v) && last.t !== 'str')) push('nl');
      n++; i++; bol = i; continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
    let m = /^\d[\d_]*(\.\d+(e[+-]?\d+)?|e[+-]?\d+)/.exec(src.slice(i, i + 90)); // a number with a point, like 0.5 or 1e-8
    if (m) { const v = Number(m[0].replace(/_/g, '')); if (!Number.isFinite(v)) fail('This number is too large', { file, n }); push('dec', v); i += m[0].length; continue; }
    m = /^(0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*)/.exec(src.slice(i, i + 90));
    if (m) { push('num', BigInt(m[0].replace(/_/g, ''))); i += m[0].length; continue; }
    m = /^[A-Za-z_]\w*/.exec(src.slice(i, i + 200));
    if (m) { push(KW.has(m[0]) ? 'kw' : 'name', m[0]); i += m[0].length; continue; }
    if (c === "'") {
      if (src[i + 2] !== "'") fail("A character looks like 'a'", { file, n });
      push('num', BigInt(src.charCodeAt(i + 1))); i += 3; continue;
    }
    if (c === '"') {
      let j = textEnd(src, i + 1); if (j < 0) j = src.indexOf('"', i + 1);
      if (j < 0 || src.slice(i, j).includes('\n')) fail('This text is missing its closing "', { file, n });
      push('str', src.slice(i + 1, j)); i = j + 1; continue;
    }
    const op = OPS.find(o => src.startsWith(o, i));
    if (!op) fail(`Unknown symbol ${c}`, { file, n });
    if (op === '(' || op === '[') depth++;
    if (op === ')' || op === ']') depth--;
    push('op', op); i += op.length;
  }
  push('nl'); push('eof');
  return T;
}

// ------------------------------------------------------------ parser
function parse(T) {
  let p = 0;
  const peek = (n = 0) => T[Math.min(p + n, T.length - 1)];
  const is = (v, n = 0) => (peek(n).t === 'op' || peek(n).t === 'kw') && peek(n).v === v;
  const take = v => is(v) ? T[p++] : null;
  const show = k => k.t === 'nl' ? 'the end of the line' : k.t === 'eof' ? 'the end of the file' : `"${k.v}"`;
  const need = (v, why) => take(v) || fail(`Expected "${v}" ${why}, found ${show(peek())}`, peek().line);
  const name = why => peek().t === 'name' ? T[p++].v : fail(`Expected a name ${why}, found ${show(peek())}`, peek().line);
  const lines = () => { while (peek().t === 'nl') p++; };
  const eol = () => peek().t === 'nl' ? p++ : peek().t === 'eof' || fail(`Didn't expect ${show(peek())} here`, peek().line);
  const list = (close, item) => { const r = []; while (!is(close)) { r.push(item()); if (!take(',')) break; } need(close, 'to close this'); return r; };

  const type = () => { const line = peek().line, id = name('of a type'); if (!take('[')) return { id, dims: [], line }; if (take(']')) return { id, dims: [], grows: true, line }; return { id, dims: list(']', expr), line }; };
  const block = (what, line, stops = ['end']) => {
    const b = [];
    for (;;) {
      lines();
      if (stops.some(s => is(s))) return b;
      if (peek().t === 'eof') fail(`This "${what}" is never closed with "end"`, line);
      b.push(stmt());
    }
  };
  const closed = (what, line) => { const b = block(what, line); p++; eol(); return b; };

  function stmt() {
    const { line } = peek();
    if (take('if')) return ifRest(line);
    if (take('while')) { const c = bin(0); eol(); return { k: 'while', c, body: closed('while', line), line }; }
    if (take('each')) {
      const id = name('after "each"'); need('in', 'after the name');
      const from = bin(0);
      let to = null, open = false;
      if (is('to') || is('upto')) { open = T[p++].v === 'upto'; to = bin(0); }
      eol();
      return { k: 'each', id, from, to, open, body: closed('each', line), line };
    }
    if (take('return')) { const e = peek().t === 'nl' ? null : expr(); eol(); return { k: 'return', e, line }; }
    if (is('stop') || is('skip')) { const k = T[p++].v; eol(); return { k, line }; }
    if (is('raw') || is('var')) { const raw = !!take('raw'); need('var', 'after raw'); const id = name('for the variable'); need(':', 'and a type'); const t = type(); eol(); return { k: 'var', raw, id, t, line }; }
    if (take('when')) {
      const e = bin(0), cases = []; let no = null; eol(); lines();
      while (take('is')) {
        const l = peek().line, vs = [bin(0)]; while (take(',')) vs.push(bin(0));
        if (take('then') && peek().t !== 'nl') { cases.push({ vs, body: [stmt()], line: l }); lines(); continue; }
        eol(); cases.push({ vs, body: block('when', line, ['is', 'else', 'end']), line: l });
      }
      if (!cases.length) fail('A "when" needs lines like: is KNIGHT then ...', line);
      if (take('else')) no = peek().t === 'nl' ? block('when', line) : [stmt()];
      lines(); need('end', 'to close this "when"'); eol();
      return { k: 'when', e, cases, no, line };
    }
    if (take('const')) { const id = name('for the constant'); need('=', 'after the name'); const e = expr(); eol(); return { k: 'const', id, e, line }; }
    if (take('parallel')) { const n = bin(0); const f = name('of a function'), spec = take('[') ? list(']', expr) : []; eol(); return { k: 'parallel', n, f, spec, line }; }
    const e = expr();
    const arrow = ['->', '->+', '->-', '->|', '->&', '->^'].find(o => is(o));
    if (!arrow) {
      if (is('=')) fail('To store a value use an arrow: 5 -> x', line);
      eol(); return { k: 'expr', e, line };
    }
    p++;
    const to = postfix(), t = take(':') ? type() : null;
    eol();
    return { k: 'set', op: arrow.slice(2), e, to, t, line };
  }
  function ifRest(line) {
    const c = bin(0);
    if (take('then') && peek().t !== 'nl') return { k: 'if', c, yes: [stmt()], no: [], line };
    eol();
    const yes = block('if', line, ['end', 'else']);
    let no = [];
    if (take('else')) {
      const l2 = peek().line;
      if (take('if')) return { k: 'if', c, yes, no: [ifRest(l2)], line };
      no = block('else', line);
    }
    p++; eol();
    return { k: 'if', c, yes, no, line };
  }

  function expr() { // value then f(x) then g
    let a = bin(0);
    for (;;) {
      let n = 0;
      while (peek(n).t === 'nl') n++;
      if (!is('then', n)) return a;
      p += n + 1;
      const { line } = peek();
      let f = { k: 'name', id: name('of a function after "then"'), line };
      if (take('[')) f = { k: 'index', of: f, at: list(']', expr), line };
      a = { k: 'call', f, args: [a, ...(take('(') ? list(')', expr) : [])], line };
    }
  }
  // Bit operators bind tighter than comparisons, so  a & b == 0  means (a & b) == 0
  const LV = [['or'], ['and'], ['==', '!=', '<', '>', '<=', '>='], ['|'], ['^'], ['&'], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
  function bin(l) {
    if (l === LV.length) return unary();
    if (l === 2 && is('not')) { const { line } = T[p++]; return { k: 'not', e: bin(2), line }; }
    let a = bin(l + 1);
    for (;;) {
      const op = LV[l].find(o => is(o));
      if (!op) return a;
      const { line } = T[p++];
      a = { k: 'bin', op, a, b: bin(l + 1), line };
    }
  }
  function unary() {
    if (is('-') || is('~')) { const { v, line } = T[p++]; return { k: 'un', op: v, e: unary(), line }; }
    return postfix();
  }
  function postfix() {
    let e = primary();
    for (;;) {
      const { line } = peek();
      if (take('(')) e = { k: 'call', f: e, args: list(')', expr), line };
      else if (take('[')) e = { k: 'index', of: e, at: list(']', expr), line };
      else if (take('.')) e = { k: 'field', of: e, id: name('of a field'), line };
      else return e;
    }
  }
  function primary() {
    const k = T[p++], { line } = k;
    if (k.t === 'num') return { k: 'num', v: k.v, line };
    if (k.t === 'dec') return { k: 'dec', v: k.v, line };
    if (k.t === 'str') {
      if (!/[{}]/.test(k.v)) return { k: 'str', v: k.v, line };
      const parts = []; let rest = k.v, text = ''; // "score {x}"; {{ prints one brace
      while (rest) {
        if (rest.startsWith('{{') || rest.startsWith('}}')) { text += rest[0]; rest = rest.slice(2); continue; }
        if (rest[0] !== '{') { text += rest[0]; rest = rest.slice(1); continue; }
        const end = braceEnd(rest, 1); if (end < 0) fail('A { in text needs a matching }. To print a plain { write {{', line);
        parts.push({ k: 'str', v: text, line }); text = '';
        const saved = [T, p]; T = lex(rest.slice(1, end), line.file); for (const t of T) t.line = line; p = 0;
        parts.push(expr()); if (peek().t !== 'nl') fail(`Didn't expect ${show(peek())} inside the { }`, line);
        [T, p] = saved; rest = rest.slice(end + 1);
      }
      parts.push({ k: 'str', v: text, line });
      return { k: 'str', v: k.v, parts: parts.filter(x => x.k !== 'str' || x.v), line };
    }
    if (k.v === '[' && k.t === 'op') return { k: 'list', xs: list(']', expr), line };
    if (k.t === 'name') return { k: 'name', id: k.v, line };
    if (k.v === 'yes' || k.v === 'no') return { k: 'bool', v: k.v === 'yes', line };
    if (k.v === 'tune' && k.t === 'kw') {
      const number = () => { const neg = take('-'), t = T[p++]; if (t.t !== 'num') fail('tune needs a number, like: tune 85 or tune 85 in 40 to 150', line); return [neg ? -t.v : t.v, neg ?? t, t]; };
      const [v, a, z] = number();
      let lo = v > 0n ? v / 2n : v * 2n, hi = v > 0n ? v * 2n : v / 2n;
      if (v === 0n) { lo = -10n; hi = 10n; }
      if (take('in')) { [lo] = number(); need('to', 'between the two limits'); [hi] = number(); }
      if (lo > v || v > hi || lo === hi) fail(`tune needs limits around ${v}, like: tune ${v} in ${v - 10n} to ${v + 10n}`, line);
      TUNES.push({ v: Number(v), lo: Number(lo), hi: Number(hi), line, full: k.full, at: a.at, end: z.at + String(z.v).length });
      return { k: 'tune', v, id: TUNES.length - 1, line };
    }
    if (k.v === '(' && k.t === 'op') { const e = expr(); need(')', 'to close the bracket'); return e; }
    if (k.v === 'if' && k.t === 'kw') {
      const c = bin(0); need('then', 'after the condition');
      const a = bin(0); need('else', 'so there is always a value');
      return { k: 'pick', c, a, b: bin(0), line };
    }
    p--; fail(`Expected a value, found ${show(k)}`, line);
  }

  function top() {
    const { line } = peek();
    if (take('use')) { const v = T[p++].v; eol(); return { k: 'use', v, line }; }
    if (take('const')) {
      const id = name('for the constant'), t = take(':') ? type() : null;
      need('=', 'after the name'); const e = expr(); eol(); return { k: 'const', id, t, e, line };
    }
    if (take('enum')) { let first = name('in the enum'), id = null; if (take(':')) { id = first; first = name('in the enum'); } const ids = [first]; while (take(',')) ids.push(name('in the enum')); eol(); return { k: 'enum', id, ids, line }; }
    if (take('struct')) {
      const id = name('for the struct'), size = take(':') ? expr() : null, fields = [];
      eol(); lines();
      while (!is('end')) { const f = name('of a field'); need(':', 'and a type'); fields.push([f, type()]); eol(); lines(); }
      p++; eol();
      return { k: 'struct', id, size, fields, line };
    }
    if (is('own') || is('shared') || is('var')) {
      const kind = is('var') ? '' : T[p++].v; need('var', 'here');
      const id = name('for the variable'); need(':', 'and a type'); const t = type();
      if (is('=') && peek(1).v === 'file' && peek(2).t === 'str') { p += 2; const file = T[p++].v; eol(); return { k: 'global', kind, id, t, file, line }; }
      const e = take('=') ? expr() : null; eol();
      return { k: 'global', kind, id, t, e, line };
    }
    if (take('table')) {
      const id = name('for the table'); need('[', 'with the table inputs');
      const ps = list(']', () => { const n = name('of an input'); need(':', 'and a size'); return [n, bin(0)]; });
      need(':', 'and a type'); const t = type(); need('=', 'and a formula'); const e = expr(); eol();
      return { k: 'table', id, ps, t, e, line };
    }
    if (peek().t === 'name' && peek().v === 'test' && peek(1).t === 'str') { p++; const name = T[p++].v; eol(); return { k: 'test', name, body: closed('test', line), line }; }
    if (take('startup')) { eol(); return { k: 'startup', body: closed('startup', line), line }; }
    if (take('fn')) {
      const id = name('for the function');
      const cps = take('[') ? list(']', () => {
        const c = { n: name('of an input') };
        if (take(':')) { const a = bin(0); if (take('to')) { c.from = a; c.to = bin(0); } else c.type = a; }
        return c;
      }) : [];
      need('(', 'before the inputs');
      const ps = list(')', () => { const mut = !!take('var'), n = name('of an input'); need(':', 'and a type'); return { n, mut, t: type() }; });
      const ret = take(':') ? type() : null;
      if (take('=')) { const l = peek().line, e = expr(); eol(); return { k: 'fn', id, cps, ps, ret, body: [{ k: 'return', e, line: l }], line }; }
      eol();
      return { k: 'fn', id, cps, ps, ret, body: closed('fn', line), line };
    }
    if (take('follow')) {
      const id = name('for this'); need('(', 'before the position');
      const b = name('for the position'); need(':', 'and its struct'); const t = type(); need(')', 'after the position'); eol();
      const parts = {}, HOW = { rows: 'expr', start: 'expr', plies: 'expr', changed: 'old', row: 's' };
      for (;;) {
        lines();
        if (take('end')) {
          for (const w in HOW) if (!parts[w]) fail(`"follow" needs a "${w}" part`, line);
          eol(); return { k: 'follow', id, b, t, parts, line };
        }
        const l = peek().line, w = name('of a part');
        if (!HOW[w]) fail(`"follow" has no part called "${w}". It has: ${Object.keys(HOW).join(', ')}`, l);
        if (HOW[w] === 'expr') { parts[w] = { v: bin(0), line: l }; eol(); }
        else { const v = name('here'); eol(); parts[w] = { v, body: closed(w, l), line: l }; }
      }
    }
    if (take('search')) {
      const id = name('for the search'); need('(', 'before the position');
      const b = name('for the position'); need(':', 'and its struct'); const t = type(); need(')', 'after the position'); eol();
      const parts = {};
      for (;;) {
        lines();
        if (take('end')) { eol(); return { k: 'search', id, b, t, parts, line }; }
        if (peek().t === 'eof') fail('This "search" is never closed with "end"', line);
        const l = peek().line, w = name('of a search part');
        if (!SEARCH_PARTS[w]) fail(`A search has no part called "${w}". It can have: ${Object.keys(SEARCH_PARTS).join(', ')}`, l);
        if (parts[w]) fail(`This search already has a "${w}" part`, l);
        const part = { line: l };
        if (w === 'moves') { part.v = name('for the list of moves'); need(':', 'and its struct'); part.t = type(); }
        else if (SEARCH_PARTS[w].move) part.v = name(`for the move, like "${w} m"`);
        else if (SEARCH_PARTS[w].exprs) {
          part.v = [bin(0)]; while (take(',')) part.v.push(bin(0));
          if (part.v.length !== SEARCH_PARTS[w].exprs) fail(w === 'memory' ? 'memory needs a key and a size, like: memory b.key, 1 << 20' : `${w} needs one number`, l);
          eol(); parts[w] = part; continue;
        }
        eol();
        part.body = closed(w, l);
        parts[w] = part;
      }
    }
    fail(`Expected a declaration (fn, struct, table, var, search...), found ${show(peek())}`, line);
  }
  const out = [];
  for (;;) {
    lines();
    if (peek().t === 'eof') return out;
    const from = p;
    try { out.push(top()); } catch (e) { // carry on at the next declaration
      note(e);
      const begins = k => k.left && (k.t === 'kw' ? k.v !== 'end' && k.v !== 'else' : k.v === 'test');
      if (p === from) p++;
      while (peek().t !== 'eof' && !begins(peek())) p++;
    }
  }
}

function load(file, seen = new Set()) {
  file = path.resolve(file);
  const me = path.basename(file);
  if (seen.has(file)) return [];
  seen.add(file);
  if (!TEXTS.has(file) && !fs.existsSync(file)) throw new DriftError(`Can't find ${file}`);
  const sees = new Set(); USES.set(me, sees);
  const text = TEXTS.get(file) ?? fs.readFileSync(file, 'utf8'); SOURCES.set(me, text);
  return parse(lex(text, me, file))
    .map(d => ({ ...d, dir: path.dirname(file) })).flatMap(d => {
      if (d.k !== 'use') return [d];
      const full = path.resolve(path.dirname(file), d.v);
      if (!fs.existsSync(full)) { try { fail(`Can't find "${d.v}"${fs.existsSync(full + '.drift') ? `. Did you mean "${d.v}.drift"?` : ''}`, d.line); } catch (e) { note(e); } return []; }
      const out = load(full, seen), other = path.basename(d.v);
      sees.add(other); for (const x of USES.get(other) ?? []) sees.add(x);
      return out;
    });
}

// ------------------------------------------------------------ search
// A "search" describes a game. It becomes ordinary functions: some that walk the tree, and one per part.
const SEARCH_PARTS = {
  moves: { must: 'to list the legal moves' }, play: { must: 'to make a move', move: true },
  leaf: { must: 'to score a position at full depth' }, none: { must: 'to score a position with no moves' },
  order: { move: true }, possible: { move: true }, cut: {}, drop: { move: true }, drop_rest: {}, reduce: { move: true }, learn: { move: true },
  draw: {}, check: {}, estimate: {}, extend: {}, pass: {},
  memory: { exprs: 2 }, win: { exprs: 1 }, halt: {}, begin: {}, report: {},
};
// "follow" keeps the first layer of a neural network up to date. It never trusts the play code:
// it compares positions and works out which rows to add and subtract, so it can't drift out of step.
function expandFollow(d, check) {
  const { id, b, parts: P, line } = d, S = d.t.id;
  const src = `
own var ${id}_sum: i16[PLIES, 2, WIDTH_]
own var ${id}__b: ${S}[PLIES]
own var ${id}__ok: bool[PLIES]
fn ${id}__changed(${b}: ${S}, ${P.changed.v}: ${S}): bits
end
fn ${id}__row[who: int](${b}: ${S}, ${P.row.v}: int): int
end
fn ${id}__fresh[who: int](b: ${S}, var out: i16[WIDTH_])
  START_ -> out
  each s in ~bits(0)
    ${id}__row[who](b, s) -> r
    if r >= 0 then ROWS_[r] ->+ out
  end
end
fn ${id}__apply[who: int](b: ${S}, from: int, ply: int, diff: bits)
  raw var add: int[64]
  raw var sub: int[64]
  0 -> na
  0 -> ns
  each s in diff
    ${id}__row[who](${id}__b[from], s) -> x
    ${id}__row[who](b, s) -> y
    if x != y
      if x >= 0
        x -> sub[ns]
        1 ->+ ns
      end
      if y >= 0
        y -> add[na]
        1 ->+ na
      end
    end
  end
  if na == 1 and ns == 1
    ${id}_sum[from, who] + ROWS_[add[0]] - ROWS_[sub[0]] -> ${id}_sum[ply, who]
  else if na == 1 and ns == 2
    ${id}_sum[from, who] + ROWS_[add[0]] - ROWS_[sub[0]] - ROWS_[sub[1]] -> ${id}_sum[ply, who]
  else if na == 2 and ns == 2
    ${id}_sum[from, who] + ROWS_[add[0]] + ROWS_[add[1]] - ROWS_[sub[0]] - ROWS_[sub[1]] -> ${id}_sum[ply, who]
  else
    0 -> i
    0 -> j
    from -> old   # where the last step left its result
    while na - i >= 2 and ns - j >= 2
      ${id}_sum[old, who] + ROWS_[add[i]] + ROWS_[add[i + 1]] - ROWS_[sub[j]] - ROWS_[sub[j + 1]] -> ${id}_sum[ply, who]
      2 ->+ i
      2 ->+ j
      ply -> old
    end
    if na - i >= 1 and ns - j >= 2
      ${id}_sum[old, who] + ROWS_[add[i]] - ROWS_[sub[j]] - ROWS_[sub[j + 1]] -> ${id}_sum[ply, who]
      1 ->+ i
      2 ->+ j
      ply -> old
    end
    while na - i >= 1 and ns - j >= 1
      ${id}_sum[old, who] + ROWS_[add[i]] - ROWS_[sub[j]] -> ${id}_sum[ply, who]
      1 ->+ i
      1 ->+ j
      ply -> old
    end
    while i < na
      ${id}_sum[old, who] + ROWS_[add[i]] -> ${id}_sum[ply, who]
      1 ->+ i
      ply -> old
    end
    while j < ns
      ${id}_sum[old, who] - ROWS_[sub[j]] -> ${id}_sum[ply, who]
      1 ->+ j
      ply -> old
    end
    if old != ply then ${id}_sum[old, who] -> ${id}_sum[ply, who]
  end
end
fn ${id}_at(b: ${S}, ply: int)
  ply -> from
  0 -> diff: bits
  64 -> n
  if ${id}__ok[ply]
    ${id}__changed(b, ${id}__b[ply]) -> diff
    if diff == 0 then return
    count(diff) -> n
  end
  if ply > 0
    if ${id}__ok[ply - 1]
      ${id}__changed(b, ${id}__b[ply - 1]) -> d
      if count(d) <= n
        d -> diff
        count(d) -> n
        ply - 1 -> from
      end
    end
  end
  if n > 14
    ${id}__fresh[0](b, ${id}_sum[ply, 0])
    ${id}__fresh[1](b, ${id}_sum[ply, 1])
  else
    ${id}__apply[0](b, from, ply, diff)
    ${id}__apply[1](b, from, ply, diff)
  end
  b -> ${id}__b[ply]
  yes -> ${id}__ok[ply]
  ${check ? `${id}__verify[0](b, ply)
  ${id}__verify[1](b, ply)` : ''}
end
${check ? `fn ${id}__verify[who: int](b: ${S}, ply: int)
  var t: i16[WIDTH_]
  ${id}__fresh[who](b, t)
  if sum(abs(t - ${id}_sum[ply, who])) != 0
    say("${line.file}:${line.n}: ${id} is out of step. Does \\"changed\\" report every square whose row differs?")
    crash()
  end
end` : ''}
`.replaceAll('\\"', "'");
  const T = lex(src, line.file);
  for (const t of T) t.line = line;
  const swap = { PLIES: P.plies.v, ROWS_: P.rows.v, START_: P.start.v };
  const fill = x => {
    if (Array.isArray(x)) return x.map(fill);
    if (!x || typeof x !== 'object' || x === line) return x;
    if (x.k === 'name' && x.id === 'WIDTH_') return { k: 'width', of: P.start.v, line };
    if (x.k === 'name' && swap[x.id]) return swap[x.id];
    for (const k in x) x[k] = fill(x[k]);
    return x;
  };
  const out = fill(parse(T));
  for (const f of out) for (const w of ['changed', 'row']) if (f.id === `${id}__${w}`) { f.body = P[w].body; f.line = P[w].line; }
  return out;
}
const NO_CUT = '-2147483647', BIG = '2000000000';
function expandSearch(d, decls) {
  const { id, b, parts: P, line } = d, S = d.t.id;
  for (const [w, r] of Object.entries(SEARCH_PARTS)) if (r.must && !P[w]) fail(`This search needs a "${w}" part ${r.must}`, line);
  if (P.memory && !P.win) fail('A search with "memory" also needs "win": the score above which a score means a forced win', P.memory.line);
  const L = P.moves.t.id, list = decls.find(x => x.k === 'struct' && x.id === L) ?? fail(`"${L}" must be a struct`, P.moves.line);
  const m = list.fields.find(f => f[0] === 'm')?.[1], size = m?.dims[0];
  if (!size || !list.fields.some(f => f[0] === 'n')) fail(`${L} needs two fields: "n", how many moves, and "m", an array of moves`, P.moves.line);
  if (P.memory && !['u8', 'u16'].includes(m.id)) fail(`"memory" keeps moves in 16 bits, so ${L}.m must be u8 or u16`, P.memory.line);
  if (P.drop_rest && !(P.drop && P.order)) fail('"drop_rest" works together with "drop" and "order", so the search needs both', P.drop_rest.line);
  if (P.possible && !P.memory) fail('"possible" is about the remembered move, so the search also needs "memory"', P.possible.line);
  const on = (w, code) => P[w] ? code : '', sorted = P.order || P.memory;
  // What each part can see: [name, type] pairs become its inputs
  const known = [...(P.check ? ['checked: bool'] : []), ...(P.estimate ? ['static: int'] : [])];
  const knownArgs = [...(P.check ? ['checked'] : []), ...(P.estimate ? ['static'] : [])];
  const at = ['depth: int', 'ply: int', 'alpha: int', 'beta: int'], v = w => `${P[w]?.v}: int`;
  const SEES = {
    moves: [`var ${P.moves.v}: ${L}`], play: [v('play'), 'ply: int'], leaf: at, none: ['ply: int', ...(P.check ? ['checked: bool'] : [])],
    order: [v('order'), 'ply: int'], possible: [v('possible'), 'ply: int'], cut: [...at, ...known], drop: [v('drop'), 'nth: int', 'best: int', ...at, ...known],
    drop_rest: ['nth: int', 'best: int', ...at, ...known],
    reduce: [v('reduce'), 'nth: int', ...at, ...known], learn: [v('learn'), 'good: bool', 'refuter: int', 'depth: int', 'ply: int'],
    draw: ['ply: int'], check: [], estimate: ['ply: int'], extend: ['depth: int', 'ply: int', 'known: int', ...(P.check ? ['checked: bool'] : [])], pass: [...at, ...known],
  };
  const GIVES = { leaf: 'int', none: 'int', order: 'int', possible: 'bool', cut: 'int', drop: 'bool', drop_rest: 'int', reduce: 'int', draw: 'bool', check: 'bool', estimate: 'int', extend: 'int', pass: 'bool' };
  const LAST = { possible: 'no', cut: NO_CUT, drop: 'no', drop_rest: BIG, reduce: '0', extend: '0', draw: 'no', pass: 'no' };
  const hooks = Object.entries(SEES).filter(([w]) => P[w]).map(([w, sees]) =>
    `fn ${id}__${w}[us: 0 to 1, pv: int](${w === 'play' || w === 'pass' ? 'var ' : ''}${[`${b}: ${S}`, ...sees].join(', ')})${GIVES[w] ? ': ' + GIVES[w] : ''}\n${LAST[w] ? `return ${LAST[w]}\n` : ''}end`).join('\n');
  const ask = (w, ...args) => `${id}__${w}[us, pv](${['b', ...args].join(', ')})`;
  const walk = (us, pv, args) => `-${id}__walk[${us}, how, ${pv}](next, ${args})`;
  const make_list = `#~ sorting the moves
  0 -> l.n
  ${ask('moves', 'l')}
  int(l.n) -> n
  ${sorted ? `if how != MINIMAX
    each i in 0 upto n
      int(l.m[i]) -> m
      ${P.order ? `${ask('order', 'm', 'ply')}` : '0'} -> s[i]
      ${on('memory', 'if m == hint and hint != 0 then 1 << 30 -> s[i]')}
    end
  end` : ''}
  #~`;
  const src = `
struct ${id}__Entry: 16
  key: u64
  score: i32
  move: u16
  depth: i8
  bound: u8
end
own var ${id}_move: int
own var ${id}_nodes: u64
own var ${id}_cuts: u64
own var ${id}_thread: int
var ${id}_lines: int = 1                # how many different best moves to look for
own var ${id}_line: int = 1             # the one being searched or reported, 1 is the best
own var ${id}__taken: int[256]
own var ${id}__scores: int[256]
own var ${id}__tick: u32
shared var ${id}_stop: bool
shared var ${id}_total: u64
var ${id}__start: i64
var ${id}__soft: i64
var ${id}__hard: i64
var ${id}__depth: int
var ${id}__job: ${S}
var ${id}__answer: int
var ${id}__score: int
${hooks}
${on('memory', `shared var ${id}__tt: ${id}__Entry[TT_SIZE]
fn ${id}__key(${b}: ${S}): u64
end
var ${id}__slots: u64 = TT_SIZE
fn ${id}__slot(b: ${S}): int = int(mulhi(${id}__key(b), ${id}__slots))
# Gives the memory this many megabytes. Says how many it really has now: in a browser the size is fixed
fn ${id}_memory(mb: int): int
  u64(clamp(mb, 1, 16384)) << 16 -> want
  if want != ${id}__slots
    __resize(${id}__tt, ${id}__slots, want) -> ${id}__slots
    ${id}_forget()                     # touches all of it now, so the search doesn't have to wait for it
  end
  return int(${id}__slots >> 16)
end
fn ${id}_recall(b: ${S}): int
  ${id}__slot(b) -> at
  return if ${id}__tt[at].key == ${id}__key(b) and ${id}__tt[at].bound != 0 then int(${id}__tt[at].move) else 0
end
fn ${id}_forget()
  __clear(${id}__tt, ${id}__slots)
end`)}
${on('halt', `fn ${id}__halt(): bool
  return no
end`)}
${on('begin', `fn ${id}__begin(thread: int)
end`)}
${on('report', `fn ${id}__report(${b}: ${S}, depth: int, score: int, move: int, nodes: u64, ms: i64)
end`)}
fn ${id}__clock()
  if ${id}_thread != 0 then return
  if ${id}__hard >= 0 and clock_ms() - ${id}__start >= ${id}__hard then yes -> ${id}_stop
  ${on('halt', `if ${id}__halt() then yes -> ${id}_stop`)}
end
fn ${id}[us: 0 to 1, how: int](b: ${S}, depth: int): int
  0 -> ${id}_move
  0 -> ${id}_nodes
  0 -> ${id}_cuts
  0 -> ${id}_thread
  -1 -> ${id}__hard
  no -> ${id}_stop
  ${on('begin', `${id}__begin(0)`)}
  return ${id}__walk[us, how, 1](b, -${BIG}, ${BIG}, depth, 0, yes)
end
fn ${id}_deepen[us: 0 to 1, how: int](b: ${S}, depth: int, soft: i64, hard: i64, threads: int): int
  clock_ms() -> ${id}__start
  soft -> ${id}__soft
  hard -> ${id}__hard
  depth -> ${id}__depth
  b -> ${id}__job
  0 -> ${id}__answer
  0 -> ${id}__score
  0 -> ${id}_total
  no -> ${id}_stop
  parallel threads ${id}__worker[us, how]
  ${id}__answer -> ${id}_move
  return ${id}__score
end
fn ${id}__worker[us: 0 to 1, how: int](thread: int)
  thread -> ${id}_thread
  0 -> ${id}_nodes
  0 -> ${id}_cuts
  0 -> ${id}_move
  0 -> ${id}__tick
  ${on('begin', `${id}__begin(thread)`)}
  0 -> ${id}__scores
  1 -> ${id}_line
  each depth in 1 + (thread & 1) to ${id}__depth
    0 -> found
    each k in 0 upto clamp(${id}_lines, 1, 256)
      k + 1 -> ${id}_line
      if k > 0 then 0 -> ${id}_move
      ${id}__look[us, how](depth, ${id}__scores[k]) -> v
      if ${id}_stop then stop
      if k > 0 and ${id}_move == 0 then stop      # no moves left
      v -> ${id}__scores[k]
      ${id}_move -> ${id}__taken[k]
      1 ->+ found
    end
    1 -> ${id}_line
    if found == 0 then stop
    each i in 1 upto found             # best first
      i -> at
      while at > 0
        if ${id}__scores[at - 1] >= ${id}__scores[at] then stop
        ${id}__scores[at] -> score
        ${id}__taken[at] -> m
        ${id}__scores[at - 1] -> ${id}__scores[at]
        ${id}__taken[at - 1] -> ${id}__taken[at]
        score -> ${id}__scores[at - 1]
        m -> ${id}__taken[at - 1]
        1 ->- at
      end
    end
    ${id}__taken[0] -> ${id}_move
    if thread == 0
      ${id}__scores[0] -> ${id}__score
      ${id}_move -> ${id}__answer
      clock_ms() - ${id}__start -> ms
      ${on('report', `if not ${id}_stop
        each k in 0 upto found
          k + 1 -> ${id}_line
          ${id}__report(${id}__job, depth, ${id}__scores[k], ${id}__taken[k], ${id}_nodes, ms)
        end
        1 -> ${id}_line
      end`)}
      if ms > ${id}__soft then stop
    end
    if ${id}_stop then stop
  end
  if thread == 0
    if ${id}__answer == 0 then ${id}_move -> ${id}__answer
    yes -> ${id}_stop
  end
  ${id}_nodes ->+ ${id}_total
end
fn ${id}__look[us: 0 to 1, how: int](depth: int, last_score: int): int
  -${BIG} -> low
  ${BIG} -> high
  25 -> gap
  if how == PVS and depth >= 5       # expect a score close to the last one, and look again if that was wrong
    last_score - gap -> low
    last_score + gap -> high
  end
  while yes
    ${id}__walk[us, how, 1](${id}__job, low, high, depth, 0, yes) -> v
    if ${id}_stop then return v
    if v <= low and low > -${BIG}
      (if gap > 400 then -${BIG} else v - gap) -> low
    else if v >= high and high < ${BIG}
      (if gap > 400 then ${BIG} else v + gap) -> high
    else
      return v
    end
    gap * 3 -> gap
  end
  return 0
end
fn ${id}__is_taken(m: int): bool
  each i in 0 upto ${id}_line - 1
    if ${id}__taken[i] == m then return yes
  end
  return no
end
fn ${id}__walk[us: 0 to 1, how: int, pv: int](b: ${S}, alpha: int, beta: int, full: int, ply: int, may_pass: bool): int
  1 ->+ ${id}_nodes
  if full <= 0 then return ${ask('leaf', 'full', 'ply', 'alpha', 'beta')}
  1 ->+ ${id}__tick
  if ${id}__tick & 255 == 0 then ${id}__clock()
  if ${id}_stop then return 0
  full -> depth
  alpha -> a
  0 -> hint
  ${on('draw', `if how != MINIMAX and ply > 0
    if ${ask('draw', 'ply')} then return 0
  end`)}
  # Before the hash table is read: its entry is still on the way from memory, so this fills the wait
  ${on('check', `${ask('check')} -> checked`)}
  ${on('estimate', `0 -> static
  if how != MINIMAX and pv == 0${P.check ? ' and not checked' : ''} then ${ask('estimate', 'ply')} -> static`)}
  ${on('memory', `#~ reading the hash table
  ${id}__key(b) -> key
  ${id}__slot(b) -> at
  if how != MINIMAX
    if ${id}__tt[at].key == key and ${id}__tt[at].bound != 0
      int(${id}__tt[at].move) -> hint
      if pv == 0 and ${id}__tt[at].depth >= depth
        int(${id}__tt[at].score) -> v
        if v > WIN then ply ->- v
        if v < -WIN then ply ->+ v
        ${id}__tt[at].bound -> bd
        if bd == 1 or (bd == 2 and v >= beta) or (bd == 3 and v <= a) then return v
      end
    end
  end`)}
  #~
  ${on('extend', `if how != MINIMAX then ${ask('extend', 'depth', 'ply', 'hint', ...(P.check ? ['checked'] : []))} ->+ depth`)}
  ${on('cut', `if how != MINIMAX and pv == 0
    ${ask('cut', 'depth', 'ply', 'alpha', 'beta', ...knownArgs)} -> c
    if c != ${NO_CUT} then return c
  end`)}
  ${on('pass', `if how != MINIMAX and pv == 0
    if may_pass and depth >= 3
      b -> next
      if ${id}__pass[us, pv](${['next', 'depth', 'ply', 'alpha', 'beta', ...knownArgs].join(', ')})
        ${walk('1 - us', 0, '-beta, 1 - beta, depth - 3 - depth / 4, ply + 1, no')} -> v
        if v >= beta and not ${id}_stop then return ${P.win ? 'min(v, WIN)' : 'v'}
      end
    end
  end`)}
  raw var l: ${L}
  ${sorted ? 'raw var s: i32[(LIST_SIZE + 15) / 16 * 16]' : ''}
  ${P.possible ? `no -> early                          # the remembered move comes first. Often no others are needed
  if how != MINIMAX and hint != 0 and not (pv == 1 and ply == 0 and ${id}_line > 1) then ${ask('possible', 'hint', 'ply')} -> early
  1 -> n
  if early
    hint -> l.m[0]
    0 -> s[0]
  else
    ${make_list}
    if n == 0 then return ${ask('none', 'ply', ...(P.check ? ['checked'] : []))}
  end` : `${make_list}
  if n == 0 then return ${ask('none', 'ply', ...(P.check ? ['checked'] : []))}`}
  -${BIG} -> best
  0 -> best_move
  ${on('drop_rest', 'no -> swept')}
  ${P.possible ? `-1 -> i
  while yes
    1 ->+ i
    if i >= n
      if not early then stop
      no -> early
      ${make_list}
      each j in 0 upto n               # it has been tried: put it where it would have been
        if int(l.m[j]) == hint
          l.m[0] -> l.m[j]
          s[0] -> s[j]
          hint -> l.m[0]
          stop
        end
      end
      if n <= 1 then stop
    end` : P.drop_rest ? `-1 -> i                        # not "each": the list can get shorter on the way
  while i + 1 < n
    1 ->+ i` : 'each i in 0 upto n'}
    ${sorted ? `if how != MINIMAX
      #~ picking the next move
      __highest(s, i, n) -> top
      l.m[top] -> hold
      l.m[i] -> l.m[top]
      s[i] -> s[top]
      hold -> l.m[i]
      #~
    end` : ''}
    int(l.m[i]) -> m
    0 -> r
    no -> again                        # looking for the second best move or a later one
    if pv == 1 and how != MINIMAX
      if ply == 0 and ${id}_line > 1
        if ${id}__is_taken(m) then skip
        yes -> again
      end
    end
    if how != MINIMAX
      ${on('drop', `if i > 0 and not again
        if ${ask('drop', 'm', 'i', 'best', 'depth', 'ply', 'a', 'beta', ...knownArgs)}
          1 ->+ ${id}_cuts
          ${on('drop_rest', `if not swept                  # throw away many at once, instead of one by one
            ${ask('drop_rest', 'i', 'best', 'depth', 'ply', 'a', 'beta', ...knownArgs)} -> above
            if above < ${BIG}
              yes -> swept
              #~ dropping the rest
              i + 1 -> kept
              each j in i + 1 upto n
                l.m[j] -> l.m[kept]
                s[j] -> s[kept]
                (if s[j] > above then 0 else 1) ->+ kept
              end
              n - kept ->+ ${id}_cuts
              kept -> n
              #~
            end
          end`)}
          skip
        end
      end`)}
      ${on('reduce', `if i > 0 then max(min(${ask('reduce', 'm', 'i', 'depth', 'ply', 'a', 'beta', ...knownArgs)}, depth - 2), 0) -> r`)}
    end
    #~ copying the position
    b -> next
    #~
    ${id}__play[us, pv](next, m, ply)
    ${on('memory', `if how != MINIMAX then prefetch(${id}__tt[${id}__slot(next)])`)}
    0 -> v
    if how == MINIMAX
      ${walk('1 - us', 0, `-${BIG}, ${BIG}, depth - 1, ply + 1, no`)} -> v
    else if how == ALPHABETA
      ${walk('1 - us', 0, '-beta, -a, depth - 1 - r, ply + 1, yes')} -> v
      if r > 0 and v > a then ${walk('1 - us', 0, '-beta, -a, depth - 1, ply + 1, yes')} -> v
    else if i == 0
      ${walk('1 - us', 'pv', '-beta, -a, depth - 1, ply + 1, yes')} -> v
    else
      ${walk('1 - us', 0, '-a - 1, -a, depth - 1 - r, ply + 1, yes')} -> v
      if v > a and r > 0 then ${walk('1 - us', 0, '-a - 1, -a, depth - 1, ply + 1, yes')} -> v
      if pv == 1
        if v > a and v < beta then ${walk('1 - us', 1, '-beta, -a, depth - 1, ply + 1, yes')} -> v
      end
    end
    if ${id}_stop then return 0
    if v > best
      v -> best
      if ply == 0 and (v > a or i == 0) then m -> ${id}_move
      if how != MINIMAX and v > a
        v -> a
        m -> best_move
        if a >= beta
          n - i - 1 ->+ ${id}_cuts
          ${on('learn', `${ask('learn', 'm', 'yes', 'm', 'depth', 'ply')}
          each j in 0 upto i
            ${ask('learn', 'int(l.m[j])', 'no', 'm', 'depth', 'ply')}
          end`)}
          stop
        end
      end
    end
  end
  ${on('memory', `if how != MINIMAX and not (pv == 1 and ply == 0 and ${id}_line > 1)
    best -> v
    if v > WIN then ply ->+ v
    if v < -WIN then ply ->- v
    #~ writing to the hash table
    if best_move != 0 or ${id}__tt[at].key != key then best_move -> ${id}__tt[at].move
    key -> ${id}__tt[at].key
    v -> ${id}__tt[at].score
    depth -> ${id}__tt[at].depth
    (if best >= beta then 2 else if best_move != 0 then 1 else 3) -> ${id}__tt[at].bound
  end`)}
  return best
end
`;
  const T = lex(src, line.file);
  // "#~ name" starts a part with a name of its own, for "speed"
  const names = []; src.split('\n').forEach((x, i) => { const m = /^\s*#~ ?(.*)/.exec(x); names[i + 1] = m ? m[1] && { ...line, part: m[1] } : names[i]; });
  for (const t of T) t.line = names[t.line.n] || line;
  const swap = { LIST_SIZE: size, TT_SIZE: P.memory?.v[1], WIN: P.win?.v[0] };
  const fill = x => {
    if (Array.isArray(x)) return x.map(fill);
    if (!x || typeof x !== 'object' || x.file) return x;
    if (x.k === 'name' && swap[x.id]) return swap[x.id];
    for (const k in x) x[k] = fill(x[k]);
    return x;
  };
  const out = fill(parse(T));
  for (const f of out) {
    const w = f.k === 'fn' && f.id.startsWith(id + '__') && f.id.slice(id.length + 2);
    if (w === 'key') f.body = [{ k: 'return', e: P.memory.v[0], line: P.memory.line }];
    else if (P[w]?.body) { f.body = [...P[w].body, ...f.body]; f.line = P[w].line; }
  }
  return out;
}

// ------------------------------------------------------------ types
const CT = { i8: 'int8_t', i16: 'int16_t', i32: 'int32_t', i64: 'int64_t', u8: 'uint8_t', u16: 'uint16_t', u32: 'uint32_t', u64: 'uint64_t', bits: 'uint64_t', bool: 'bool', text: 'const char*', lit: 'int64_t', f32: 'float', f64: 'double', dlit: 'double' };
const BITS = { i8: 8, i16: 16, i32: 32, i64: 64, u8: 8, u16: 16, u32: 32, u64: 64, bits: 64, bool: 1, f32: 32, f64: 64 };
const SIGNED = new Set(['i8', 'i16', 'i32', 'i64']);
const isArr = t => !!t?.dims, isStruct = t => !!t?.struct, isList = t => !!t?.list, isDec = t => t === 'f32' || t === 'f64' || t === 'dlit', isInt = t => typeof t === 'string' && t !== 'text' && t !== 'void';
const tname = t => t === 'lit' ? 'a number' : t === 'dlit' ? 'a number with a point' : t === 'f64' ? 'decimal' : isList(t) ? `${tname(t.list)}[]` : t === 'i32' ? 'int' : typeof t === 'string' ? t : isArr(t) ? `${tname(t.of)}[${t.dims.join(', ')}]` : t.struct;
const sameT = (a, b) => tname(a) === tname(b);
const lname = t => `L_${isStruct(t.list) ? t.list.struct : t.list}`;
const cdecl = (t, n) => isList(t) ? `${lname(t)} ${n}` : isArr(t) ? `${cdecl(t.of, '')}${n}${t.dims.map(d => `[${d}]`).join('')}` : `${isStruct(t) ? t.struct : CT[t]} ${n}`;
const wrap = (v, t) => t === 'lit' ? v : t === 'bool' ? (v ? 1n : 0n) : SIGNED.has(t) ? BigInt.asIntN(BITS[t], v) : BigInt.asUintN(BITS[t], v);
const PLAIN = new Set(['i32', 'u32', 'i64', 'u64', 'bits', 'lit', 'text', 'void', 'f32', 'f64', 'dlit']);
const promote = t => typeof t !== 'string' || PLAIN.has(t) ? t : 'i32'; // small numbers and enums calculate as int
const num = v => {
  if (v >= -(2n ** 31n) && v < 2n ** 31n) return v < 0n ? `(${v})` : `${v}`;
  if (v < 0n) return `((int64_t)0x${BigInt.asUintN(64, v).toString(16)}ULL)`;
  return v < 2n ** 63n ? `0x${v.toString(16)}LL` : `0x${v.toString(16)}ULL`;
};

const dnum = (v, t) => { const s = String(v), c = /[.e]/.test(s) ? s : s + '.0'; return `${v < 0 || Object.is(v, -0) ? '(' : ''}${c}${t === 'f32' ? 'f' : ''}${v < 0 || Object.is(v, -0) ? ')' : ''}`; };
const cstr = s => JSON.stringify(s);

// The closest known word to a misspelt one
const closest = (word, options) => {
  let best = '', score = Math.min(3, Math.ceil(word.length / 2));
  for (const o of options) {
    if (o.includes('__') || Math.abs(o.length - word.length) >= score) continue;
    let old = [], row = [...Array(o.length + 1).keys()];
    for (let i = 1; i <= word.length; i++) {
      const next = [i];
      for (let j = 1; j <= o.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (word[i - 1] !== o[j - 1]), i > 1 && j > 1 && word[i - 1] === o[j - 2] && word[i - 2] === o[j - 1] ? old[j - 2] + 1 : 99); // two letters swapped count as one slip
      old = row; row = next;
    }
    if (row[o.length] < score) { score = row[o.length]; best = o; }
  }
  return best ? `. Did you mean "${best}"?` : '';
};

// ------------------------------------------------------------ checker + C generator
function compile(decls, opt = {}) {
  const HOW = ['MINIMAX', 'ALPHABETA', 'PVS'], searches = decls.filter(d => d.k === 'search');
  // Tests become functions, but only when asked for, and only those of the file itself
  const tests = opt.test || opt.info ? decls.filter(d => d.k === 'test' && d.line.file === FILE) : []; decls = decls.filter(d => d.k !== 'test');
  if (opt.test) opt.test = tests.map(d => ({ name: d.name, file: d.line.file, line: d.line.n }));
  decls.push(...tests.map((d, i) => ({ k: 'fn', id: `test__${i}`, cps: [], ps: [], ret: null, body: d.body, line: d.line })));
  decls = decls.flatMap(d => d.k === 'search' ? expandSearch(d, decls) : d.k === 'follow' ? expandFollow(d, opt.check) : [d]);
  const enums = new Map(), structs = new Map(), consts = new Map(), globals = new Map(), fns = new Map(), done = new Map(), queue = [];
  const protos = [], bodies = [], heads = [], owns = [], init = [], roots = []; // roots: where the program keeps text and lists
  let uid = 0, fn = null, usesPar = false;
  const wide = i => { opt.simd = true; return i; }; // the program has SIMD loops
  const known = new Map();
  // Words that came later. A program that already has a function with such a name keeps its own
  const SOFT = new Set('check sqrt exp log sin cos pow round floor ceil digits part find letter split length add insert remove clear resize read_file write_file file_size open_read open_write open_add close read_bytes write_bytes say_to write_to'.split(' '));
  const ownFn = (id, line) => fns.has(id) && (!SOFT.has(id) || !line?.file || known.get(id)?.file === line.file || !!USES.get(line.file)?.has(known.get(id)?.file));
  const define = (id, line) => { if (known.has(id) || (BUILTIN[id] && !SOFT.has(id)) || TYPES[id]) fail(`"${id}" is already defined ${known.has(id) ? `in ${known.get(id)?.file}, line ${known.get(id)?.n}` : 'by Drift itself'}. Pick another name`, line); known.set(id, line); };
  // A text that was never given a value is empty text, like numbers start at zero. In memory it is no address at all
  const txt = c => opt.web || /^"/.test(c) ? c : `dr_text(${c})`;
  const TYPES = { int: 'i32', decimal: 'f64', ...Object.fromEntries(['i8', 'i16', 'i32', 'i64', 'u8', 'u16', 'u32', 'u64', 'bits', 'bool', 'text', 'f32', 'f64'].map(x => [x, x])) };

  const K = (v, t = 'lit') => { v = wrap(v, t); return { t, k: v, c: t === 'lit' || t === 'bool' ? num(v) : `(${CT[t]})${num(v)}` }; };
  const DK = (v, t = 'dlit') => { if (t === 'f32') v = Math.fround(v); return { t, d: v, c: dnum(v, t) }; }; // a decimal number that is already known
  const isKnown = r => r.k !== undefined || r.d !== undefined || (r.t === 'text' && /^"/.test(r.c));
  // Does it hold text or lists? Then memory must be looked through, and its bytes mean nothing in a file
  const holds = (t, what) => what(t) || (isArr(t) ? holds(t.of, what) : isStruct(t) ? [...structs.get(t.struct).values()].some(f => holds(f, what)) : isList(t) ? holds(t.list, what) : false);
  const hasList = t => holds(t, isList), hasText = t => holds(t, x => x === 'text' || isList(x));
  const LIB = opt.web ? 'static' : 'static __attribute__((unused))';
  // A list that grows is its first address, how many there are, and how many fit before it must move
  const listOf = t => {
    const l = { list: t }, L = lname(l), T = isStruct(t) ? t.struct : CT[t];
    if (!done.has(L)) {
      done.set(L, l); const p = hasText(t) ? 1 : 0;
      heads.push(`typedef struct { ${T} *p; int32_t n; int32_t cap; } ${L};
${LIB} void room_${L}(${L} *q, int64_t c) { ${T} *p = (${T} *)dr_new(c * (int64_t)sizeof(${T}), ${p}); dr_move(p, (*q).p, (int64_t)(*q).n * (int64_t)sizeof(${T})); (*q).p = p; (*q).cap = (int32_t)c; }
${LIB} ${T} *more_${L}(${L} *q) { if ((*q).n == (*q).cap) { room_${L}(q, dr_more((*q).n)); } (*q).n = (*q).n + 1; return &(*q).p[(*q).n - 1]; }
${LIB} ${T} *gap_${L}(${L} *q, int64_t i) { more_${L}(q); dr_move(&(*q).p[i + 1], &(*q).p[i], ((int64_t)(*q).n - 1 - i) * (int64_t)sizeof(${T})); return &(*q).p[i]; }
${LIB} ${T} take_${L}(${L} *q, int64_t i) { ${T} v = (*q).p[i]; dr_move(&(*q).p[i], &(*q).p[i + 1], ((int64_t)(*q).n - 1 - i) * (int64_t)sizeof(${T})); (*q).n = (*q).n - 1; return v; }
${LIB} void size_${L}(${L} *q, int64_t n) { if (n < 0) { n = 0; } if (n > (*q).cap) { room_${L}(q, dr_most(n)); } if (n > (*q).n) { dr_zero(&(*q).p[(*q).n], (n - (int64_t)(*q).n) * (int64_t)sizeof(${T})); } (*q).n = (int32_t)n; }
${LIB} ${L} copy_${L}(const ${L} *q) { ${L} r = {0}; if ((*q).n > 0) { ${hasList(t) ? `size_${L}(&r, (*q).n); for (int32_t i = 0; i < (*q).n; i++) { r.p[i] = copy_${T}(&(*q).p[i]); }` : `r.p = (${T} *)dr_new((int64_t)(*q).n * (int64_t)sizeof(${T}), ${p}); dr_move(r.p, (*q).p, (int64_t)(*q).n * (int64_t)sizeof(${T})); r.n = (*q).n; r.cap = (*q).n;`} } return r; }`);
    }
    return l;
  };
  // Two variables never share a list: storing one in another copies it
  const fresh = r => !r.lv || r.mine || !hasList(r.t) ? r.c : isList(r.t) ? `copy_${lname(r.t)}(&${r.c})` : isStruct(r.t) ? `copy_${r.t.struct}(&${r.c})` : r.c;
  const alignOf = t => isList(t) ? 8 : isArr(t) ? alignOf(t.of) : isStruct(t) ? Math.max(...[...structs.get(t.struct).values()].map(alignOf)) : t === 'text' ? 8 : t === 'bool' ? 1 : BITS[t] / 8;
  const sizeOf = t => {
    if (isArr(t)) return t.dims.reduce((a, b) => a * b, sizeOf(t.of));
    if (isList(t)) return 16;
    if (!isStruct(t)) return alignOf(t);
    let at = 0;
    for (const f of structs.get(t.struct).values()) at = Math.ceil(at / alignOf(f)) * alignOf(f) + sizeOf(f);
    return Math.ceil(at / alignOf(t)) * alignOf(t);
  };
  const kint = (n, env, what) => { const r = ex(n, env); return r.k !== undefined ? r.k : r.d !== undefined ? fail(`${what} must be a whole number`, n.line) : fail(`${what} must be known when compiling${JSON.stringify(n, (k, v) => typeof v === 'bigint' ? 0 : v).includes('"k":"tune"') ? ', so it can\'t hold a tune number' : ''}`, n.line); };
  // An array size: a number, or an enum. The enum is remembered, so the wrong kind of position is caught.
  const sizeBy = (n, env, what) => {
    if (n.k === 'name' && enums.has(n.id)) return { n: enums.get(n.id).length, by: n.id };
    const r = ex(n, env); return { n: Number(kint(n, env, what)), by: enums.has(r.t) ? r.t : null };
  };
  const arrOf = (of, sizes) => ({ of, dims: sizes.map(x => x.n), by: sizes.map(x => x.by) });
  const typeOf = (t, env) => {
    const base = TYPES[t.id] ?? (structs.has(t.id) ? { struct: t.id } : fail(`Unknown type "${t.id}"${closest(t.id, [...Object.keys(TYPES), ...structs.keys()])}`, t.line));
    if (t.grows) return listOf(base);
    return t.dims.length ? arrOf(base, t.dims.map(d => sizeBy(d, env, 'An array size'))) : base;
  };

  // Reading a value. Shared memory is read with relaxed atomics, which cost nothing on x86 and ARM.
  const rd = r => r.shared && !isArr(r.t) && !isStruct(r.t) ? { t: r.t, c: `__atomic_load_n(&${r.c}, __ATOMIC_RELAXED)` } : r;
  const scalar = (r, line, what = 'here') => isInt(r.t) ? rd(r) : fail(`Need a number ${what}, got ${tname(r.t)}`, line);
  const whole = (r, line, what = 'here') => { r = scalar(r, line, what); return isDec(r.t) ? fail(`Need a whole number ${what}. Use int(x) to cut off what is after the point`, line) : r; };
  const asDec = (r, t) => r.k !== undefined ? DK(Number(r.k), t) : r.d !== undefined ? DK(r.d, t) : r.t === t ? r : { t, c: `((${CT[t]})${r.c})` };
  const cond = (r, line) => {
    r = rd(r);
    if (r.t === 'bool') return r;
    if (r.t === 'bits') return r.k !== undefined ? K(r.k ? 1n : 0n, 'bool') : { t: 'bool', c: `(${r.c} != 0)` };
    return fail(`A condition must be yes/no or bits, got ${tname(r.t)}. Compare it, like x != 0`, line);
  };
  const unify = (a, b, line) => {
    if (isDec(a.t) || isDec(b.t)) { // one with a point makes the result one with a point
      if (a.t === 'bits' || b.t === 'bits') fail('This mixes bits with a decimal number. Use count(x) for how many squares', line);
      const o = [a.t, b.t]; return o.includes('f64') ? 'f64' : o.includes('f32') ? 'f32' : o.every(t => t === 'lit' || t === 'dlit') ? 'dlit' : 'f64';
    }
    if (a.t === 'lit' && b.t === 'lit') return 'lit';
    if (a.t === 'lit' || b.t === 'lit') {
      const [l, o] = a.t === 'lit' ? [a, b] : [b, a], t = promote(o.t);
      return t === 'i32' && l.k !== undefined && BigInt.asIntN(32, l.k) !== l.k ? 'i64' : t;
    }
    if ((a.t === 'bits') !== (b.t === 'bits')) fail(`This mixes bits with ${tname(a.t === 'bits' ? b.t : a.t)}. Use bit(square) for one square, or bits(x) to convert`, line);
    const rank = ['i32', 'u32', 'i64', 'u64', 'bits'];
    return rank[Math.max(rank.indexOf(promote(a.t)), rank.indexOf(promote(b.t)))];
  };
  const convert = (r, t, line) => {
    if (isArr(t) || isStruct(t) || isArr(r.t) || isStruct(r.t) || isList(t) || isList(r.t) || t === 'text' || r.t === 'text' || r.t === 'void') {
      if (!sameT(t, r.t)) fail(`Expected ${tname(t)}, got ${r.t === 'void' ? 'nothing' : tname(r.t)}`, line);
      if (isStruct(t) && r.shared) fail('Read shared structs one field at a time', line);
      return r;
    }
    r = rd(r);
    if (isDec(t)) return r.t === 'bits' || r.t === 'bool' ? fail(`Expected ${tname(t)}, got ${tname(r.t)}`, line) : asDec(r, t);
    if (isDec(r.t)) fail(`Expected ${tname(t)}, got ${tname(r.t)}. Use int(x) to cut off what is after the point, or round(x)`, line);
    if (enums.has(t) && r.t !== t) { // only the right enum, or a plain written number, fits an enum
      if (enums.has(r.t) || (r.t !== 'lit' && r.k === undefined)) fail(`Expected ${t}, got ${tname(r.t)}${enums.has(r.t) ? '' : `. Use ${t}(x) to convert`}`, line);
      if (r.k !== undefined && (r.k < 0n || r.k >= BigInt(enums.get(t).length))) fail(`${t} has no value number ${r.k}`, line);
    }
    if (r.k !== undefined) return K(r.k, t);
    if (r.t !== 'lit' && (t === 'bits') !== (r.t === 'bits')) fail(`Expected ${tname(t)}, got ${tname(r.t)}. ${t === 'bits' ? 'Use bit(square) for one square, or bits(x) to convert' : `Use ${tname(t)}(x) to convert`}`, line);
    if (t === 'bool' && r.t !== 'bool') fail(`Expected yes/no, got ${tname(r.t)}`, line);
    return r;
  };

  // Array expressions stay lazy: at(i) gives element i, so whole formulas become one SIMD loop.
  const elem = (r, i) => r.at ? r.at(i) : isArr(r.t) ? { t: r.t.of, c: `${r.c}[${i}]`, shared: r.shared } : r;
  // A single number in such a formula is worked out once, before the loop: in "a + a[0] -> a" it must not change halfway.
  const hold = a => {
    if (!isInt(a.t) || a.t === 'lit' || a.k !== undefined || a.d !== undefined) return [a, ''];
    const c = `h${++uid}`; return [{ t: a.t, c }, `const ${CT[a.t]} ${c} = ${rd(a).c}; `];
  };
  // Which list it is, is settled before the loop too: in "a -> t[next()]" next() must run once, not for every number
  const settle = a => {
    if (a.at || !isArr(a.t) || a.t.dims.length !== 1 || !CT[a.t.of] || isStruct(a.t.of) || !/\[[^\]]*[[({]/.test(a.c)) return [a, a.pre ?? ''];
    const c = `h${++uid}`; return [{ ...a, c }, `${CT[a.t.of]} *${c} = (${CT[a.t.of]} *)${a.c}; `];
  };
  const lift = (args, line, f) => {
    const arrs = args.filter(a => isArr(a.t));
    if (!arrs.length) return f(args);
    let pre = '';
    args = args.map(a => { const [b, p] = isArr(a.t) ? settle(a) : hold(a); pre += p; return b; });
    const n = arrs[0].t.dims[0];
    if (arrs.some(a => a.t.dims.length !== 1 || a.t.dims[0] !== n)) fail('Arrays in one formula need the same single size', line);
    return { t: { of: f(args.map(a => elem(a, '0'))).t, dims: [n] }, pre, at: i => f(args.map(a => elem(a, i))) };
  };

  const FOLD = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '&': (a, b) => a & b, '|': (a, b) => a | b, '^': (a, b) => a ^ b, '<<': (a, b) => a << b, '>>': (a, b) => a >> b,
    '==': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b };
  function binop(op, a, b, line) {
    const cmp = ['==', '!=', '<', '>', '<=', '>='].includes(op);
    if (a.t === 'text' && b.t === 'text' && cmp) return { t: 'bool', c: `(strcmp(${txt(a.c)}, ${txt(b.c)}) ${op} 0)` };
    if (op === '+' && a.t === 'text' && b.t === 'text') return make([a, b], line);
    if (op === '+' && (a.t === 'text' || b.t === 'text') && [a, b].every(x => x.t === 'text' || isInt(x.t))) fail('Only text can be joined to text. Put a number in it like this: "{x}"', line);
    a = scalar(a, line, `beside ${op}`); b = scalar(b, line, `beside ${op}`);
    if (isDec(a.t) || isDec(b.t)) {
      if (!cmp && !'+-*/'.includes(op)) fail(`${op} needs whole numbers. Use int(x) to cut off what is after the point`, line);
      const t = unify(a, b, line), x = asDec(a, t), y = asDec(b, t);
      if (x.d !== undefined && y.d !== undefined) {
        if (op === '/' && y.d === 0) fail('Division by zero', line);
        const v = cmp ? FOLD[op](x.d, y.d) : op === '/' ? x.d / y.d : FOLD[op](x.d, y.d);
        if (cmp) return K(v ? 1n : 0n, 'bool'); if (Number.isFinite(v)) return DK(v, t);
      }
      return { t: cmp ? 'bool' : t === 'dlit' ? 'f64' : t, c: `(${x.c} ${op} ${y.c})` };
    }
    if (a.t === 'bool' && b.t === 'bool' && '&|^'.includes(op)) return { t: 'bool', c: `(${a.c} ${op} ${b.c})` };
    if (enums.has(a.t) && enums.has(b.t) && a.t !== b.t) fail(`This mixes ${a.t} with ${b.t}`, line);
    const shift = op === '<<' || op === '>>';
    let t = shift ? (a.t === 'lit' && b.k === undefined ? 'i32' : promote(a.t)) : unify(a, b, line);
    if (a.k !== undefined && b.k !== undefined) {
      if ((op === '/' || op === '%') && b.k === 0n) fail('Division by zero', line);
      const v = op === '/' ? a.k / b.k : op === '%' ? a.k % b.k : FOLD[op](t === 'lit' ? a.k : wrap(a.k, t), t === 'lit' || shift ? b.k : wrap(b.k, t));
      return cmp ? K(v ? 1n : 0n, 'bool') : K(v, t);
    }
    if (!cmp && !shift && t !== 'i32' && t !== 'lit') return { t, c: `((${CT[t]})${a.c} ${op} ${b.c})` };
    if (cmp && t !== 'i32') return { t: 'bool', c: `((${CT[t]})${a.c} ${op} (${CT[t]})${b.c})` };
    return { t: cmp ? 'bool' : t, c: `(${a.c} ${op} ${b.c})` };
  }

  const two = f => (a, line) => lift(a, line, ([x, y]) => {
    x = scalar(x, line); y = scalar(y, line);
    if (isDec(x.t) || isDec(y.t)) { let t = unify(x, y, line); if (t === 'dlit') t = 'f64'; return { t, c: `${f}_${CT[t]}(${asDec(x, t).c}, ${asDec(y, t).c})` }; }
    if (x.k !== undefined && y.k !== undefined) return K((f === 'MIN') === (x.k < y.k) ? x.k : y.k, unify(x, y, line));
    const t = unify(x, y, line), narrow = x.t === y.t ? x.t : t; return { t: narrow, c: `((${CT[narrow]})${f}_${CT[t]}(${x.c}, ${y.c}))` };
  });
  const real = name => (a, line) => lift(a, line, l => {
    l = l.map(x => scalar(x, line)); const t = l.every(x => x.t === 'f32' || isKnown(x)) && l.some(x => x.t === 'f32') ? 'f32' : 'f64';
    return { t, c: t === 'f32' && !opt.web ? `${name}f(${l.map(x => asDec(x, t).c).join(', ')})` : `((${CT[t]})${name}(${l.map(x => asDec(x, 'f64').c).join(', ')}))` };
  });
  const near = name => (a, line) => lift(a, line, ([x]) => { x = scalar(x, line); return isDec(x.t) ? { t: 'i64', c: `dr_i64(${name}(${asDec(x, 'f64').c}))` } : x; });
  const asBits = (r, line) => convert(r, 'bits', line).c;
  // name: [inputs, generator]
  const BUILTIN = {
    bit: [1, ([a], l) => { a = whole(a, l); return a.k !== undefined ? K(1n << a.k, 'bits') : { t: 'bits', c: `(1ULL << ${a.c})` }; }],
    count: [1, ([a], l) => ({ t: 'i32', c: `__builtin_popcountll(${asBits(a, l)})` })],
    first: [1, ([a], l) => ({ t: 'i32', c: `__builtin_ctzll(${asBits(a, l)})` })],
    last: [1, ([a], l) => ({ t: 'i32', c: `(63 ^ __builtin_clzll(${asBits(a, l)}))` })],
    flip: [1, ([a], l) => ({ t: 'bits', c: `__builtin_bswap64(${asBits(a, l)})` })],
    pext: [2, ([a, b], l) => ({ t: 'u64', c: `dr_pext(${asBits(a, l)}, ${asBits(b, l)})` })],
    fast_pext: [0, () => ({ t: 'bool', c: 'DR_FAST_PEXT' })], // the C compiler knows the answer, so only one way is kept
    pdep: [2, ([a, b], l) => ({ t: 'bits', c: `dr_pdep(${whole(a, l).c}, ${asBits(b, l)})` })],
    mulhi: [2, ([a, b], l) => ({ t: 'u64', c: opt.web ? `dr_mulhi(${whole(a, l).c}, ${whole(b, l).c})` : `((uint64_t)(((unsigned __int128)${whole(a, l).c} * ${whole(b, l).c}) >> 64))` })],
    prefetch: [1, ([a], l) => a.lv ? { t: 'void', c: `__builtin_prefetch(&${a.c})` } : fail('prefetch needs a stored value', l)],
    __highest: [3, ([s, i, n], l) => ({ t: 'i32', c: `dr_highest(${s.c}, ${scalar(i, l).c}, ${scalar(n, l).c})` })],
    // The old and new number of places; gives the number there really is now
    __resize: [3, ([a, was, now], l) => ({ t: 'u64', c: opt.web ? scalar(was, l).c : `dr_resize((void **)&${a.c}, ${a.c}_first, sizeof *${a.c}, ${scalar(was, l).c}, ${scalar(now, l).c})` })],
    __clear: [2, ([a, n], l) => ({ t: 'void', c: opt.web ? `memset(${a.c}, 0, sizeof(${a.c}))` : `dr_clear(${a.c}, sizeof *${a.c} * ${scalar(n, l).c})` })],
    min: [2, two('MIN')], max: [2, two('MAX')],
    clamp: [3, (a, l) => lift(a, l, ([x, lo, hi]) => {
      x = scalar(x, l); lo = scalar(lo, l); hi = scalar(hi, l);
      if ([x, lo, hi].some(r => isDec(r.t))) { let t = unify(x, { t: unify(lo, hi, l) }, l); if (t === 'dlit') t = 'f64'; const [a, b, c] = [x, lo, hi].map(r => asDec(r, t).c); return { t, c: `MIN_${CT[t]}(MAX_${CT[t]}(${a}, ${b}), ${c})` }; }
      // Work in the element's own width when the limits fit, so SIMD handles more numbers at once
      const fits = r => r.k !== undefined && wrap(r.k, x.t) === r.k, t = CT[fits(lo) && fits(hi) ? x.t : unify(x, unify(lo, hi, l) === 'lit' ? lo : { t: unify(lo, hi, l) }, l)];
      return { t: x.t, c: `((${CT[x.t]})MIN_${t}(MAX_${t}(${x.c}, ${lo.c}), ${hi.c}))` };
    })],
    abs: [1, (a, l) => lift(a, l, ([x]) => isDec(scalar(x, l).t) ? (x.t === 'f32' ? { t: 'f32', c: `fabsf(${x.c})` } : { t: 'f64', c: `fabs(${x.c})` }) : { t: promote(x.t), c: `__builtin_llabs(${rd(x).c})` })],
    sqrt: [1, real('sqrt')], exp: [1, real('exp')], log: [1, real('log')], sin: [1, real('sin')], cos: [1, real('cos')], pow: [2, real('pow')],
    round: [1, near('round')], floor: [1, near('floor')], ceil: [1, near('ceil')],
    digits: [2, ([x, n], l) => ({ t: 'text', c: `dr_digits(${asDec(scalar(x, l), 'f64').c}, ${whole(n, l).c})` })],
    sum: [1, ([a], l) => {
      if (isList(a.t) && isInt(a.t.list)) { // one after the other: how many there are is only known now
        const t = promote(a.t.list), i = `i${++uid}`; return { t, c: `({ const ${cdecl(a.t, `q${i}`)} = ${a.c}; ${CT[t]} s${i} = 0; for (int32_t ${i} = 0; ${i} < q${i}.n; ${i}++) { s${i} += q${i}.p[${i}]; } s${i}; })` };
      }
      if (!isArr(a.t) || a.t.dims.length !== 1) fail('sum needs an array', l);
      const t = promote(a.t.of), i = wide(`i${++uid}`), [b, pre] = settle(a); a = b;
      // Decimals: the order of adding changes the last digits, and only this sum is allowed to pick a quicker order
      return { t, c: `({ ${pre}${CT[t]} s${i} = 0;\n${isDec(t) && !opt.web ? `_Pragma("omp simd reduction(+:s${i})")` : t === 'i32' && !opt.web ? 'WIDE_SUM' : 'UNROLL'}\nfor (int ${i} = 0; ${i} < ${a.t.dims[0]}; ${i}++) s${i} += ${rd(elem(a, i)).c}; s${i}; })` };
    }],
    clock_ms: [0, () => ({ t: 'i64', c: 'dr_ms()' })],
    read_line: [[0, 1], ([f], l) => ({ t: 'text', c: f ? `dr_file_line(${file(f, l)})` : 'dr_line()' })],
    input_open: [[0, 1], ([f], l) => ({ t: 'bool', c: f ? `dr_file_more(${file(f, l)})` : '(!dr_eof)' })],
    input_ready: [0, () => ({ t: 'bool', c: 'dr_ready()' })],
    arg: [1, ([a], l) => ({ t: 'text', c: `dr_arg(${whole(a, l).c})` })],
    word: [2, ([a, b], l) => ({ t: 'text', c: `dr_word(${txt(convert(a, 'text', l).c)}, ${whole(b, l).c})` })],
    char: [2, ([a, b], l) => ({ t: 'i32', c: `dr_char(${txt(convert(a, 'text', l).c)}, ${whole(b, l).c})` })],
    number: [1, ([a], l) => ({ t: 'i64', c: `((int64_t)atoll(${txt(convert(a, 'text', l).c)}))` })],
    crash: [0, () => ({ t: 'void', c: '(fflush(stdout), exit(1))' })],
    write_char: [1, ([a], l) => ({ t: 'void', c: `putchar(${whole(a, l).c})` })],
    // text
    part: [3, ([a, b, n], l) => ({ t: 'text', c: `dr_part(${str(a, l)}, ${whole(b, l).c}, ${whole(n, l).c})` })],
    find: [2, ([a, b], l) => ({ t: 'i32', c: `dr_find(${str(a, l)}, ${str(b, l)}, 0)` })],
    letter: [1, ([a], l) => ({ t: 'text', c: `dr_letter(${whole(a, l).c})` })],
    split: [2, ([a, b], l) => {
      const t = listOf('text'); if (!done.has('dr_split')) { done.set('dr_split', 1); heads.push(SPLIT.replace('LIB', LIB)); }
      return { t, c: `dr_split(${str(a, l)}, ${str(b, l)})` };
    }],
    // lists
    length: [1, ([a], l) => a.t === 'text' ? { t: 'i32', c: `dr_length(${txt(a.c)})` } : isList(a.t) ? { t: 'i32', c: `${a.c}.n` } : isArr(a.t) ? K(BigInt(a.t.dims[0])) : fail(`length needs text, a list or an array, got ${tname(a.t)}`, l)],
    add: [2, ([q, x], l) => { const t = grows(q, 'add', l); return { t: 'void', c: `({ ${item(t, x, l)} *more_${lname(q.t)}(&${q.c}) = v${uid}; })` }; }],
    insert: [3, ([q, i, x], l) => { const t = grows(q, 'insert', l), at = `n${++uid}`, c = `const int64_t ${at} = dr_at(${whole(i, l).c}, (int64_t)${q.c}.n + 1, "${l.file}", ${l.n});`; return { t: 'void', c: `({ ${item(t, x, l)} ${c} *gap_${lname(q.t)}(&${q.c}, ${at}) = v${uid}; })` }; }],
    remove: [2, ([q, i], l) => { const t = grows(q, 'remove', l); return { t, c: `take_${lname(q.t)}(&${q.c}, dr_at(${whole(i, l).c}, ${q.c}.n, "${l.file}", ${l.n}))` }; }],
    clear: [1, ([q], l) => { grows(q, 'clear', l); return { t: 'void', c: `(${q.c}.n = 0)` }; }],
    resize: [2, ([q, n], l) => { grows(q, 'resize', l); return { t: 'void', c: `size_${lname(q.t)}(&${q.c}, ${whole(n, l).c})` }; }],
    // files
    read_file: [1, ([a], l) => ({ t: 'text', c: `dr_read_file(${str(a, l)})` })],
    write_file: [2, ([a, b], l) => ({ t: 'bool', c: `dr_write_file(${str(a, l)}, ${str(b, l)})` })],
    file_size: [1, ([a], l) => ({ t: 'i64', c: `dr_file_size(${str(a, l)})` })],
    ...Object.fromEntries([['open_read', 0], ['open_write', 1], ['open_add', 2]].map(([w, how]) => [w, [1, ([a], l) => ({ t: 'i32', c: `dr_open(${str(a, l)}, ${how})` })]])),
    close: [1, ([f], l) => ({ t: 'bool', c: `dr_close(${file(f, l)})` })],
    read_bytes: [2, ([f, x], l) => { if (!x.lv || !x.mut) fail('read_bytes needs a variable to fill', l); return { t: 'i64', c: `dr_get(${file(f, l)}, ${bytes(x, 'read_bytes', l)})` }; }],
    write_bytes: [2, ([f, x], l) => { if (!x.lv) fail('write_bytes needs a variable. Store this in one first', l); return { t: 'bool', c: `dr_put(${file(f, l)}, ${bytes(x, 'write_bytes', l)})` }; }],
    say_to: [-1, (a, l) => inOrder(a.slice(1), 1, b => print(b, l, '\\n', a[0]))], write_to: [-1, (a, l) => inOrder(a.slice(1), 1, b => print(b, l, '', a[0]))],
    check: [1, null],
    say: [-1, (a, l) => inOrder(a, 1, a => print(a, l, '\\n'))], write: [-1, (a, l) => inOrder(a, 1, a => print(a, l, ''))],
  };
  const str = (a, line) => txt(convert(a, 'text', line).c);
  const file = (f, line) => `${f.t === 'text' ? fail('Open the file first, like: open_read("games.txt") -> f', line) : whole(f, line).c}, "${line.file}", ${line.n}`;
  const grows = (q, what, line) => { if (!isList(q.t)) fail(`${what} needs a list that grows, like: var l: int[]${isArr(q.t) ? '. This one has a fixed size' : `. This is ${tname(q.t)}`}`, line); if (!q.lv) fail('Store this list in a variable first', line); if (!q.mut) fail('This is read-only. Mark the input "var" to change it', line); return q.t.list; };
  const item = (t, x, line) => { const v = convert(x, t, line); return `${cdecl(t, `v${++uid}`)} = ${isInt(t) ? `(${CT[t]})${v.c}` : t === 'text' ? txt(v.c) : fresh(v)};`; };
  const bytes = (x, what, line) => { // where they are, and how many
    if (hasText(isList(x.t) ? x.t.list : x.t)) fail(`${what} can't handle text or lists inside ${tname(x.t)}: where they are in memory means nothing in a file`, line);
    return isList(x.t) ? `${x.c}.p, (int64_t)${x.c}.n * (int64_t)sizeof(${isStruct(x.t.list) ? x.t.list.struct : CT[x.t.list]})` : `${isArr(x.t) ? '' : '&'}${x.c}, sizeof(${x.c})`;
  };
  function format(args, line) {
    const f = [], v = [];
    for (let a of args) {
      if (a.t === 'text') { f.push('%s'); v.push(txt(a.c)); continue; }
      if (isList(a.t) || isArr(a.t) || isStruct(a.t)) fail(`Can't print ${tname(a.t)} as a whole. Print its parts one by one`, line);
      a = scalar(a, line);
      if (isDec(a.t)) { f.push('%s'); v.push(a.t === 'f32' ? `dr_dec32(${a.c})` : `dr_dec(${a.c})`); if (v.length > 60) fail('Too many values at once', line); continue; }
      if (enums.has(a.t)) { f.push('%s'); v.push(`dr_name(names_${a.t}, ${enums.get(a.t).length}, ${a.c})`); }
      else if (a.t === 'bool') { f.push('%s'); v.push(`(${a.c} ? "yes" : "no")`); }
      else if (a.t === 'bits') { f.push('0x%016llx'); v.push(`(unsigned long long)${a.c}`); }
      else if (a.t === 'u64') { f.push('%llu'); v.push(`(unsigned long long)${a.c}`); }
      else { f.push('%lld'); v.push(`(long long)${a.c}`); }
    }
    return [f.join(''), v.map(x => ', ' + x).join('')];
  }
  function print(args, line, tail, to) { // to the screen, or to a file
    if (to === undefined && args.length === 0 && !tail) fail('Nothing to write', line);
    const [f, v] = format(args, line);
    if (to) return { t: 'void', c: opt.web ? `dr_put_text(${file(to, line)}, dr_make("${f}${tail}"${v}))` : `fprintf(dr_file(${file(to, line)}), "${f}${tail}"${v})` };
    const c = `printf("${f}${tail}"${v})`;
    return { t: 'void', c: tail ? `(${c}, DR_FLUSH)` : c };
  }
  const make = (args, line) => inOrder(args, 1, args => { if (args.length === 1 && args[0].t === 'text') return args[0]; const [f, v] = format(args, line); return { t: 'text', c: f ? `dr_make("${f}"${v})` : '""' }; }); // new text

  // check(a == b) shows both sides if it fails. In a test the rest still runs, elsewhere the program stops
  function checking(n, env) {
    const { line } = n; if (n.args.length !== 1) fail('check takes one condition, like: check(x == 5)', line);
    const e = n.args[0], u = ++uid, where = `${line.file}:${line.n}: `, after = opt.test ? '' : ' (fflush(stdout), exit(1));';
    const oops = said => `{ ${print([{ t: 'text', c: JSON.stringify((opt.test ? '\x7f' : '') + where) }, ...said], line, '\\n').c};${after} }`, say = s => ({ t: 'text', c: JSON.stringify(s) });
    if (e.k === 'bin' && ['==', '!=', '<', '>', '<=', '>='].includes(e.op)) {
      const [a, b] = [e.a, e.b].map(x => rd(ex(x, env))); let pre = '';
      const [x, y] = [a, b].map((v, i) => { if (v.k !== undefined || isArr(v.t) || isStruct(v.t)) return v; const c = `c${u}_${i}`; pre += `__auto_type ${c} = ${v.c}; `; return { t: v.t, c }; });
      const ok = binop(e.op, x, y, e.line), quote = v => v.t === 'text' ? [say("'"), v, say("'")] : [v];
      return { t: 'void', c: `({ ${pre}if (!${cond(ok, line).c}) ${oops(e.op === '==' ? [say('got '), ...quote(x), say(', expected '), ...quote(y)] : [say('expected '), ...quote(x), say(` ${e.op} `), ...quote(y)])} })` };
    }
    return { t: 'void', c: `({ if (!${cond(ex(e, env), line).c}) ${oops([say("this isn't so")])} })` };
  }

  // C may work out the parts of a line in any order. Where that could show, they are worked out first, from left to right
  const acts = c => /\b(f_\w+|take_\w+|dr_(line|file_line|get|put|open|close|write_file|read_file|file_size|ms|ready))\(/.test(c);
  const inOrder = (args, some, go) => {
    const open = args.filter(a => !isKnown(a) && !isArr(a.t)); let pre = '';
    if (open.length < 2 || open.filter(a => acts(a.c)).length < some) return go(args);
    const r = go(args.map(a => { if (isKnown(a) || isArr(a.t) || isStruct(a.t) || a.t === 'void') return a; const c = `o${++uid}`; pre += `const ${cdecl(a.t === 'lit' ? 'i64' : a.t, c)} = ${a.c}; `; return { t: a.t === 'lit' ? 'i64' : a.t, c }; }));
    return pre ? { ...r, c: `({ ${pre}${r.c}; })` } : r;
  };
  const inScope = env => { const l = []; for (let e = env; e; e = e.up) l.push(...e.v.keys()); return l; };
  function lookup(id, env, file) {
    for (let e = env; e; e = e.up) if (e.v.has(id)) return e.v.get(id);
    // A file sees its own names and those of the files it uses, never the names of a file that uses it
    const home = known.get(id)?.file;
    if (file && home && home !== 'Drift' && home !== file && !USES.get(file)?.has(home)) return undefined;
    return consts.get(id) ?? globals.get(id);
  }
  function ex(n, env) {
    const { line } = n;
    switch (n.k) {
      case 'num': return K(n.v);
      case 'dec': return DK(n.v);
      case 'tune': return opt.tune ? { t: 'i32', c: `dr_tune[${n.id}]` } : K(n.v);
      case 'bool': return K(n.v ? 1n : 0n, 'bool');
      case 'list': return fail('Store a list like [1, 2, 3] in a variable first', line);
      case 'str': if (n.parts) return make(n.parts.map(x => rd(ex(x, env))), line); return { t: 'text', c: JSON.stringify(n.v) };
      case 'name': return lookup(n.id, env, line?.file) ?? (fns.has(n.id) ? fail(`"${n.id}" is a function. Call it with ( )`, line) : (names = inScope(env), unknown(n.id, line)));
      case 'not': { const r = cond(ex(n.e, env), line); return r.k !== undefined ? K(r.k ? 0n : 1n, 'bool') : { t: 'bool', c: `(!${r.c})` }; }
      case 'un': return lift([ex(n.e, env)], line, ([r]) => {
        r = scalar(r, line); const t = promote(r.t);
        if (isDec(r.t)) return n.op === '~' ? fail('~ needs a whole number or bits', line) : r.d !== undefined ? DK(-r.d, t) : { t, c: `(-${r.c})` };
        return r.k !== undefined ? K(n.op === '-' ? -r.k : ~r.k, t) : { t, c: `(${n.op}${r.c})` };
      });
      case 'pick': {
        const q = ex(n.c, env);
        if (isArr(q.t)) return lift([q, ex(n.a, env), ex(n.b, env)], line, ([c, a, b]) => { // chosen number by number
          a = scalar(a, line); b = scalar(b, line); c = cond(c, line); const t = a.t === b.t ? a.t : unify(a, b, line), x = isDec(t) ? [asDec(a, t), asDec(b, t)] : [a, b]; return { t: t === 'lit' ? 'i32' : t === 'dlit' ? 'f64' : t, c: `(${c.c} ? ${x[0].c} : ${x[1].c})` };
        });
        const c = cond(q, line);
        if (c.k !== undefined) return ex(c.k ? n.a : n.b, env);
        const a = ex(n.a, env), b = ex(n.b, env);
        const x = rd(a), y = rd(b);
        if (a.t === 'text' || a.t === 'bool') convert(b, a.t, line);
        if (isInt(a.t) && isInt(b.t) && (isDec(a.t) || isDec(b.t))) { let t = unify(x, y, line); if (t === 'dlit') t = 'f64'; return { t, c: `(${c.c} ? ${asDec(x, t).c} : ${asDec(y, t).c})` }; }
        return { t: a.t === b.t && enums.has(a.t) ? a.t : a.t === 'text' || (a.t === 'bool' && b.t === 'bool') ? a.t : a.t === 'lit' && b.t === 'lit' ? 'lit' : unify(scalar(a, line), scalar(b, line), line), c: `(${c.c} ? ${x.c} : ${y.c})` };
      }
      case 'bin': {
        if (n.op === 'and' || n.op === 'or') {
          const a = cond(ex(n.a, env), line), and = n.op === 'and';
          if (a.k !== undefined && (a.k === 1n) !== and) return a;
          const b = cond(ex(n.b, env), line);
          if (a.k !== undefined) return b;
          return b.k !== undefined ? ((b.k === 1n) === and ? a : b) : { t: 'bool', c: `(${a.c} ${and ? '&&' : '||'} ${b.c})` };
        }
        return lift([ex(n.a, env), ex(n.b, env)], line, l => inOrder(l, 2, ([a, b]) => binop(n.op, a, b, line)));
      }
      case 'width': { const r = ex(n.of, env); return isArr(r.t) ? K(BigInt(r.t.dims.at(-1))) : fail('"start" must be an array', line); }
      case 'field': {
        const r = ex(n.of, env);
        if (!isStruct(r.t)) fail(`${tname(r.t)} has no fields`, line);
        const t = structs.get(r.t.struct).get(n.id) ?? fail(`${r.t.struct} has no field "${n.id}"${closest(n.id, structs.get(r.t.struct).keys())}`, line);
        return { ...r, t, c: `${r.c}.${n.id}` };
      }
      case 'index': {
        const r = ex(n.of, env);
        if (isList(r.t)) { // always checked: how long it is can change at any time
          if (n.at.length > 1) fail('A list has one position', line);
          const i = whole(ex(n.at[0], env), line, 'as a position'), T = isStruct(r.t.list) ? r.t.list.struct : CT[r.t.list]; if (i.k < 0n) fail(`Position ${i.k} can't be: the first one is 0`, line);
          const at = c => `dr_at(${i.c}, ${c}.n, "${line.file}", ${line.n})`, u = `q${++uid}`;
          const c = calls(r.c) || !r.lv ? `(*({ ${r.lv ? `const ${lname(r.t)} *${u} = &${r.c};` : `const ${lname(r.t)} ${u}_ = ${r.c}; const ${lname(r.t)} *${u} = &${u}_;`} (${T} *)&(*${u}).p[${at(`(*${u})`)}]; }))` : `${r.c}.p[${at(r.c)}]`;
          return { t: r.t.list, c, lv: true, mut: r.mut && r.lv, moves: true };
        }
        if (!isArr(r.t) || r.at) fail(`Can't index ${tname(r.t)}${r.t === 'text' ? '. Use char(t, n) for a letter\'s code, or part(t, n, 1)' : ''}`, line);
        if (n.at.length > r.t.dims.length) fail(`This has only ${r.t.dims.length} dimension(s)`, line);
        const at = n.at.map((x, j) => {
          const i = whole(ex(x, env), line, 'as a position'), size = r.t.dims[j], by = r.t.by?.[j];
          if (by && enums.has(i.t) && i.t !== by) fail(`This is looked up by ${by}, but got ${i.t}`, line);
          if (i.k !== undefined && (i.k < 0n || i.k >= BigInt(size))) fail(`Position ${i.k} is outside 0 to ${size - 1}`, line);
          return `[${opt.check && i.k === undefined ? `dr_at(${i.c}, ${/__tt$/.test(r.c) ? `g_${r.c.slice(2, -2)}slots` : size}, "${line.file}", ${line.n})` : i.c}]`;
        });
        const dims = r.t.dims.slice(n.at.length);
        return { ...r, t: dims.length ? { of: r.t.of, dims, by: r.t.by?.slice(n.at.length) } : r.t.of, c: r.c + at.join('') };
      }
      case 'call': return call(n, env);
    }
  }
  function call(n, env) {
    const { line } = n, spec = n.f.k === 'index' ? n.f.at : [], f = n.f.k === 'index' ? n.f.of : n.f;
    if (f.k !== 'name') fail('Only named functions can be called', line);
    if (TYPES[f.id]) {
      if (n.args.length !== 1) fail(`${f.id}(x) converts one value`, line);
      const t = TYPES[f.id], one = n.args[0].k === 'list' ? null : rd(ex(n.args[0], env));
      if (t === 'text') return make([one], line);
      if (isDec(t) && one.t === 'text') return { t, c: `((${CT[t]})dr_number(${txt(one.c)}))` };
      return lift([one], line, ([r]) => { r = scalar(r, line);
        if (isDec(t)) return r.t === 'bits' ? fail('Use count(x) for how many squares', line) : asDec(r, t);
        if (isDec(r.t)) { // too large or too small becomes the nearest that fits
          if (t === 'bits' || t === 'bool' || enums.has(t)) fail(`Can't make ${tname(t)} from ${tname(r.t)}. Use int(x) first`, line);
          const big = BITS[t] === 64, lo = SIGNED.has(t) ? -(2 ** (BITS[t] - 1)) : 0, hi = 2 ** (SIGNED.has(t) ? BITS[t] - 1 : BITS[t]) - 1;
          if (r.d !== undefined && !big) return K(BigInt(Math.trunc(Math.min(Math.max(r.d, lo), hi))), t);
          return { t, c: big ? `dr_${t}(${asDec(r, 'f64').c})` : `((${CT[t]})dr_cut(${asDec(r, 'f64').c}, ${dnum(lo)}, ${dnum(hi)}))` };
        } return r.k !== undefined ? K(r.k, t) : { t, c: `((${CT[t]})${r.c})` }; });
    }
    if (BUILTIN[f.id] && !(SOFT.has(f.id) && ownFn(f.id, line))) {
      if (f.id === 'check') return checking(n, env);
      if (n.args.some(a => a.k === 'list')) fail('Store a list like [1, 2, 3] in a variable first', line);
      const [arity, gen] = BUILTIN[f.id], args = (/^(say|write)(_to)?$/.test(f.id) ? n.args.flatMap(a => a.parts ?? [a]) : n.args).map(a => ex(a, env));
      if (/_to$/.test(f.id) && !args.length) fail(`${f.id} needs a file first, like: ${f.id}(f, "hello")`, line);
      if (Array.isArray(arity) ? !arity.includes(args.length) : arity >= 0 && args.length !== arity) fail(`${f.id} takes ${Array.isArray(arity) ? arity.join(' or ') : arity} input(s), got ${args.length}`, line);
      return gen(f.id === 'prefetch' ? args : args.map(rd), line);
    }
    const d = fns.get(f.id) ?? fail(`Unknown function "${f.id}"${closest(f.id, [...fns.keys(), ...Object.keys(BUILTIN)])}`, line);
    if (spec.length !== d.cps.length) fail(`${f.id} takes ${d.cps.length} compile-time input(s) in [ ], got ${spec.length}`, line);
    if (n.args.length !== d.ps.length) fail(`${f.id} takes ${d.ps.length} input(s), got ${n.args.length}`, line);
    const chosen = spec.map((x, i) => {
      const c = choices(d.cps[i], line), r = rd(ex(x, env));
      if (enums.has(r.t) && c?.t && enums.has(c.t) && r.t !== c.t) fail(`${f.id} needs ${c.t} for "${d.cps[i].n}", got ${r.t}`, line);
      if (r.k !== undefined) return { ks: [r.k] };
      if (!c) fail(`"${d.cps[i].n}" must be known when compiling. Give it a range, like [${d.cps[i].n}: 0 to 3], to choose while running`, line);
      return { ks: Array.from({ length: c.hi - c.lo + 1 }, (_, j) => BigInt(c.lo + j)), pick: whole(r, line).c };
    });
    if (chosen.some(c => c.pick)) return choose(d, chosen, n, env);
    const inst = instance(d, chosen.map(c => c.ks[0]), line);
    const args = pass(inst, n, env);
    if (!opt.web && args.filter(acts).length > 1) { const u = ++uid; return { t: inst.ret, c: `({ ${args.map((a, i) => `__auto_type a${u}_${i} = ${a};`).join(' ')} ${inst.c}(${args.map((_, i) => `a${u}_${i}`).join(', ')}); })` }; }
    return { t: inst.ret, c: `${inst.c}(${args.join(', ')})` };
  }
  // The value is only known while running: compile a copy for each possibility and jump to the right one
  function choose(d, chosen, n, env) {
    const { line } = n, u = ++uid, all = chosen.reduce((a, c) => a.flatMap(x => c.ks.map(k => [...x, k])), [[]]);
    if (all.length > 64) fail(`This would compile ${all.length} copies of ${d.id}. 64 is the limit`, line);
    const insts = all.map(ks => instance(d, ks, line)), args = pass(insts[0], n, env), ret = insts[0].ret;
    const temps = args.map((a, i) => `__auto_type a${u}_${i} = ${a};`).join(' '), list = args.map((_, i) => `a${u}_${i}`).join(', ');
    let sel = '0';
    chosen.forEach(c => { if (c.pick) sel = `(${sel}) * ${c.ks.length} + (int)${c.pick} - ${c.ks[0]}`; });
    const cases = insts.map((x, i) => `case ${i}: ${ret === 'void' ? '' : `r${u} = `}${x.c}(${list}); break;`).join(' ');
    return { t: ret, c: `({ ${temps} ${ret === 'void' ? '' : cdecl(ret, `r${u}`) + ';'} switch (${sel}) { ${cases} default: ${opt.check ? 'dr_lost()' : '__builtin_unreachable()'}; } ${ret === 'void' ? '' : `r${u};`} })` };
  }
  // What values a compile-time input may take, or null for any number
  function choices(c, line) {
    if (c.from) return { lo: Number(kint(c.from, null, 'A limit')), hi: Number(kint(c.to, null, 'A limit')) };
    if (!c.type || (c.type.k === 'name' && c.type.id === 'int')) return null;
    if (c.type.k === 'name' && c.type.id === 'bool') return { lo: 0, hi: 1, t: 'bool' };
    if (c.type.k === 'name' && enums.has(c.type.id)) return { lo: 0, hi: enums.get(c.type.id).length - 1, t: c.type.id };
    return fail(`"${c.n}" needs int, bool, an enum, or a range like 0 to 3`, line);
  }
  function pass(inst, n, env) {
    const { line } = n, f = { id: inst.d.id };
    const l = n.args.map((a, i) => { const p = inst.ps[i], r = ex(a, env); return hand(p, r, f, line); });
    return l;
  }
  const hand = (p, r, f, line) => {
    if (!p.ref) return `(${CT[p.t]})${convert(r, p.t, line).c}`.replace(/^\(const char\*\)/, '');
    if (!sameT(p.t, r.t)) fail(`${f.id} needs ${tname(p.t)} for "${p.n}", got ${tname(r.t)}`, line);
    if (!r.lv || r.shared) fail(`Store this ${tname(r.t)} in a variable before passing it`, line);
    if (p.mut && !r.mut) fail(`${f.id} changes "${p.n}", but this one is read-only here. Mark it "var"`, line);
    return `&${r.c}`;
  };
  // One compiled copy per set of compile-time inputs
  function instance(d, ks, line) {
    const key = [d.id, ...ks].join('|');
    if (done.has(key)) return done.get(key);
    if (done.size > 4000) fail(`${d.id} makes endless compile-time copies of itself`, line);
    const env = { v: new Map(d.cps.map((c, i) => {
      const r = choices(c, line);
      if (r && (ks[i] < BigInt(r.lo) || ks[i] > BigInt(r.hi))) fail(`${d.id} needs "${c.n}" from ${r.lo} to ${r.hi}, got ${ks[i]}`, line);
      return [c.n, K(ks[i], r?.t ?? 'lit')];
    })), up: null };
    const inst = { d, env, c: 'f_' + [d.id, ...ks.map(k => String(k).replace('-', 'm'))].join('_'), ret: d.ret ? typeOf(d.ret, env) : 'void' };
    if (isArr(inst.ret)) fail("Functions can't return arrays. Take a var input instead", d.line);
    inst.ps = d.ps.map(p => { const t = typeOf(p.t, env), ref = isArr(t) || isStruct(t) || isList(t) || p.mut; return { ...p, t, ref }; });
    const sig = inst.ps.map(p => p.ref ? `${p.mut ? '' : 'const '}${cdecl(p.t, `(*${p.n}_)`)}` : cdecl(p.t, p.n + '_')).join(', ') || 'void';
    inst.sig = `static ${inst.ret === 'void' ? 'void' : cdecl(inst.ret, '')} ${inst.c}(${sig})`;
    protos.push(inst.sig + ';');
    done.set(key, inst); queue.push(inst);
    return inst;
  }

  const calls = c => /\bf_\w+\(|\(\{|\b(take|copy|gap|more)_/.test(c); // may run the program's own code, or change a list
  function store(to, op, r, line) {
    if (isList(to.t)) { if (op) fail('Use add(list, x) to put something in a list', line); convert(r, to.t, line); return `${to.c} = ${fresh(r)};`; }
    if (isList(r.t)) convert(r, to.t, line);
    const put = (dst, src) => hasList(dst.t) ? `${dst.c} = ${fresh(src)};` : dst.moves && calls(src.c) ? `{ const ${cdecl(dst.t, `v${++uid}`)} = ${src.c}; ${dst.c} = v${uid}; }` : dst.shared ? `__atomic_store_n(&${dst.c}, ${src.c}, __ATOMIC_RELAXED);` : `${dst.c} = ${src.c};`;
    if (isArr(to.t)) {
      const i = `i${++uid}`;
      if (to.t.dims.length > 1) { if (op) fail('Update one row at a time', line);
        if (isInt(r.t) && isInt(to.t.of)) return `for (int ${i} = 0; ${i} < ${to.t.dims.reduce((a, b) => a * b)}; ${i}++) ((${CT[to.t.of]}*)${to.c})[${i}] = ${convert(r, to.t.of, line).c};`;
        convert(r, to.t, line); if (hasList(to.t)) { const all = to.t.dims.reduce((a, b) => a * b), S = cdecl(to.t.of, '').trim(); return `for (int ${i} = 0; ${i} < ${all}; ${i}++) ((${S} *)${to.c})[${i}] = ${isList(to.t.of) ? 'copy_' + S : 'copy_' + S}(&((${S} *)${r.c})[${i}]);`; } return `memcpy(${to.c}, ${r.c}, sizeof(${to.c}));`; }
      const [b, p] = isArr(r.t) ? settle(r) : hold(r), [d, q] = settle(to), pre = p + q; r = b; to = d;
      const cur = elem(to, i), val = elem(r, i);
      if (isArr(r.t) && (r.t.dims.length !== 1 || r.t.dims[0] !== to.t.dims[0])) fail(`Sizes differ: ${tname(r.t)} into ${tname(to.t)}`, line);
      if (isStruct(to.t.of)) { convert(val, to.t.of, line); return `for (int ${i} = 0; ${i} < ${to.t.dims[0]}; ${i}++) ${cur.c} = ${fresh({ ...val, lv: r.lv })};`; }
      if (r.at) wide(i);
      const loop = `\nUNROLL\nfor (int ${i} = 0; ${i} < ${to.t.dims[0]}; ${i}++) ${put(cur, convert(op ? binop(op, cur, val, line) : val, to.t.of, line))}`;
      return pre ? `{ ${pre}${loop} }` : loop;
    }
    if (isStruct(to.t) && to.shared) fail('Write shared structs one field at a time', line);
    if (to.shared && op && isInt(r.t)) { // a real atomic update, so threads never lose each other's changes
      const v = binop(op, { t: to.t, c: '0' }, r, line);
      return `__atomic_fetch_${{ '+': 'add', '-': 'sub', '|': 'or', '&': 'and', '^': 'xor' }[op]}(&${to.c}, ${(convert(v, to.t, line), rd(r).c)}, __ATOMIC_RELAXED);`;
    }
    return put(to, convert(op ? binop(op, to, r, line) : r, to.t, line));
  }
  const isYes = c => c.k === 'bool' && c.v;
  const returns = b => b.some(s => s.k === 'return' || (s.k === 'if' && s.no.length && returns(s.yes) && returns(s.no)) || (s.k === 'when' && (s.no || s.full) && s.cases.every(c => returns(c.body)) && (!s.no || returns(s.no))) || (s.k === 'while' && isYes(s.c)) || (s.k === 'if' && isYes(s.c) && returns(s.yes)));
  const local = (env, id, t, line) => {
    if (env.v.has(id)) fail(`"${id}" already exists in this block`, line);
    const c = `${id}_${++uid}`; env.v.set(id, { t, c, lv: true, mut: true, here: true }); seen(id, t, line);
    return `${isArr(t) ? '_Alignas(64) ' : ''}${cdecl(t, c)}`;
  };

  const seen = (id, t, line) => { if (opt.info && !id.includes('_' + '_')) opt.info.locals.push({ id, type: tname(t), struct: structOf(t), file: line.file, line: line.n }); }; // for editors
  const structOf = t => isArr(t) ? structOf(t.of) : isStruct(t) ? t.struct : undefined;
  // [1, 2, 3] -> l  fills a list or an array
  function fill(s, env) {
    const { line } = s, vs = s.e.xs.map(x => x.k === 'list' ? fail('A list inside a list only works in a table', line) : rd(ex(x, env)));
    const old = s.to.k === 'name' && (s.t || !lookup(s.to.id, env, line?.file)) ? null : ex(s.to, env);
    if (s.op) fail('Use add(list, x) to put something in a list', line);
    if (old && (!old.lv || !old.mut)) fail('This is read-only. Mark the input "var" to change it', line);
    let t = old ? old.t : s.t ? typeOf(s.t, env) : null;
    if (!t) { if (!vs.length) fail('Say what goes in it, like: [] -> l: int[]', line); const o = vs[0].t; t = listOf(o === 'lit' ? 'i32' : o === 'dlit' || vs.some(v => isDec(v.t)) ? 'f64' : o); }
    const u = `l${++uid}`, of = isList(t) ? t.list : t.of;
    if (!isList(t) && (!isArr(t) || t.dims.length !== 1)) fail(`Can't put a list in ${tname(t)}`, line);
    if (isArr(t) && t.dims[0] !== vs.length) fail(`This list has ${vs.length} values, but ${t.dims[0]} are needed`, line);
    const into = isList(t) ? vs.map(v => `{ ${item(of, v, line)} *more_${lname(t)}(&${u}) = v${uid}; }`) : vs.map((v, i) => `{ ${item(of, v, line)} ${u}[${i}] = v${uid}; }`);
    const made = `${cdecl(t, u)} = {0};\n${into.join('\n')}\n`;
    if (old) return `{ ${made}${isList(t) ? `${old.c} = ${u};` : `memcpy(${old.c}, ${u}, sizeof(${u}));`} }`;
    const d = local(env, s.to.id, t, line), c = env.v.get(s.to.id).c; return isList(t) ? `${made}${d} = ${u};` : `${d}; { ${made}memcpy(${c}, ${u}, sizeof(${u})); }`;
  }
  const broken = new Set();
  let names = [];
  const unknown = (id, line) => { if (broken.has(id)) { const e = new DriftError(''); e.silent = true; throw e; } fail(`Unknown name "${id}"${closest(id, [...names, ...consts.keys(), ...globals.keys(), ...fns.keys(), ...Object.keys(BUILTIN)])}`, line); };
  // For "speed": tells the C compiler which line of Drift code this came from
  const mark = l => opt.speed && l?.file && l.n ? `\n#line ${l.n} ${JSON.stringify(l.file + (l.part ? '~' + l.part : ''))}\n` : '';
  const body = (b, env) => { const e = { v: new Map(), up: env }; return b.map(s => {
    try { const c = st(s, e); return mark(s.line) + c; } catch (x) {
      if (s.k === 'set' && s.to.k === 'name' || s.k === 'var' || s.k === 'const') broken.add(s.id ?? s.to.id); // don't complain again about names this line would have made
      if (!(x.silent)) note(x);
      return '';
    }
  }).join('\n'); };
  function st(s, env) {
    const { line } = s;
    switch (s.k) {
      case 'expr': return ex(s.e, env).c + ';';
      case 'const': { const r = ex(s.e, env); if (r.k === undefined) fail('A const must be known when compiling. Use an arrow for other values', line); env.v.set(s.id, r); return ''; }
      case 'var': if (s.raw && hasText(typeOf(s.t, env))) fail("raw can't be used with text or lists", line); return `${local(env, s.id, typeOf(s.t, env), line)}${s.raw ? '' : ' = {0}'};`; // zeroed unless raw
      case 'when': {
        const r = rd(ex(s.e, env)), u = `w${++uid}`, seen = new Set();
        if (r.t !== 'text' && (!isInt(r.t) || isDec(r.t))) fail(`"when" needs a number, enum or text, got ${tname(r.t)}`, line);
        const v = r.k !== undefined ? r : { t: r.t === 'lit' ? 'i32' : r.t, c: u };
        let out = r.k !== undefined ? '' : `const ${r.t === 'text' ? 'char *' : CT[v.t]} ${u} = ${r.t === 'text' ? txt(r.c) : r.c};\n`, tests = [];
        for (const c of s.cases) {
          let any = null;
          for (const x of c.vs) {
            const y = ex(x, env);
            if (y.k !== undefined) { if (seen.has(y.k)) fail('This value was already handled above', c.line); seen.add(y.k); }
            const t = binop('==', v, y, c.line);
            any = any === null ? t : any.k === 1n || t.k === 1n ? K(1n, 'bool') : any.k === 0n ? t : t.k === 0n ? any : { t: 'bool', c: `(${any.c} || ${t.c})` };
          }
          tests.push([any, c.body]);
        }
        if (enums.has(r.t)) {
          const miss = enums.get(r.t).filter((_, i) => !seen.has(BigInt(i)));
          if (miss.length && !s.no) fail(`This "when" forgets ${miss.join(', ')}. Handle ${miss.length > 1 ? 'them' : 'it'}, or add "else"`, line);
          s.full = !miss.length;
        }
        let chain = s.no ? `{\n${body(s.no, env)}\n}` : '{ }';
        for (const [t, b] of tests.reverse()) chain = t.k === 0n ? chain : t.k === 1n ? `{\n${body(b, env)}\n}` : `if (${t.c}) {\n${body(b, env)}\n} else ${chain}`;
        return `{\n${out}${chain}\n}`;
      }
      case 'set': {
        if (s.e.k === 'list') return fill(s, env);
        const r = ex(s.e, env);
        if (s.to.k === 'name' && (s.t || !lookup(s.to.id, env, line?.file))) {
          if (s.op) unknown(s.to.id, line);
          let t = s.t ? typeOf(s.t, env) : r.t;
          if (t === 'dlit') t = 'f64';
          if (t === 'lit') t = r.k === undefined ? 'i32' : BigInt.asIntN(32, r.k) === r.k ? 'i32' : 'i64';
          if (t === 'void') fail('This function returns nothing to store', line);
          if (isArr(t)) { const dcl = local(env, s.to.id, t, line); return `${dcl}; ${store(env.v.get(s.to.id), '', r, line)}`; }
          const v = fresh(convert(r, t, line));
          return `${local(env, s.to.id, t, line)} = ${v};`;
        }
        const to = ex(s.to, env);
        if (!to.lv) fail("Can't store here", line);
        if (!to.mut) fail('This is read-only. Mark the input "var" to change it', line);
        return store(to, s.op, r, line);
      }
      case 'if': {
        const c = cond(ex(s.c, env), line);
        if (c.k !== undefined) return `{\n${body(c.k ? s.yes : s.no, env)}\n}`;
        return `if (${c.c}) {\n${body(s.yes, env)}\n}${s.no.length ? ` else {\n${body(s.no, env)}\n}` : ''}`;
      }
      case 'while': return `while (${cond(ex(s.c, env), line).c}) {\n${body(s.body, env)}\n}`;
      case 'each': {
        const e = { v: new Map(), up: env }, i = `${s.id}_${++uid}`;
        if (s.from.k === 'name' && enums.has(s.from.id) && !s.to) { s = { ...s, from: { k: 'num', v: 0n, line }, to: { k: 'num', v: BigInt(enums.get(s.from.id).length), line }, open: true, by: s.from.id }; }
        const a = rd(ex(s.from, env));
        if (!s.to && (isList(a.t) || (isArr(a.t) && a.t.dims.length === 1 && !a.at))) { // everything in a list, in order. It may grow or shrink on the way
          const of = isList(a.t) ? a.t.list : a.t.of, q = `q${i}`, k = `k${i}`, T = cdecl(of, '').trim(), L = isList(a.t) && lname(a.t);
          const from = L ? a.lv ? `const ${L} *${q} = &${a.c};` : `const ${L} ${q}_ = ${a.c}; const ${L} *${q} = &${q}_;` : `const ${T} *${q} = ${a.c};`, one = L ? `(*${q}).p[${k}]` : `${q}[${k}]`;
          e.v.set(s.id, { t: of, c: isStruct(of) ? `(*${i})` : i, lv: true, mut: false }); seen(s.id, of, line);
          return `{ ${from}\nfor (int32_t ${k} = 0; ${k} < ${L ? `(*${q}).n` : a.t.dims[0]}; ${k}++) {\n${isStruct(of) ? `const ${T} *${i} = &${one};` : `const ${T} ${i} = ${one};`}\n${body(s.body, e)}\n} }`;
        }
        e.v.set(s.id, { t: s.by ?? (enums.has(a.t) && s.to ? a.t : 'i32'), c: i, lv: true, mut: false }); seen(s.id, e.v.get(s.id).t, line);
        if (!s.to) {
          if (a.t !== 'bits') fail(`each needs bits, a list or a range like 0 upto n, got ${tname(a.t)}`, line);
          return `for (uint64_t b${i} = ${a.c}; b${i}; b${i} &= b${i} - 1) {\nconst int32_t ${i} = __builtin_ctzll(b${i});\n${body(s.body, e)}\n}`;
        }
        const b = whole(ex(s.to, env), line);
        return `for (int32_t ${i} = ${whole(a, line).c}, n${i} = ${b.c}; ${i} ${s.open ? '<' : '<='} n${i}; ${i}++) {\n${body(s.body, e)}\n}`;
      }
      case 'return':
        if (!s.e) { if (fn.ret !== 'void') fail('This function must return a value', line); return 'return;'; }
        if (fn.ret === 'void') fail('Add a result type to this function, like fn f(): int', line);
        if (s.e.k === 'list') fail('Store a list like [1, 2, 3] in a variable first', line);
        { const r = convert(ex(s.e, env), fn.ret, line); return `return ${fresh({ ...r, mine: r.here })};`; } // what is made here may leave as it is
      case 'stop': return 'break;';
      case 'skip': return 'continue;';
      case 'parallel': {
        usesPar = true;
        const d = fns.get(s.f) ?? fail(`Unknown function "${s.f}"`, line), i = instance(d, s.spec.map(x => kint(x, env, 'An input in [ ]')), line);
        if (i.ps.length !== 1 || i.ps[0].t !== 'i32' || i.ret !== 'void') fail(`parallel needs a function like fn ${s.f}(id: int)`, line);
        return `dr_parallel(${whole(ex(s.n, env), line).c}, ${i.c});`;
      }
    }
  }

  const starting = (d, t, line) => { const r = ex(d.e, null); if (!isInt(t) && t !== 'text') fail('Only a single value can have a starting value here. Fill it in "startup"', line); if (!isKnown(r)) kint(d.e, null, 'A starting value'); return r.k !== undefined && !isDec(t) && t !== 'text' ? num(r.k) : convert(r, t, line).c; };
  if (searches.length) HOW.forEach((h, i) => { known.set(h, { file: 'Drift', n: 0 }); consts.set(h, K(BigInt(i))); });
  for (const d of decls) if (d.k === 'fn') { define(d.id, d.line); fns.set(d.id, d); }
  stopIfWrong();
  for (const d of decls) try {
    const { line } = d;
    if (d.k === 'const') { define(d.id, line); let v = ex(d.e, null); if (!isKnown(v)) kint(d.e, null, 'A const'); const t = d.t && typeOf(d.t, null); consts.set(d.id, v.t === 'text' ? convert(v, t ?? 'text', line) : t ? (v.k !== undefined && !isDec(t) ? K(v.k, t) : convert(v, t, line)) : v.k !== undefined ? K(v.k) : v); }
    if (d.k === 'enum') {
      if (d.id) { define(d.id, line); enums.set(d.id, d.ids); TYPES[d.id] = d.id; CT[d.id] = 'uint8_t'; BITS[d.id] = 8; heads.push(`static const char *const names_${d.id}[] = { ${d.ids.map(x => `"${x}"`).join(', ')} };`); }
      if (d.ids.length > 256) fail('An enum holds at most 256 names', line);
      d.ids.forEach((id, i) => { define(id, line); consts.set(id, K(BigInt(i), d.id ?? 'lit')); });
    }
    if (d.k === 'struct') {
      define(d.id, line);
      const f = new Map(d.fields.map(([n, t]) => [n, typeOf(t, null)]));
      structs.set(d.id, f);
      heads.push(`typedef struct {\n${[...f].map(([n, t]) => cdecl(t, n) + ';').join('\n')}\n} ${d.id};`);
      if (hasList({ struct: d.id })) heads.push(`${LIB} ${d.id} copy_${d.id}(const ${d.id} *q) {\n${d.id} r = *q;\n${[...f].filter(([, t]) => hasList(t)).map(([n, t]) => isArr(t) ? `for (int32_t i = 0; i < ${t.dims.reduce((a, b) => a * b)}; i++) { ((${t.of.struct} *)r.${n})[i] = copy_${t.of.struct}(&((${t.of.struct} *)(*q).${n})[i]); }` : `r.${n} = copy_${isList(t) ? lname(t) : t.struct}(&(*q).${n});`).join('\n')}\nreturn r;\n}`);
      if (d.size) heads.push(`_Static_assert(sizeof(${d.id}) == ${kint(d.size, null, 'A struct size')}, "${line.file}:${line.n}: struct ${d.id} is not the size you asked for");`);
    }
    if (d.k === 'global' || d.k === 'table') {
      define(d.id, line);
      const base = typeOf(d.t, null), t = d.k === 'table' ? arrOf(base, d.ps.map(p => sizeBy(p[1], null, 'A table size'))) : base;
      if (d.k === 'table' && (isArr(base) || isList(base))) fail('A table holds single values', line);
      if (d.kind === 'shared' && hasList(t)) fail("Threads can't share a list that grows. Give each its own, or use an array", line);
      if (d.kind === 'shared' && holds(t, isDec)) fail("A shared variable can't hold decimal numbers. Give each thread its own, and add them up at the end", line);
      if (hasText(t)) roots.push(`dr_root(&g_${d.id}, sizeof(g_${d.id}));`);
      if (d.file && hasText(t)) fail("Text and lists can't be filled from a file's bytes", line);
      if (d.file) { // the file's bytes become part of the program
        const file = path.join(d.dir, d.file), want = sizeOf(t);
        if (!fs.existsSync(file)) fail(`Can't find the file "${d.file}"`, line);
        const raw = fs.readFileSync(file);
        if (raw.length !== want) fail(`"${d.file}" has ${raw.length} bytes, but ${tname(t)} needs ${want}`, line);
        if (opt.web) { heads.push(`static const ${cdecl(t, `g_${d.id}`)} = __data(${opt.web.push(raw) - 1});`); globals.set(d.id, { t, c: `g_${d.id}`, lv: true, mut: false }); continue; }
        const all = Buffer.concat([raw, Buffer.alloc((8 - want % 8) % 8)]), w = [];
        for (let i = 0; i < all.length; i += 8) w.push(`0x${all.readBigUInt64LE(i).toString(16)}ULL`);
        heads.push(`static const _Alignas(64) union { uint64_t raw[${w.length}]; ${cdecl(t, 'v')}; } g_${d.id} = { { ${w.join(',')} } };`);
        globals.set(d.id, { t, c: `g_${d.id}.v`, lv: true, mut: false });
        continue;
      }
      if (d.k === 'table' && d.e.k === 'list') { // a written-out table
        const read = (e, dims) => {
          if (!dims.length) return [convert(ex(e, null), base, e.line ?? line)];
          if (e.k !== 'list') fail('This table needs a list for each row', e.line ?? line);
          if (e.xs.length !== dims[0]) fail(`This list has ${e.xs.length} values, but ${dims[0]} are needed`, e.line);
          return e.xs.flatMap(x => read(x, dims.slice(1)));
        };
        const vs = read(d.e, t.dims), fixed = vs.every(v => v.k !== undefined || v.d !== undefined);
        globals.set(d.id, { t, c: `g_${d.id}`, lv: true, mut: false });
        heads.push(`static ${fixed ? 'const ' : ''}_Alignas(64) ${cdecl(t, `g_${d.id}`)}${fixed ? ` = { ${vs.map(v => v.c).join(', ')} }` : ''};`);
        d.filled = fixed ? [] : vs;
        continue;
      }
      const c = `g_${d.id}`, big = isArr(t) && t.dims.reduce((a, b) => a * b, 1) >= 1 << 18;
      globals.set(d.id, { t, c, lv: true, mut: d.k === 'global', shared: d.kind === 'shared' });
      const own = d.kind === 'own', first = d.k === 'global' && d.e ? starting(d, t, line) : '';
      const decl = `_Alignas(${big && !own ? 'DR_BIG' : isArr(t) || isStruct(t) ? 64 : 8}) ${cdecl(t, c)}`;
      if (own) owns.push({ c, decl, first });
      const full = `static ${own ? '_Thread_local ' : ''}${decl}${first && ` = ${first}`};`;
      if (/__tt$/.test(d.id) && !opt.web) { // a search's memory: it can change size while running
        heads.push(`static _Alignas(DR_BIG) ${cdecl(t, `${c}_first`)}; static ${cdecl(t.of, `*${c}`)} = ${c}_first;`); init.push(`dr_huge(${c}, sizeof(${c}_first));`); continue;
      }
      heads.push(own && !opt.web ? `#ifndef DR_OWN_BLOCK\n${full}\n#endif` : full);
      if (big && d.kind !== 'own') init.push(`dr_huge(${c}, sizeof(${c}));`);
    }
  } catch (e) { note(e); }
  stopIfWrong();
  fn = { ret: 'void' };
  for (const d of decls) try {
    if (d.filled) { d.filled.forEach((v, i) => init.push(`((${CT[globals.get(d.id).t.of]}*)g_${d.id})[${i}] = ${v.c};`)); continue; }
    if (d.k === 'table') {
      const env = { v: new Map(), up: null }, g = globals.get(d.id), is = [];
      d.ps.forEach(([n], j) => { const i = `t${++uid}`; is.push([i, g.t.dims[j]]); env.v.set(n, { t: g.t.by[j] ?? 'i32', c: i, lv: true }); });
      const v = convert(ex(d.e, env), g.t.of, d.line);
      init.push(`${is.map(([i, n]) => `for (int32_t ${i} = 0; ${i} < ${n}; ${i}++)`).join(' ')} ${g.c}${is.map(([i]) => `[${i}]`).join('')} = ${v.c};`);
    }
    if (d.k === 'startup') init.push(`{\n${body(d.body, null)}\n}`);
  } catch (e) { if (!e.silent) note(e); }
  stopIfWrong();
  if (opt.info) { // for editors: what every name is
    for (const [s, f] of structs) opt.info.structs[s] = [...f].map(([id, t]) => ({ id, type: tname(t), struct: structOf(t) }));
    for (const [id, line] of known) if (!id.includes('__')) opt.info.names.push({ id, kind: fns.has(id) ? 'function' : structs.has(id) || enums.has(id) ? 'type' : consts.has(id) ? 'constant' : 'variable', type: globals.has(id) ? tname(globals.get(id).t) : undefined, struct: globals.has(id) ? structOf(globals.get(id).t) : undefined, file: line?.file, line: line?.n });
    opt.info.builtin = Object.keys(BUILTIN).filter(x => !x.startsWith('__')); opt.info.types = Object.keys(TYPES);
  }
  if (opt.test && !tests.length) throw new DriftError(`${FILE} has no tests. Write one like this:\n\ntest "two and two"\n  check(2 + 2 == 4)\nend`);
  if (!fns.has('main') && !opt.info && !opt.test) throw new DriftError(`${FILE}: add fn main() as the starting point`);
  const begin = () => opt.test ? `const int64_t dr_t = atoll(dr_arg(0));\n${tests.map((_, i) => `if (dr_t == ${i}) f_test__${i}();`).join('\n')}` : `${main.c}();`;
  const main = fns.has('main') ? instance(fns.get('main'), [], fns.get('main').line) : null;
  if (main && (main.ps.length || main.ret !== 'void')) fail('main takes no inputs and returns nothing', main.d.line);
  // Check every function, even ones nobody calls (those with [ ] inputs need a caller)
  for (const d of fns.values()) if (!d.cps.length) try { instance(d, [], d.line); } catch (e) { note(e); }
  const empty = () => {
    while (queue.length) {
      const i = queue.shift(), env = { v: new Map(), up: i.env };
      i.ps.forEach(p => { env.v.set(p.n, { t: p.t, c: p.ref ? `(*${p.n}_)` : `${p.n}_`, lv: true, mut: p.mut || !p.ref }); seen(p.n, p.t, i.d.line); });
      fn = i;
      const code = body(i.d.body, env);
      if (i.ret !== 'void' && !returns(i.d.body)) try { fail(`${i.d.id.split('__').pop()} can reach its end without returning a value`, i.d.line); } catch (e) { note(e); }
      NAMES.set(i.c, i.d.id);
      const c = `${mark(i.d.line)}${i.sig} {\n${code}\n}`; let last = ''; // every line of C keeps the Drift line it came from
      bodies.push(opt.speed ? c.split('\n').map(x => x.startsWith('#line') ? (last = x, '') : x && !/^(UNROLL|WIDE_SUM)/.test(x) ? `${last}\n${x}` : x).join('\n') : c);
    }
  };
  empty();
  // Functions with [ ] inputs that nobody used yet: check one copy, so mistakes don't stay hidden
  const used = new Set([...done.values()].map(x => x.d));
  for (const d of fns.values()) if (d.cps.length && !used.has(d) && !d.id.includes('__')) try {
    const c = d.cps.map(x => choices(x, d.line));
    if (c.every(Boolean)) instance(d, c.map(x => BigInt(x.lo)), d.line);
  } catch (e) { note(e); }
  empty();
  stopIfWrong();
  if (opt.info) return '';
  if (opt.web) return [...heads, ...protos, ...bodies, `static void dr_main(void) {\n${init.join('\n')}\n${begin()}\n}`].join('\n');
  return [RUNTIME, opt.tune ? `static int32_t dr_tune[] = { ${TUNES.map(t => t.v).join(', ') || 0} };` : '', usesPar ? PARALLEL : '', ...heads, ownBlock(owns), ...protos, ...bodies, opt.speed ? `\n#line 1 "start"${require('./speed.js').sampler(opt.speed)}` : '',
    `/* A function of its own, so everything it keeps lies below the place where dr_base points. In main itself it may not: on ARM it doesn't */\nstatic __attribute__((noinline, noclone)) void dr_main(void) {\n${[...roots, ...init].join('\n')}\n${begin()}\n}\nint main(int argc, char **argv) {\ndr_base = __builtin_frame_address(0); dr_argc = argc; dr_argv = argv; setvbuf(stdout, 0, _IOLBF, 1 << 16);\ndr_own_start();\n${opt.tune ? 'const char *te = getenv("DRIFT_TUNE"); for (int i = 0; te && *te; i++) { dr_tune[i] = atoi(te); te = strchr(te, \',\'); if (te) te++; }\n' : ''}dr_main();\nreturn 0;\n}`].join('\n');
}

// "own" variables: each thread has its own copy. gcc for Windows reaches those through a slow function call every
// time, so there they sit together in one block, and its address is read straight from the thread's own record.
// (Not with inline assembly: gcc then stops using vector instructions in every loop around it.)
const ownBlock = owns => `#ifdef DR_OWN_BLOCK
struct dr_own { ${owns.map(o => `${o.decl};`).join(' ')} _Alignas(64) char end_[64]; };
static uint64_t dr_slot;
static inline __attribute__((always_inline, unused)) struct dr_own *dr_own(void) { return *(struct dr_own *__seg_gs *)(0x1480 + dr_slot * 8); }
static void dr_own_new(void) {
  struct dr_own *p = _aligned_malloc(sizeof *p, 64);
  if (!p) { fprintf(stderr, "Out of memory\\n"); exit(1); }
  memset(p, 0, sizeof *p); ${owns.filter(o => o.first).map(o => `p->${o.c} = ${o.first};`).join(' ')}
  TlsSetValue(dr_slot, p);
}
static void dr_own_free(void) { _aligned_free(TlsGetValue(dr_slot)); }
static void dr_own_start(void) { dr_slot = TlsAlloc(); if (dr_slot > 63) { fprintf(stderr, "Too many thread slots in use\\n"); exit(1); } dr_own_new(); }
${owns.map(o => `#define ${o.c} (dr_own()->${o.c})`).join('\n')}
#else
static inline void dr_own_new(void) {}
static inline void dr_own_free(void) {}
static inline void dr_own_start(void) {}
#endif`;
const RUNTIME = `#define _GNU_SOURCE
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <time.h>
#ifdef _WIN32
#include <windows.h>
#include <io.h>
#include <conio.h>
#undef min
#undef max
#define read _read
#ifdef __x86_64__
#define DR_OWN_BLOCK
#endif
#define DR_BIG 64
#define DR_FLUSH fflush(stdout)
#elif defined(__wasm__)
#include <unistd.h>
#define DR_BIG 64
#define DR_FLUSH (void)0
#else
#include <poll.h>
#include <unistd.h>
#include <sys/mman.h>
#define DR_FLUSH (void)0
#ifdef __APPLE__
#define DR_BIG 64
#else
#define DR_BIG 2097152
#endif
#endif
/* Whole lists at a time. Two lists are either the same one or completely apart, never half on top of each other. clang
   can't know that: without being told, it goes one number at a time when a list is updated in place */
#ifdef __clang__
#define UNROLL _Pragma("clang loop vectorize(assume_safety)")
/* On its own, clang sums products of small numbers with only half of each wide instruction */
#define WIDE_SUM _Pragma("clang loop vectorize(assume_safety) vectorize_width(32)")
#else
#define UNROLL _Pragma("GCC unroll 4")
#define WIDE_SUM UNROLL
#endif
/* The first AMD Zen processors have PEXT, but a very slow one */
#if defined(__BMI2__) && !defined(__znver1__) && !defined(__znver2__)
#define DR_FAST_PEXT true
#else
#define DR_FAST_PEXT false
#endif
#ifdef __BMI2__
#include <immintrin.h>
#define dr_pext(a, m) _pext_u64(a, m)
#define dr_pdep(a, m) _pdep_u64(a, m)
#else
static uint64_t dr_pext(uint64_t a, uint64_t m) { uint64_t r = 0; for (uint64_t b = 1; m; b <<= 1, m &= m - 1) if (a & m & -m) r |= b; return r; }
static uint64_t dr_pdep(uint64_t a, uint64_t m) { uint64_t r = 0; for (uint64_t b = 1; m; b <<= 1, m &= m - 1) if (a & b) r |= m & -m; return r; }
#endif
#define MM(T) static inline __attribute__((unused)) T MIN_##T(T a, T b) { return a < b ? a : b; } static inline __attribute__((unused)) T MAX_##T(T a, T b) { return a > b ? a : b; }
MM(int8_t) MM(uint8_t) MM(int16_t) MM(uint16_t) MM(int32_t) MM(uint32_t) MM(int64_t) MM(uint64_t) MM(float) MM(double)
static int dr_argc; static char **dr_argv; static bool dr_eof;
static inline __attribute__((unused)) int64_t dr_at(int64_t i, int64_t n, const char *f, int l) { if (i < 0 || i >= n) { fflush(stdout); fprintf(stderr, "%s:%d: position %lld is outside 0 to %lld\\n", f, l, (long long)i, (long long)n - 1); exit(1); } return i; }
static inline __attribute__((unused)) const char *dr_name(const char *const *l, int n, int i) { return i < n ? l[i] : "?"; }
static inline __attribute__((unused)) void dr_lost(void) { fflush(stdout); fprintf(stderr, "A value in [ ] is outside its range\\n"); exit(1); }
#include <math.h>
#include <errno.h>
#include <sys/stat.h>
/* ---- memory for text and lists. Nobody has to give it back: now and then the program looks at every place that can
   still lead to a piece of it (its variables, and the stack), and frees what nothing leads to. That only happens while
   no other threads run. What looks like an address counts as one, so at worst a piece is kept too long */
typedef struct { char *p; size_t n; bool leads, live; } dr_block;
static dr_block *dr_blocks; static size_t dr_count, dr_room, dr_new_bytes, dr_limit = 16 << 20;
static struct { void *p; size_t n; } dr_roots[4096]; static int dr_nroots; static void *dr_base; static int dr_busy;
static _Thread_local const char *dr_last; static _Thread_local int64_t dr_last_n; /* the last text measured */
static __attribute__((unused)) void dr_root(void *p, size_t n) { if (dr_nroots < 4096) { dr_roots[dr_nroots].p = p; dr_roots[dr_nroots++].n = n; } else dr_limit = SIZE_MAX; }
static __attribute__((noreturn)) void dr_die(const char *what) { fflush(stdout); fprintf(stderr, "%s\\n", what); exit(1); }
#ifdef __wasm__
#define DR_LOCK
#define DR_UNLOCK
static void dr_collect(void) {} /* the stack can't be looked at there, and programs in a browser don't run for long */
#else
#include <pthread.h>
static pthread_mutex_t dr_mutex = PTHREAD_MUTEX_INITIALIZER;
#define DR_LOCK if (__atomic_load_n(&dr_busy, __ATOMIC_RELAXED)) pthread_mutex_lock(&dr_mutex)
#define DR_UNLOCK if (__atomic_load_n(&dr_busy, __ATOMIC_RELAXED)) pthread_mutex_unlock(&dr_mutex)
static int dr_order(const void *a, const void *b) { char *x = ((dr_block *)a)->p, *y = ((dr_block *)b)->p; return (x > y) - (x < y); }
static __attribute__((no_sanitize("undefined"))) void dr_mark(const void *from, const void *to) {
  for (void *const *a = (void *const *)(((uintptr_t)from + sizeof(void *) - 1) & -sizeof(void *)); (const char *)(a + 1) <= (const char *)to; a++) {
    char *v = *(void *const volatile *)a; if (!dr_count || v < dr_blocks[0].p || v > dr_blocks[dr_count - 1].p + dr_blocks[dr_count - 1].n) continue;
    size_t lo = 0, hi = dr_count; while (hi - lo > 1) { size_t m = (lo + hi) / 2; if (dr_blocks[m].p <= v) lo = m; else hi = m; }
    dr_block *b = &dr_blocks[lo]; if (v > b->p + b->n || b->live) continue;
    b->live = true; if (b->leads) dr_mark(b->p, b->p + b->n);
  }
}
static __attribute__((noinline)) void dr_collect(void) {
  __builtin_unwind_init(); /* puts the registers on the stack */
  void *volatile here = &here;
#ifdef __aarch64__
  uint64_t kept[8]; __asm__ volatile("stp d8, d9, [%0]\\n stp d10, d11, [%0, 16]\\n stp d12, d13, [%0, 32]\\n stp d14, d15, [%0, 48]" : : "r"(kept) : "memory"); dr_mark(kept, kept + 8); /* an address can be kept there too */
#endif
  if (dr_count) qsort(dr_blocks, dr_count, sizeof *dr_blocks, dr_order);
  dr_mark((const void *)&here, dr_base);
  for (int i = 0; i < dr_nroots; i++) dr_mark(dr_roots[i].p, (char *)dr_roots[i].p + dr_roots[i].n);
  size_t k = 0, live = 0;
  for (size_t i = 0; i < dr_count; i++) if (dr_blocks[i].live) { dr_blocks[i].live = false; live += dr_blocks[i].n + 48; dr_blocks[k++] = dr_blocks[i]; } else free(dr_blocks[i].p);
  dr_count = k; dr_new_bytes = 0; dr_limit = live > 16 << 20 ? live : 16 << 20; dr_last = 0;
}
#endif
static __attribute__((unused)) void *dr_new(int64_t n, bool leads) {
#ifdef DR_STRESS
  if (!dr_busy) dr_collect();
#else
  if (dr_new_bytes > dr_limit && !dr_busy) dr_collect();
#endif
  char *p = malloc(n + 1);
  if (!p && !dr_busy) { dr_collect(); p = malloc(n + 1); }
  if (!p) dr_die("Out of memory");
#ifdef DR_STRESS
  memset(p, 0xfd, n + 1);
#endif
  DR_LOCK;
  if (dr_count == dr_room) { dr_room = dr_room ? dr_room * 2 : 1024; dr_blocks = realloc(dr_blocks, dr_room * sizeof *dr_blocks); if (!dr_blocks) dr_die("Out of memory"); }
  dr_blocks[dr_count++] = (dr_block){ p, n, leads, false }; dr_new_bytes += n + 48;
  DR_UNLOCK;
  return p;
}
static inline __attribute__((unused)) void dr_move(void *a, const void *b, int64_t n) { if (n > 0) memmove(a, b, n); }
static inline __attribute__((unused)) void dr_zero(void *a, int64_t n) { if (n > 0) memset(a, 0, n); }
static __attribute__((unused)) int64_t dr_most(int64_t n) { if (n > INT32_MAX) dr_die("A list can hold about 2 billion values at most"); return n; }
static __attribute__((unused)) int64_t dr_more(int64_t n) { if (n == INT32_MAX) dr_most(n + 1); n = n < 8 ? 8 : n + n / 2; return n > INT32_MAX ? INT32_MAX : n; }
/* ---- text. It never changes once it is made, so variables can share it */
static __attribute__((unused)) const char *dr_keep(const char *s, int64_t n) { char *p = dr_new(n + 1, false); memcpy(p, s, n); p[n] = 0; return p; }
static __attribute__((unused, format(printf, 1, 2))) const char *dr_make(const char *f, ...) {
  va_list a, b; va_start(a, f); va_copy(b, a); int n = vsnprintf(0, 0, f, a); va_end(a); if (n < 0) dr_die("This text is too long");
  char *p = dr_new((int64_t)n + 1, false); vsnprintf(p, (size_t)n + 1, f, b); va_end(b); return p;
}
static __attribute__((unused)) int64_t dr_measure(const char *s) { if (s != dr_last) { dr_last = s; dr_last_n = strlen(s); } return dr_last_n; }
static __attribute__((unused)) int32_t dr_length(const char *s) { return dr_measure(s); }
static __attribute__((unused)) int32_t dr_char(const char *s, int64_t i) { return i >= 0 && i < dr_measure(s) ? (int32_t)(unsigned char)s[i] : 0; }
static __attribute__((unused)) const char *dr_part(const char *s, int64_t i, int64_t n) { int64_t k = dr_measure(s); if (i < 0) { n += i; i = 0; } if (i > k) i = k; if (n > k - i) n = k - i; return n > 0 ? dr_keep(s + i, n) : ""; }
static __attribute__((unused)) int32_t dr_find(const char *s, const char *what, int64_t from) { const char *p = strstr(s + from, what); return p ? p - s : -1; }
static __attribute__((unused)) const char *dr_letter(int64_t c) { char b = c; return b ? dr_keep(&b, 1) : ""; }
static __attribute__((unused)) const char *dr_word(const char *s, int64_t i) {
  if (i < 0) return "";
  for (;;) { while (*s == ' ' || *s == '\\t') s++; if (!i--) break; while (*s && *s != ' ' && *s != '\\t') s++; }
  int64_t n = 0; while (s[n] && s[n] != ' ' && s[n] != '\\t') n++; return n ? dr_keep(s, n) : "";
}
/* ---- decimal numbers */
static inline __attribute__((unused)) double dr_cut(double x, double lo, double hi) { return x != x ? 0 : x < lo ? lo : x > hi ? hi : x; }
static inline __attribute__((unused)) int64_t dr_i64(double x) { return x != x ? 0 : x >= 9223372036854775807.0 ? INT64_MAX : x <= -9223372036854775808.0 ? INT64_MIN : (int64_t)x; }
static inline __attribute__((unused)) uint64_t dr_u64(double x) { return x >= 18446744073709551615.0 ? UINT64_MAX : x >= 0 ? (uint64_t)x : 0; }
/* The shortest way to write a number that still reads back as the same one, with 15 digits at most: 0.1 + 0.2 shows as 0.3 */
static const char *dr_show(double x, bool small) {
  static _Thread_local char b[64][40]; static _Thread_local int k; char *o = b[k = (k + 1) & 63], t[40];
  if (x != x) return "nan"; if (x - x != 0) return x > 0 ? "inf" : "-inf"; if (x == 0) return "0";
  int p = 0; for (; p < 15; p++) { snprintf(t, sizeof t, "%.*e", p, x); if (small ? strtof(t, 0) == (float)x : strtod(t, 0) == x) break; }
  char d[24], *w = o; int n = 0; const char *s = t; if (*s == '-') { *w++ = '-'; s++; }
  for (; *s != 'e'; s++) if (*s != '.') d[n++] = *s; int e = atoi(s + 1); while (n > 1 && d[n - 1] == '0') n--;
  if (e < -5 || e > 15) { *w++ = d[0]; if (n > 1) { *w++ = '.'; for (int i = 1; i < n; i++) *w++ = d[i]; } snprintf(w, 8, "e%d", e); return o; }
  if (e < 0) { *w++ = '0'; *w++ = '.'; for (int i = -1; i > e; i--) *w++ = '0'; }
  for (int i = 0; i < n || i <= e; i++) { *w++ = i < n ? d[i] : '0'; if (i == e && i + 1 < n) *w++ = '.'; }
  *w = 0; return o;
}
static __attribute__((unused)) const char *dr_dec(double x) { return dr_show(x, false); }
static __attribute__((unused)) const char *dr_dec32(float x) { return dr_show(x, true); }
static __attribute__((unused)) const char *dr_digits(double x, int64_t n) {
  if (x - x != 0) return dr_dec(x); char b[400]; n = n < 0 ? 0 : n > 50 ? 50 : n; snprintf(b, sizeof b, "%.*f", (int)n, x);
  return *b == '-' && !b[strspn(b, "-0.")] ? dr_keep(b + 1, strlen(b + 1)) : dr_keep(b, strlen(b));
}
static __attribute__((unused)) double dr_number(const char *s) { char b[64]; size_t n; while (*s == ' ' || *s == '\\t') s++; n = strspn(s, "0123456789+-.eE"); if (n > 63) n = 63; memcpy(b, s, n); b[n] = 0; return strtod(b, 0); }
/* ---- files: a number from 1 up, or 0 if it couldn't be opened */
static FILE *dr_files[256];
#ifdef _WIN32
static FILE *dr_fopen(const char *p, const char *how) { wchar_t w[2048], m[8]; for (int i = 0; i < 8; i++) { m[i] = how[i]; if (!how[i]) break; } if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, p, -1, w, 2048) && !MultiByteToWideChar(CP_ACP, 0, p, -1, w, 2048)) return 0; return _wfopen(w, m); }
#define DR_GETC _getc_nolock
#define DR_SEEK _fseeki64
#define DR_TELL _ftelli64
#else
static FILE *dr_fopen(const char *p, const char *how) { struct stat s; if (!stat(p, &s) && S_ISDIR(s.st_mode)) return 0; return fopen(p, how); }
#define DR_GETC getc_unlocked
#define DR_SEEK fseeko
#define DR_TELL ftello
#endif
static __attribute__((unused)) int32_t dr_open(const char *name, int how) {
  FILE *f = dr_fopen(name, how == 0 ? "rb" : how == 1 ? "wb" : "ab"); if (!f) return 0;
  setvbuf(f, 0, _IOFBF, 1 << 16); int i = 0; DR_LOCK; for (i = 1; i < 256 && dr_files[i]; i++); if (i < 256) dr_files[i] = f; DR_UNLOCK;
  if (i == 256) { fclose(f); return 0; } return i;
}
static __attribute__((unused)) FILE *dr_file(int64_t f, const char *where, int line) { if (f < 1 || f > 255 || !dr_files[f]) { fflush(stdout); fprintf(stderr, "%s:%d: this file isn't open. Opening a file gives 0 when it can't be done\\n", where, line); exit(1); } return dr_files[f]; }
static __attribute__((unused)) const char *dr_file_line(int64_t f, const char *where, int line) {
  FILE *h = dr_file(f, where, line); static _Thread_local char *b; static _Thread_local size_t room; size_t n = 0; int c;
  while ((c = DR_GETC(h)) != EOF && c != '\\n') { if (n + 1 >= room) { room = room ? room * 2 : 256; b = realloc(b, room); if (!b) dr_die("Out of memory"); } b[n++] = c; }
  if (n && b[n - 1] == '\\r') n--; return n ? dr_keep(b, n) : "";
}
static __attribute__((unused)) bool dr_file_more(int64_t f, const char *where, int line) { FILE *h = dr_file(f, where, line); int c = getc(h); if (c == EOF) return false; ungetc(c, h); return true; }
static __attribute__((unused)) int64_t dr_get(int64_t f, const char *where, int line, void *p, int64_t n) { return n > 0 ? fread(p, 1, n, dr_file(f, where, line)) : 0; }
static __attribute__((unused)) bool dr_put(int64_t f, const char *where, int line, const void *p, int64_t n) { FILE *h = dr_file(f, where, line); return n <= 0 || fwrite(p, 1, n, h) == (size_t)n; }
static __attribute__((unused)) bool dr_close(int64_t f, const char *where, int line) { FILE *h = dr_file(f, where, line); bool ok = !ferror(h); DR_LOCK; dr_files[f] = 0; DR_UNLOCK; return !fclose(h) && ok; }
static __attribute__((unused)) int64_t dr_file_size(const char *name) { FILE *h = dr_fopen(name, "rb"); if (!h) return -1; DR_SEEK(h, 0, SEEK_END); int64_t n = DR_TELL(h); fclose(h); return n; }
static __attribute__((unused)) const char *dr_read_file(const char *name) {
  FILE *h = dr_fopen(name, "rb"); if (!h) return ""; size_t n = 0, room = 1 << 16; char *b = malloc(room);
  for (size_t k; b && (k = fread(b + n, 1, room - n, h)) > 0;) { n += k; if (n == room) b = realloc(b, room *= 2); }
  fclose(h); if (!b) dr_die("Out of memory"); const char *s = dr_keep(b, n); free(b); return s;
}
static __attribute__((unused)) bool dr_write_file(const char *name, const char *s) { FILE *h = dr_fopen(name, "wb"); if (!h) return false; size_t n = strlen(s); bool ok = fwrite(s, 1, n, h) == n; return !fclose(h) && ok; }
static __attribute__((unused)) const char *dr_arg(int i) { return i + 1 < dr_argc ? dr_argv[i + 1] : ""; }
static __attribute__((unused)) int64_t dr_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000LL + t.tv_nsec / 1000000; }
/* Unbuffered reads, so dr_ready sees everything that is still waiting */
static __attribute__((unused)) const char *dr_line(void) { static char b[1 << 16]; int n = 0; char c; for (;;) { if (read(0, &c, 1) <= 0) { dr_eof = true; break; } if (c == '\\n') break; if (c != '\\r' && n < (int)sizeof b - 1) b[n++] = c; } return n ? dr_keep(b, n) : ""; }
#ifdef _WIN32
static __attribute__((unused)) bool dr_ready(void) { DWORD n = 0; HANDLE h = GetStdHandle(STD_INPUT_HANDLE); if (dr_eof) return false; if (PeekNamedPipe(h, 0, 0, 0, &n, 0)) return n > 0; return GetFileType(h) == FILE_TYPE_CHAR ? _kbhit() : true; }
#elif defined(__wasm__)
static __attribute__((unused)) bool dr_ready(void) { return false; }
#else
static __attribute__((unused)) bool dr_ready(void) { struct pollfd p = { 0, POLLIN, 0 }; return !dr_eof && poll(&p, 1, 0) > 0; }
#endif
static __attribute__((unused)) void dr_huge(void *p, size_t n) {
#ifdef MADV_HUGEPAGE
  madvise(p, n, MADV_HUGEPAGE);
#endif
}
static inline __attribute__((unused)) const char *dr_text(const char *s) { return s ? s : ""; }
/* Empties a big piece of memory, on up to 8 cores at once. The computer only really hands memory out when it is first
   used, so this also gets that over with */
#ifdef __wasm__
static __attribute__((unused)) void dr_clear(void *p, size_t n) { memset(p, 0, n); }
#else
#include <pthread.h>
typedef struct { char *p; size_t n; } dr_share;
static void *dr_wipe(void *x) { dr_share *a = x; memset(a->p, 0, a->n); return 0; }
static __attribute__((unused)) void dr_clear(void *p, size_t n) {
  dr_share a[8]; pthread_t t[8]; bool on[8] = { 0 }; int k = 1;
  if (n >= 32 << 20) {
#ifdef _WIN32
    SYSTEM_INFO s; GetSystemInfo(&s); k = s.dwNumberOfProcessors;
#else
    k = sysconf(_SC_NPROCESSORS_ONLN);
#endif
    k = k < 1 ? 1 : k > 8 ? 8 : k;
  }
  size_t each = (n / k + 4095) & -(size_t)4096;
  for (int i = 0; i < k; i++) { size_t from = i * each < n ? i * each : n; a[i] = (dr_share){ (char *)p + from, n - from < each || i == k - 1 ? n - from : each }; on[i] = i && !pthread_create(&t[i], 0, dr_wipe, &a[i]); }
  for (int i = 0; i < k; i++) if (!on[i]) dr_wipe(&a[i]);
  for (int i = 0; i < k; i++) if (on[i]) pthread_join(t[i], 0);
}
#endif
/* Swaps a search's memory for an empty one of another size. Keeps the old one if the computer hasn't got that much */
static __attribute__((unused)) uint64_t dr_resize(void **p, void *first, size_t each, uint64_t was, uint64_t now) {
  size_t n = now * each;
#ifdef _WIN32
  void *q = VirtualAlloc(0, n, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
  if (!q) return was;
  if (*p != first) VirtualFree(*p, 0, MEM_RELEASE);
  *p = q;
#elif !defined(__wasm__)
  /* Ask for 2 MB too much, then give back what lies outside an address that is a multiple of 2 MB */
  const size_t big = 2 << 20; n = (n + big - 1) & -big;
  char *q = mmap(0, n + big, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (q == MAP_FAILED) return was;
  char *a = (char *)(((uintptr_t)q + big - 1) & -(uintptr_t)big);
  if (a > q) munmap(q, a - q);
  munmap(a + n, q + big - a);
  if (*p != first) munmap(*p, (was * each + big - 1) & -big);
  *p = a; dr_huge(a, n);
#endif
  return now;
}
/* Where the highest of s[i] to s[n - 1] is, the first one if several are equal. s is 64-byte aligned, in blocks of 16 */
#ifdef __SSE4_1__
#include <immintrin.h>
#endif
static inline __attribute__((unused)) int32_t dr_highest(const int32_t *s, int32_t i, int32_t n) {
#if defined(__AVX2__)
  int32_t b = i & ~7; __m256i least = _mm256_set1_epi32(INT32_MIN), at = _mm256_setr_epi32(0, 1, 2, 3, 4, 5, 6, 7), best = least;
  __m256i skip = _mm256_cmpgt_epi32(_mm256_set1_epi32(i & 7), at);
  for (int32_t j = b; j < n; j += 8) {
    __m256i x = _mm256_blendv_epi8(_mm256_load_si256((const __m256i *)(s + j)), least, skip); skip = _mm256_setzero_si256();
    if (j + 8 > n) x = _mm256_blendv_epi8(least, x, _mm256_cmpgt_epi32(_mm256_set1_epi32(n - j), at));
    best = _mm256_max_epi32(best, x);
  }
  __m128i m = _mm_max_epi32(_mm256_castsi256_si128(best), _mm256_extracti128_si256(best, 1)); m = _mm_max_epi32(m, _mm_shuffle_epi32(m, 0x4e)); m = _mm_max_epi32(m, _mm_shuffle_epi32(m, 0xb1));
  __m256i top = _mm256_broadcastd_epi32(m);
  uint32_t hit = _mm256_movemask_ps(_mm256_castsi256_ps(_mm256_cmpeq_epi32(_mm256_load_si256((const __m256i *)(s + b)), top))) >> (i & 7) << (i & 7);
  while (!hit) { b += 8; hit = _mm256_movemask_ps(_mm256_castsi256_ps(_mm256_cmpeq_epi32(_mm256_load_si256((const __m256i *)(s + b)), top))); }
  return b + __builtin_ctz(hit);
#else
  int32_t top = i, v = s[i];
  for (int32_t j = i + 1; j < n; j++) { bool more = s[j] > v; v = more ? s[j] : v; top = more ? j : top; }
  return top;
#endif
}`;
const SPLIT = `LIB L_text dr_split(const char *s, const char *cut) {
L_text r = {0}; int32_t at = 0; int32_t n = dr_length(s); const int32_t k = dr_length(cut);
if (n == 0) { return r; }
if (k == 0) { for (int32_t i = 0; i < n; i++) { *more_L_text(&r) = dr_part(s, i, 1); } return r; }
while (1) { const int32_t e = dr_find(s, cut, at); const char *w = dr_part(s, at, (e < 0 ? n : e) - at); *more_L_text(&r) = w; if (e < 0) { return r; } at = e + k; }
}`;
const PARALLEL = `#ifdef __wasm__
static void dr_parallel(int n, void (*f)(int32_t)) { for (int i = 0; i < (n < 1 ? 1 : n); i++) f(i); }
#else
#include <pthread.h>
typedef struct { void (*f)(int32_t); int32_t i; } dr_job;
static void dr_own_new(void); static void dr_own_free(void);
static void *dr_go(void *p) { dr_job *j = p; dr_own_new(); j->f(j->i); dr_own_free(); return 0; }
static void dr_parallel(int n, void (*f)(int32_t)) {
  if (n < 1) n = 1; if (n > 1024) n = 1024;
  pthread_t t[n]; dr_job j[n]; bool ok[n]; pthread_attr_t a; pthread_attr_init(&a); pthread_attr_setstacksize(&a, 64 << 20);
  __atomic_add_fetch(&dr_busy, 1, __ATOMIC_RELEASE); /* from here on threads take turns at making text, and nothing is freed */
  for (int i = 1; i < n; i++) { j[i] = (dr_job){ f, i }; ok[i] = !pthread_create(&t[i], &a, dr_go, &j[i]); }
  f(0);
  for (int i = 1; i < n; i++) if (ok[i]) pthread_join(t[i], 0);
  __atomic_sub_fetch(&dr_busy, 1, __ATOMIC_RELEASE);
}
#endif`;

// ------------------------------------------------------------ command line
function build(src, out, o) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-'));
  try { return make(src, out, o, dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
function make(src, out, o, dir) {
  const c = path.join(dir, 'out.c');
  FILE = path.basename(src);
  fs.writeFileSync(c, compile(load(src), o));
  const cc = o.cc || ['gcc', 'clang', 'cc'].find(x => !spawnSync(x, ['--version']).error);
  if (!cc) throw new DriftError('Install gcc or clang first: driftc uses it to make the final program');
  const [exe, ...pre] = cc.split(' ');
  const clang = /clang/i.test(spawnSync(exe, [...pre, '--version'], { encoding: 'utf8' }).stdout ?? '');
  const windows = /mingw|windows/.test(cc) || (process.platform === 'win32' && !/target/.test(cc)), arch = o.arch || (/target|mingw/.test(cc) ? 'none' : 'native');
  const arm = process.arch === 'arm64' && arch === 'native', x86 = arch === 'native' ? process.arch === 'x64' : /x86/.test(arch);
  if (windows && !out.endsWith('.exe')) out += '.exe';
  const flags = [...(o.check ? ['-O1', '-g', '-ftrivial-auto-var-init=pattern', ...(windows ? [] : ['-fsanitize=undefined', '-fno-sanitize-recover=undefined'])] : ['-O3', '-fomit-frame-pointer']),
    ...(arch === 'none' ? [] : [`${arm ? '-mcpu' : '-march'}=${arch}`]), '-std=gnu11', '-fwrapv', '-fno-math-errno', '-fno-trapping-math', '-fopenmp-simd', '-w', ...(o.speed ? ['-g1', ...(windows ? ['-Wl,--image-base,0x140000000'] : ['-lrt'])] : []), ...(x86 && !o.check && o.simd ? ['-mprefer-vector-width=512'] : []),
    // Windows gives functions a 16-byte aligned stack only, so aligned vector moves would crash there
    ...(windows ? ['-static', '-Wl,--stack,67108864', ...(clang ? [] : ['-Wa,-muse-unaligned-vector-move'])] : [])];
  const wasm = /wasm/.test(cc), linux = process.platform === 'linux' && !windows && !wasm;
  if (linux) flags.push('-no-pie', '-fno-pie'); // tables at fixed addresses are quicker to reach
  if (wasm) flags.push('-msimd128', '-s', '-Wl,-z,stack-size=8388608');
  const go = extra => { const r = spawnSync(exe, [...pre, ...flags, ...extra, c, '-o', out, ...(wasm ? [] : ['-lpthread']), '-lm'], { encoding: 'utf8' }); if (r.status !== 0) throw new DriftError(r.stderr || `Can't run ${cc}`); };
  if (o.pgo !== undefined) {
    const prof = path.join(dir, 'prof');
    go([`-fprofile-generate=${prof}`, '-fprofile-update=atomic']);
    const t = spawnSync(path.resolve(out), o.pgo.split(' ').filter(Boolean), { input: '', stdio: ['pipe', 'ignore', 'inherit'] });
    if (t.status) throw new DriftError('The training run failed');
    if (clang) {
      const onMac = process.platform === 'darwin', m = spawnSync(onMac ? 'xcrun' : 'llvm-profdata', [...(onMac ? ['llvm-profdata'] : []), 'merge', '-o', prof + '.data', prof]);
      if (m.error || m.status) throw new DriftError('--pgo with clang needs llvm-profdata');
      go([`-fprofile-use=${prof}.data`]);
    } else go([`-fprofile-use=${prof}`, '-fprofile-partial-training', '-Wno-missing-profile']);
  } else go([]);
  return path.resolve(out);
}
const ME = typeof host === 'undefined' ? 'node driftc.js' : 'drift';
const USAGE = `Drift 2

  ${ME} build FILE [-o NAME]   make a program       --pgo "ARGS" train it   --check find mistakes
  ${ME} run FILE [ARGS]        make it and run it   --cc NAME   --arch NAME
  ${ME} check FILE             only look for mistakes, which takes no time
  ${ME} test FILE [NAME]       run its tests: lines like  test "two and two"  with check(2 + 2 == 4) inside   --fast
  ${ME} c FILE                 print the C code
  ${ME} speed FILE [ARGS]      show which lines take the most time
  ${ME} match A B              play two engines     --nodes 5000 | --ms 100   --games 400   --threads 2
      A and B are programs, or .drift files to build
  ${ME} tune FILE              improve every "tune" number by self-play   --minutes 10   --nodes 5000   --write${typeof host === 'undefined' ? `
  ${ME} test                   test Drift itself` : ''}`;
async function cli([cmd, src, ...rest]) {
  const o = {}, args = [];
  const VALUE = ['pgo', 'cc', 'arch', 'nodes', 'ms', 'games', 'minutes', 'threads', 'seed'], SWITCH = ['check', 'write', 'fast'];
  let out;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i], w = a.slice(2);
    if (a === '-o') out = rest[++i];
    else if (a.startsWith('--') && SWITCH.includes(w)) o[w] = true;
    else if (a.startsWith('--') && VALUE.includes(w)) o[w] = rest[++i] ?? '';
    else args.push(a);
  }
  const temps = [], temp = () => { temps.push(fs.mkdtempSync(path.join(os.tmpdir(), 'drift-'))); return path.join(temps.at(-1), 'program'); };
  const tidy = () => { for (const t of temps) try { fs.rmSync(t, { recursive: true, force: true }); } catch {} }; // Windows keeps a program that is still closing
  try {
  if (cmd === 'test' && !src && typeof host === 'undefined') return require('./tests/run.js');
  if (!src || !['build', 'run', 'c', 'check', 'test', 'match', 'tune', 'speed'].includes(cmd)) { console.log(USAGE); process.exit(1); }
  if (cmd === 'c') { FILE = path.basename(src); console.log(compile(load(src), o)); }
  if (cmd === 'check') { const l = inspect(src).problems.map(x => `${x.file}:${x.line}: ${x.text}`); console.log(l.length ? l.join('\n') : 'No mistakes found'); if (l.length) process.exit(1); }
  if (cmd === 'build') build(src, out ?? path.basename(src, '.drift'), o);
  if (cmd === 'run') { const r = spawnSync(build(src, temp(), o), args, { stdio: 'inherit' }); tidy(); process.exit(r.status ?? 1); }
  if (cmd === 'test') { // every test is a run of its own, so they can't disturb each other
    const t = { ...o, check: !o.fast, test: true }, exe = build(src, temp(), t), want = args.join(' ').toLowerCase(); let good = 0, n = 0;
    for (const [i, { name, file, line }] of t.test.entries()) {
      if (!name.toLowerCase().includes(want)) continue;
      const r = spawnSync(exe, [String(i)], { encoding: 'utf8', input: '', maxBuffer: 1 << 28 }), lines = (r.stdout + r.stderr).split(/\r?\n/); n++;
      const [fine, said] = tested({ name, file, line }, lines, r.status !== 0); if (fine) good++; console.log(said);
    }
    if (!n) throw new DriftError(`No test has "${args.join(' ')}" in its name`);
    console.log(good === n ? `\n${n === 1 ? 'The test passed' : `All ${n} tests passed`}` : n === 1 ? '\nThe test failed' : `\n${n - good} of ${n} tests failed`); tidy(); process.exit(good === n ? 0 : 1);
  }
  if (cmd === 'speed') {
    if (process.platform === 'darwin') throw new DriftError("speed doesn't work on a Mac yet. Linux and Windows do");
    const exe = temp(), seen = path.join(path.dirname(exe), 'seen.txt'), made = build(src, exe, { ...o, check: false, speed: seen });
    const r = await require('./speed.js').run(src, made, args, seen, NAMES, SOURCES);
    if (r.wrong) throw new DriftError(r.wrong);
    console.log(r.text);
  }
  if (cmd === 'match') {
    const ready = f => f.endsWith('.drift') ? build(f, temp(), o) : f;
    if (!args[0]) throw new DriftError('match needs two engines');
    await require('./match.js').match(ready(src), ready(args[0]), o);
  }
  if (cmd === 'tune') {
    TUNES.length = 0;
    const exe = build(src, temp(), { ...o, tune: true });
    if (!TUNES.length) throw new DriftError('Mark a number first, like: tune 85 or tune 85 in 40 to 150');
    await require('./match.js').tune(exe, TUNES, o);
  }
  } finally { if (temps.length) { await new Promise(r => setTimeout(r, 300)); tidy(); } }
}
const compileFile = (src, o = {}) => { ERRORS.length = TUNES.length = 0; FILE = path.basename(src); return compile(load(src), o); };
// What to say about one test, from what it printed. A failed check also shows its line of code
function tested({ name, file, line }, lines, stopped) {
  const bad = stopped || lines.some(l => l[0] === '\x7f'), out = [`${bad ? 'FAILED' : 'ok    '} ${name}`];
  for (const l of lines) if (l) { const m = /^\x7f(.+?):(\d+): (.*)/.exec(l); if (m) out.push(`         ${m[1]}:${m[2]}: ${m[3]}`, `           ${(SOURCES.get(m[1]) ?? '').split(/\r?\n/)[m[2] - 1]?.trim() ?? ''}`); else out.push(`         ${l}`); }
  if (stopped) out.push(`         ${file}:${line}: this test stopped before its end`);
  return [!bad, out.join('\n')];
}
// For editors and "drift check": finds every mistake without building anything, and says what each name is.
// "text" is what the editor shows, which may not be saved yet
function inspect(file, text) {
  const info = { names: [], locals: [], structs: {}, uses: {}, problems: [] }; file = path.resolve(file); ERRORS.length = TUNES.length = 0; FILE = path.basename(file); USES.clear(); SOURCES.clear();
  if (text !== undefined) TEXTS.set(file, text);
  try { compile(load(file), { info }); } catch (e) {
    if (!(e instanceof DriftError)) throw e;
    for (const l of e.message.split('\n')) {
      const m = /^(.+?\.drift):(\d+|\?): (.*)$/.exec(l); if (!m) { if (!/^\d+ mistakes$/.test(l)) info.problems.push({ file: FILE, line: 1, text: l }); continue; }
      const src = (SOURCES.get(m[1]) ?? '').split(/\r?\n/)[m[2] - 1] ?? '', word = [...m[3].matchAll(/"([^"]+)"/g)].map(x => x[1]).find(w => at(src, w) >= 0), from = word ? at(src, word) : src.search(/\S|$/);
      info.problems.push({ file: m[1], line: +m[2] || 1, from, to: word ? from + word.length : src.replace(/\s*(#.*)?$/, '').length, text: m[3], instead: /Did you mean "([^"]+)"/.exec(m[3])?.[1] });
    }
  }
  ERRORS.length = 0; TEXTS.delete(file);
  info.problems.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  for (const [f, s] of USES) info.uses[f] = [...s];
  for (const n of info.names) { // its own line of code, and the comment above it
    const l = (SOURCES.get(n.file) ?? '').split(/\r?\n/); n.code = (l[n.line - 1] ?? '').replace(/\s+#.*$/, '').trim(); const about = [];
    for (let i = n.line - 2; i >= 0 && /^#/.test(l[i]); i--) about.unshift(l[i].replace(/^#+ ?/, '')); n.about = about.join('\n');
  }
  return info;
}
const at = (src, w) => { const m = new RegExp(`(?<![\\w"])${w.replace(/[^\w]/g, '\\$&')}(?!\\w)`).exec(src); return m ? m.index : -1; };
module.exports = { compile, load, build, compileFile, inspect, tested, cli, DriftError };
if (require.main && require.main === module) cli(process.argv.slice(2)).catch(e => { if (!(e instanceof DriftError) && e.constructor.name !== 'EngineError') throw e; console.error(e.message); process.exit(1); });
