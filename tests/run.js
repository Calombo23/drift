// The test suite: node driftc.js test
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const { build, compileFile, DriftError } = require('../driftc.js'), { Game, Stats } = require('../match.js');
const root = path.join(__dirname, '..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-test-'));
let ok = 0, bad = 0;
const check = (name, got, want) => { const fine = want instanceof RegExp ? want.test(got) : got === want; fine ? ok++ : bad++; if (!fine) console.log(`FAILED ${name}\n  expected ${want}\n  got      ${got}`); };
const make = (src, o = {}) => { const f = path.join(dir, `t${ok + bad}.drift`); fs.writeFileSync(f, src); return build(f, f.replace('.drift', ''), { ...o }); };
const out = (exe, args = [], input = '') => { const r = spawnSync(exe, args, { encoding: 'utf8', input }); return (r.stdout + (r.status ? r.stderr : '')).trim().replace(/\r?\n/g, '|'); };
// The same program through Drift's own WebAssembly maker, as the phone playground does it
const Wasm = require('../web/wasm.js');
const web = (f, check, args = [], input = '') => { const blobs = []; let s = ''; Wasm.run(new WebAssembly.Module(Wasm.compile(compileFile(f, { web: blobs, check }), blobs)), { args, input, print: x => { s += x; } }); return s.trim().replace(/\n/g, '|'); };
// Each program runs four times: optimised and with checks, as a normal program and as WebAssembly. All must agree.
// Where both are installed, clang builds it too: it takes other shortcuts than gcc, so it finds other mistakes
const CLANG = !/clang/i.test(spawnSync('gcc', ['--version'], { encoding: 'utf8' }).stdout ?? 'clang') && !spawnSync('clang', ['--version']).error && process.platform === 'linux';
// A gcc program that cleans up its memory at every step, to find anything given back too early
const GCC = process.platform === 'linux' && !spawnSync('gcc', ['--version']).error;
const runs = (name, src, want, hard) => { for (const o of [{}, { check: true }, ...(CLANG ? [{ cc: 'clang' }] : []), ...(hard && GCC ? [{ cc: 'gcc -DDR_STRESS' }] : [])]) { let r; try { r = out(make(src, o)); } catch (e) { r = e.message; } check(name + (o.check ? ' (checked)' : o.cc === 'clang' ? ' (clang)' : o.cc ? ' (cleaning up all the time)' : ''), r, want); }
  for (const c of [false, true]) { const f = path.join(dir, 'web.drift'); fs.writeFileSync(f, src); let r; try { r = web(f, c); } catch (e) { r = e.stack; } check(`${name} (web${c ? ', checked' : ''})`, r, want); } };
const main = b => `fn main()\n${b}\nend\n`;
const wrong = (name, src, want) => { let r = 'it compiled'; try { make(src); } catch (e) { if (!(e instanceof DriftError)) throw e; r = e.message; } check(name, r, want); };

