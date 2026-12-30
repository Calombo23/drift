// Tests for enums, automatic choice of copies, when, written-out tables, text with values, and suggestions
module.exports = ({ runs, wrong, main }) => {
  const E = 'enum Side: WHITE, BLACK\nenum Piece: PAWN, KNIGHT, NONE\n';
  runs('enum names print', E + main('  KNIGHT -> p\n  say("{p} {WHITE} {p == KNIGHT}")'), 'KNIGHT WHITE yes');
  runs('each over an enum', E + main('  each p in Piece\n    write(p, " ")\n  end\n  each p in PAWN upto NONE\n    write(p, " ")\n  end\n  say("")'), 'PAWN KNIGHT NONE PAWN KNIGHT');
  runs('choosing a copy while running', E + 'fn f[us: Side, deep: bool, n: 1 to 3](x: int): int = x * 100 + us * 10 + n + (if deep then 1000 else 0)\n' + main('  Side(int(number("1"))) -> s\n  int(number("3")) -> n\n  say(f[s, n == 3, n](7), " ", f[WHITE, no, 2](1))'), '1713 102');
  runs('choosing evaluates once', 'var calls: int\nfn next(): int\n  1 ->+ calls\n  return calls\nend\nfn f[k: 0 to 3](a: int, var b: int)\n  k + a ->+ b\nend\n' + main('  0 -> t\n  f[next()](next(), t)\n  say(t, " ", calls)'), /^3 2$/);
  runs('when with numbers', 'fn f(c: int): int\n  when c\n    is \'a\', \'b\' then return 1\n    is 7\n      5 -> x\n      return x * 2\n    else return -1\n  end\nend\n' + main('  say(f(\'b\'), " ", f(7), " ", f(0))'), '1 10 -1');
  runs('when with text', main('  word("go now", 0) -> w\n  when w\n    is "stop" then say("no")\n    is "go", "run" then say("yes")\n  end'), 'yes');
  runs('when inside a loop', main('  each i in 0 upto 9\n    when i\n      is 2 then skip\n      is 5 then stop\n    end\n    write(i)\n  end\n  say("")'), '0134');
  runs('complete when needs no else', E + 'fn f(s: Side): int\n  when s\n    is WHITE then return 1\n    is BLACK then return 2\n  end\nend\n' + main('  say(f(BLACK))'), '2');
  runs('written-out tables', E + 'table V[p: Piece]: int = [100, 320, 0]\ntable G[s: Side, p: Piece]: i16 = [[1, 2, 3], [-4, 5, 6]]\nvar i: int\n' + main('  1 -> i\n  say(V[KNIGHT], " ", G[i, 0], " ", G[BLACK, NONE])'), '320 -4 6');
  runs('text with values', main('  7 -> x\n  say("x is {x}, twice {x * 2}, {{braces}}")'), 'x is 7, twice 14, {braces}');
  runs('variables start at zero', 'struct P\n  a: int\n  b: i16[40]\nend\nfn dirty(): int\n  raw var x: int[200]\n  each i in 0 upto 200\n    i * 77 -> x[i]\n  end\n  return x[3]\nend\nfn clean(): int\n  var p: P\n  var x: int[200]\n  return sum(x) + p.a + sum(p.b)\nend\n' + main('  dirty() -> d\n  say(d, " ", clean())'), '231 0');
  wrong('mixing two enums', E + main('  WHITE -> s\n  PAWN -> p\n  say(s == p)'), /mixes Side with Piece/);
  wrong('table looked up by the wrong enum', E + 'table V[p: Piece]: int = [1, 2, 3]\n' + main('  BLACK -> s\n  say(V[s])'), /looked up by Piece, but got Side/);
  wrong('enum given the wrong enum', E + 'fn f(p: Piece): int = p + 1\n' + main('  WHITE -> s\n  say(f(s))'), /Expected Piece, got Side/);
  wrong('number into an enum', E + 'fn f(p: Piece): int = p + 1\n' + main('  int(number("1")) -> n\n  say(f(n))'), /Use Piece\(x\)/);
  wrong('impossible enum number', E + 'var s: Side\n' + main('  5 -> s'), /no value number 5/);
  wrong('forgotten case', E + main('  PAWN -> p\n  when p\n    is PAWN then say(1)\n  end'), /forgets KNIGHT, NONE/);
  wrong('same case twice', main('  1 -> x\n  when x\n    is 3 then say(1)\n    is 3 then say(2)\n  end'), /already handled/);
  wrong('list of the wrong length', E + 'table V[p: Piece]: int = [1, 2]\n' + main('  say(V[0])'), /has 2 values, but 3/);
  wrong('suggests a variable', main('  5 -> total\n  say(totl)'), /Did you mean "total"/);
  wrong('suggests a function', 'fn attack(): int = 1\n' + main('  say(atack())'), /Did you mean "attack"/);
  wrong('suggests a field', 'struct P\n  castle: int\nend\n' + main('  var p: P\n  say(p.caste)'), /Did you mean "castle"/);
  wrong('copy outside its range', 'fn f[k: 0 to 3](): int = k\n' + main('  say(f[9]())'), /from 0 to 3, got 9/);
  // A name in your file must not change what a library means by the same word
  runs('libraries keep their own names', 'use "ROOT/chess.drift"\nvar after: int\nvar key: u8\nvar pinned: bool\nvar occ: int\n'.replace('ROOT', require('path').join(__dirname, '..')) + main('  var b: Board\n  set_fen(b, "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 0)\n  play[WHITE](b, 12 | 28 << 6 | 1 << 12)\n  var l: Moves\n  legal_moves(b, l)\n  say(l.n, " ", after)'), '16 0');
  wrong('mistakes in an unused copy are found', E + 'fn f[us: Side](x: int): int = x + zz\n' + main('  say(1)'), /Unknown name "zz"/);
  runs('unused copies are fine', E + 'fn f[us: Side, deep: bool](x: int): int = if deep then x + us else x\nfn g[n: int](): int = n\n' + main('  say(1)'), '1');
  runs('both ways of finding sliding moves', 'use "ROOT/chess.drift"\n'.replace('ROOT', require('path').join(__dirname, '..')) + main('  0 -> wrong\n  0x9E3779B97F4A7C15 -> r: u64\n  each i in 0 upto 20000\n    r ^ r << 13 -> r\n    r ^ r >> 7 -> r\n    r ^ r << 17 -> r\n    bits(r) & bits(r >> 9 ^ r << 5) -> occ\n    i & 63 -> s\n    if rook(s, occ) != rook_slow(s, occ) or bishop(s, occ) != bishop_slow(s, occ) then 1 ->+ wrong\n  end\n  say(wrong)'), '0');
  wrong('missing library names the line', 'use "nowhere.drift"\n' + main('  say(1)'), /:1: Can't find "nowhere\.drift"/);
};