// ---- language
runs('arithmetic', main('  say(2 + 3 * 4, " ", 7 / 2, " ", -7 % 3, " ", 5 ^ 1, " ", 1 << 4 | 1)'), '14 3 -1 4 17');
runs('bits before comparisons', main('  6 -> a\n  say(a & 2 == 2)'), 'yes');
runs('small types wrap', main('  300 -> x: u8\n  200 -> y: i8\n  say(x, " ", y)'), '44 -56');
runs('arrows', main('  5 -> x\n  3 ->+ x\n  1 ->- x\n  8 ->| x\n  3 ->& x\n  1 ->^ x\n  say(x)'), '2');
runs('if and loops', main('  0 -> n\n  each i in 0 upto 10\n    if i == 2 then skip\n    if i == 5 then stop\n    i ->+ n\n  end\n  each i in 1 to 3\n    10 ->+ n\n  end\n  while n > 30\n    1 ->- n\n  end\n  say(n)'), '30');
runs('choose', main('  4 -> x\n  say(if x > 3 then "big" else "small", " ", if x == 0 then 1 else if x == 4 then 2 else 3)'), 'big 2');
runs('squares of a board', main('  bit(3) | bit(60) -> b\n  each s in b\n    write(s, " ")\n  end\n  say(count(b), " ", first(b), " ", last(b), " ", flip(b))'), '3 60 2 3 60 0x0800000000000010');
runs('pext and pdep', main('  bits(0b101100) -> m\n  say(pext(bits(0b100100), m), " ", count(pdep(5, m)), " ", mulhi(u64(1) << 63, 6))'), '5 2 3');
runs('structs copy', 'struct P\n  x: int\n  a: u8[4]\nend\nfn bump(var p: P)\n  1 ->+ p.x\n  9 -> p.a[2]\nend\n' + main('  var p: P\n  1 -> p.x\n  0 -> p.a\n  p -> q\n  bump(q)\n  say(p.x, " ", q.x, " ", p.a[2], " ", q.a[2])'), '1 2 0 9');
runs('compile-time copies', 'fn f[n: int](): int = if n == 0 then 0 else n + f[n - 1]()\n' + main('  say(f[10]())'), /^55$|endless/);
runs('tables and startup', 'table SQ[i: 5]: int = i * i\nvar t: int\nstartup\n  SQ[4] -> t\nend\n' + main('  say(SQ[3], " ", t)'), '9 16');
runs('array formulas', 'const N = 100\nvar a: i16[N]\nvar b: i16[N]\n' + main('  each i in 0 upto N\n    i * 7 - 300 -> a[i]\n    i -> b[i]\n  end\n  a + b * 2 -> c\n  0 -> want\n  each i in 0 upto N\n    clamp(int(a[i]), 0, 255) * b[i] ->+ want\n  end\n  say(sum(clamp(a, 0, 255) * b) == want, " ", c[99], " ", sum(max(a, b)) > 0)'), 'yes 591 yes');
runs('2D arrays', 'var w: i16[4, 8]\n' + main('  0 -> w\n  5 -> w[2]\n  w[2] ->+ w[1]\n  say(sum(w[1]), " ", w[3, 7])'), '40 0');
runs('threads', 'shared var n: u64\nfn work(id: int)\n  each i in 0 upto 100000\n    1 ->+ n\n  end\nend\n' + main('  parallel 4 work\n  say(n)'), '400000');
runs('overlapping inputs', 'fn f(a: int[4], var b: int[4]): int\n  1 -> b[0]\n  return a[0]\nend\n' + main('  var x: int[4]\n  0 -> x\n  say(f(x, x))'), '1');
runs('steps in a chain', 'fn twice(n: int): int = n * 2\n' + main('  5 then twice then twice then say'), '20');
fs.writeFileSync(path.join(dir, 'five.bin'), Buffer.from(new Int16Array([1, -2, 3, 4, 5]).buffer));
runs('data files', 'var d: i16[5] = file "five.bin"\n' + main('  say(sum(d), " ", d[1])'), '11 -2');
check('tune is a plain number', out(make(main('  say(tune 85, " ", tune -3 in -9 to 0)'))), '85 -3');

require('./new.js')({ runs, wrong, main });
require('./data.js')({ runs: (...a) => runs(...a, true), wrong, main, file: path.join(dir, 'data file') });

// ---- mistakes
wrong('square used as a board', 'fn f(b: bits): int = count(b)\n' + main('  3 -> s\n  say(f(s))'), /Use bit\(square\)/);
wrong('read-only input', 'struct B\n  a: int\nend\nfn f(b: B)\n  1 -> b.a\nend\n' + main('  say(1)'), /read-only/);
wrong('several at once', main('  zz -> a\n  5 -> b: bits\n  b -> c: int\n  say(a, qq)'), /zz[^]*got bits[^]*2 mistakes/);
wrong('no return', 'fn f(): int\n  say(1)\nend\n' + main('  say(1)'), /without returning/);
wrong('struct size', 'struct E: 16\n  k: u64\nend\n' + main('  say(1)'), /not the size/);
wrong('tune in a const', 'const A = tune 5\n' + main('  say(A)'), /it compiled|tune/);
wrong('missing end', 'fn main()\n  if 1 == 1\n  say(1)\n', /never closed/);
check('position out of range', out(make('var a: int[4]\n' + main('  int(number("7")) -> i\n  say(a[i])'), { check: true })), /outside 0 to 3/);

// ---- drift test
{
  const f = path.join(dir, 'tested.drift'), drift = (...a) => { const r = spawnSync(process.execPath, [path.join(root, 'driftc.js'), ...a], { encoding: 'utf8' }); return (r.stdout + r.stderr).replace(/\r/g, '') + `[${r.status}]`; };
  fs.writeFileSync(f, 'var n: int\nfn twice(x: int): int = x * 2\ntest "good"\n  3 -> n\n  check(twice(n) == 6)\nend\ntest "bad"\n  check(n == 1)\n  check(word("go on", 1) == "off")\n  check(n > 0 or n < 0)\nend\ntest "stops"\n  var a: int[4]\n  int(number("9")) -> i\n  say(a[i])\nend\n');
  const all = drift('test', f);
  check('a good test', all, /^ok     good\nFAILED bad\n/);
  check('a failed check shows both sides and its line', all, /tested\.drift:8: got 0, expected 1\n +check\(n == 1\)\n +tested\.drift:9: got 'on', expected 'off'\n[^]*tested\.drift:10: this isn't so/);
  check('a test that stops', all, /FAILED stops\n +tested\.drift:15: position 9 is outside 0 to 3\n +tested\.drift:12: this test stopped before its end\n\n2 of 3 tests failed\n\[1\]$/);
  check('one test by name', drift('test', f, 'goo'), 'ok     good\n\nThe test passed\n[0]');
  check('tests of the chess library', drift('test', path.join(root, 'chess.drift')), /All 5 tests passed\n\[0\]$/);
  check('looking for mistakes only', drift('check', path.join(root, 'engine.drift')), 'No mistakes found\n[0]');
}
// ---- chess
const file = (f, o) => build(path.join(root, f), path.join(dir, path.basename(f, '.drift')), { ...o });
check('chess rules, 1.29 billion positions', out(file('perft.drift')), /\|0 wrong, 1287370902 /);
check('minimax and pruning agree', out(file('minimax.drift'), ['3']), /matched minimax every time$/);
check('tic-tac-toe is a draw', out(file('tictactoe.drift')), /score 0 +positions 549946/);
const nodes = s => /(\d+) nodes/.exec(s)?.[1], fast = file('engine.drift'), n1 = nodes(out(fast, ['bench']));
check('engine, optimised and checked, agree', nodes(out(file('engine.drift', { check: true }), ['bench'])), n1);
const uci = l => { const g = l.join('\n') + '\n'; return spawnSync(file('engine.drift'), [], { encoding: 'utf8', input: g }).stdout; };
check('engine as WebAssembly agrees', nodes(web(path.join(root, 'engine.drift'), false, ['bench'])), n1);
check('position out of range (web)', (() => { const f = path.join(dir, 'w2.drift'); fs.writeFileSync(f, 'var a: int[4]\n' + main('  int(number("7")) -> i\n  say(a[i])')); return web(f, true); })(), /Line 4: position 7 is outside 0 to 3/);
// ---- libraries
{
  const f = path.join(root, '_lib.drift'), go = src => { fs.writeFileSync(f, src); try { const a = out(build(f, path.join(dir, 'lib'), {})), b = web(f, true); return a === b ? a : `normal ${a}, web ${b}`; } catch (e) { return e.message; } finally { fs.unlinkSync(f); } };
  const SCORE = fen => `use "eval.drift"\nuse "network.drift"\nfn main()\n  var b: Board\n  set_fen(b, "${fen}", 0)\n`;
  check('eval counts pieces', go(SCORE('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/R1BQKBNR w KQkq - 0 1') + '  say(eval_score[WHITE, 0](b), " ", eval_score[BLACK, 0](b))\nend\n'), '-320 320');
  check('eval is fair to both sides', go(SCORE('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1') + '  say(eval_score[WHITE, EVAL_ALL](b))\nend\n'), '0');
  check('eval sees a passed pawn', go(SCORE('4k3/8/8/3P4/8/8/7p/4K3 w - - 0 1') + '  say(eval_score[WHITE, EVAL_PAWNS](b) != eval_score[WHITE, 0](b))\nend\n'), 'yes');
  check('network knows a queen is good', go(SCORE('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNB1KBNR w KQkq - 0 1') + '  say(network_score[WHITE](b, 0) < -300, " ", network_score[BLACK](b, 0) > 300)\nend\n'), 'yes yes');
  check('calm sees the piece is lost', go(SCORE('4k3/8/8/3r4/4B3/8/8/4K3 w - - 0 1') + '  say(eval_calm[WHITE, 0](b, -30000, 30000, 0))\nend\n'), '330');
}
const small = file('small.drift');
const talk = l => spawnSync(small, [], { encoding: 'utf8', input: l.join('\n') + '\n' }).stdout;
check('uci says hello', talk(['uci', 'isready']), /uciok\r?\nreadyok/);
check('uci remembers an unfinished game', talk(['position startpos moves e2e4 e7e5 g1f3', 'go depth 1', 'quit']), /bestmove [a-h][78]?/);
check('uci with no legal move', talk(['position fen 7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', 'go depth 3']), /bestmove 0000/);
check('small engine finds mate', talk(['position fen 6k1/5ppp/8/8/8/8/8/R3K3 w Q - 0 1', 'go depth 3']), /bestmove a1a8/);

require('../web/lesson.js').forEach((s, i) => {
  const f = path.join(root, `_lesson${i}.drift`); fs.writeFileSync(f, s.code);
  try {
    for (const c of [false, true]) check(`lesson ${i + 1}${c ? ' (checked)' : ''}`, web(f, c), s.want);
    if (s.board) check(`lesson ${i + 1} plays`, web(f, false, [], 'position startpos moves e2e4\ngo movetime 100\n'), /bestmove [a-h][1-8][a-h][1-8]$/);
  } catch (e) { check(`lesson ${i + 1}`, e.message, 'it runs'); } finally { fs.unlinkSync(f); }
});
check('finds mate in one', uci(['position fen 6k1/5ppp/8/8/8/8/8/R3K3 w Q - 0 1', 'go depth 4', 'isready']), /bestmove a1a8/);
check('no move when mated', uci(['position fen 7k/5Q2/6K1/8/8/8/8/8 b - - 0 1', 'go depth 3']), /bestmove/);
// Setting up comes before "readyok", so before any clock runs. Programs that only use uci_go never notice it
const talks = (body, input) => { const e = make('use "uci.drift"\n'.replace('uci.drift', path.join(__dirname, '..', 'uci.drift').replace(/\\/g, '/')) + main(body)); return spawnSync(e, [], { input: input.join('\n') + '\n', encoding: 'utf8', timeout: 20000 }).stdout.split(/\r?\n/).filter(x => x && !/^(id|option)/.test(x)).join(' '); };
const NEXT = '  uci_options(100, 1, no)\n  while yes\n    when uci_next("x")\n      is UCI_SETUP then say("setup {uci_hash} {uci_new_game}")\n      is UCI_THINK then say("think {uci_new_game}")\n      is UCI_QUIT then return\n    end\n  end';
const GO = '  uci_options(100, 1, no)\n  while uci_go("x")\n    say("think {uci_hash} {uci_new_game}")\n  end\n  say("bye")';
check('sets up when asked if it is ready', talks(NEXT, ['uci', 'isready', 'isready', 'go', 'go', 'setoption name Hash value 7', 'setoption name Threads value 2', 'isready', 'go', 'ucinewgame', 'isready', 'go', 'quit']), 'uciok setup 64 no readyok readyok think no think no setup 7 no readyok think no setup 7 yes readyok think no');
check('sets up even if nobody asks', talks(NEXT, ['go', 'ucinewgame', 'setoption name Hash value 9', 'go', 'setoption name Clear Hash', 'position startpos moves e2e4', 'go']), 'setup 64 no think no setup 9 yes think no setup 9 yes think no');
check('uci_go works as before', talks(GO, ['uci', 'isready', 'go', 'ucinewgame', 'isready', 'go', 'go', 'setoption name Hash value 7', 'go', 'ucinewgame', 'go', 'quit']), 'uciok readyok think 64 no readyok think 64 yes think 64 no think 7 no think 7 yes bye');
// Settings people can change in their chess app
const lines = (out, d) => out.split(/\r?\n/).filter(x => x.startsWith(`info depth ${d} `));
const offers = uci(['uci', 'isready']);
check('has a full version and an author', offers, /id name Drift \d+\.\d+\.\d+\r?\nid author Calombo23/);
for (const o of ['Hash type spin default 64', 'MultiPV type spin', 'Ponder type check', 'Threads type spin', 'Clear Hash type button']) check(`offers ${o.split(' type')[0]}`, offers, new RegExp(`option name ${o}`));
const four = lines(uci(['setoption name MultiPV value 4', 'position startpos', 'go depth 3', 'isready']), 3);
check('shows four best moves', `${four.length} ${new Set(four.map(x => x.match(/ pv (\S+)/)?.[1])).size} ${four.map(x => x.match(/multipv (\d)/)?.[1]).join('')}`, /^4 4 1234$/);
check('best moves are in order', String(four.map(x => +x.match(/cp (-?\d+)/)[1]).every((x, i, a) => !i || a[i - 1] >= x)), /true/);
check('fewer moves than lines', lines(uci(['setoption name MultiPV value 50', 'position fen 7k/8/8/8/8/8/r7/7K w - - 0 1', 'go depth 3', 'isready']), 3).length + '', /^1$/);
for (const mb of [1, 200, 64]) check(`plays with ${mb} MB`, uci([`setoption name Hash value ${mb}`, 'ucinewgame', 'position startpos', 'go depth 9', 'isready']), /bestmove [a-h]\d[a-h]\d ponder [a-h]\d/);
check('changes size many times', uci([1, 50, 3, 120, 64, 2].flatMap(mb => [`setoption name Hash value ${mb}`, 'position startpos moves e2e4', 'go depth 7', 'isready'])).match(/bestmove/g)?.length + '', /^6$/);
check('more memory than any computer has', uci(['setoption name Hash value 99999999', 'go depth 5', 'isready']).slice(-60), /bestmove/);
check('infinite ends when asked', uci(['position startpos', 'go infinite', 'stop', 'isready']), /bestmove [a-h]/);
check('pondering ends when asked', uci(['position startpos', 'go ponder wtime 1000 btime 1000', 'stop', 'isready']), /bestmove [a-h]/);
check('ponderhit starts the clock', uci(['position startpos', 'go ponder wtime 2000 btime 2000', 'ponderhit', 'isready']), /bestmove [a-h]/);
check('a new position during an endless search', uci(['go infinite', 'position startpos moves e2e4', 'go depth 4', 'isready']).match(/bestmove/g)?.length + '', /^2$/);
const g = new Game(); check('referee start position', String(g.legal().length), '20');
const st = new Stats(); for (let i = 0; i < 200; i++) st.add(i % 2 ? [1, 0.5] : [0.5, 0.5]); check('better engine is recognised', String(st.llr > 2.94), 'true');

(async () => {
await require('./editor.js')(check);
fs.rmSync(dir, { recursive: true, force: true });
console.log(bad ? `${bad} of ${ok + bad} tests failed` : `All ${ok} tests passed`);
process.exitCode = bad ? 1 : 0;
})();
