// Tests for lists that grow, text, files and decimal numbers
module.exports = ({ runs, wrong, main, file }) => {
  const P = 'struct Game\n  name: text\n  moves: u16[]\n  score: f32\nend\n';
  // ---- lists
  runs('a list grows', main('  var l: int[]\n  each i in 0 upto 1000\n    add(l, i)\n  end\n  say("{length(l)} {l[0]} {l[999]} {sum(l)}")'), '1000 0 999 499500');
  runs('putting in and taking out', main('  [1, 2, 3] -> l\n  insert(l, 0, 9)\n  insert(l, 4, 8)\n  remove(l, 1) -> x\n  each y in l\n    write(y, " ")\n  end\n  say("took {x}")\n  clear(l)\n  say(length(l))\n  resize(l, 3)\n  say("{length(l)} {l[2]}")'), '9 2 3 8 took 1|0|3 0');
  runs('lists are copied, not shared', P + main('  var a: Game\n  add(a.moves, 5)\n  a -> b\n  add(b.moves, 6)\n  7 -> b.moves[0]\n  say("{length(a.moves)} {a.moves[0]} {length(b.moves)} {b.moves[0]}")\n  a.moves -> m\n  1 -> m[0]\n  say(a.moves[0])'), '1 5 2 7|5');
  runs('a list of structs with lists in them', P + 'var all: Game[]\nfn made(n: int): Game\n  var g: Game\n  "game {n}" -> g.name\n  each i in 0 upto n\n    add(g.moves, i)\n  end\n  n * 0.5 -> g.score\n  return g\nend\n' + main('  each i in 1 to 5\n    add(all, made(i))\n  end\n  all[4] -> g\n  9 -> g.moves[4]\n  clear(all[0].moves)\n  all -> copy\n  add(copy[1].moves, 3)\n  each x in all\n    write("{x.name} {length(x.moves)} {x.score}, ")\n  end\n  say("{all[4].moves[4]} {g.moves[4]} {length(copy[1].moves)}")'), 'game 1 0 0.5, game 2 2 1, game 3 3 1.5, game 4 4 2, game 5 5 2.5, 4 9 3');
  runs('lists in fixed arrays', P + main('  var g: Game[3]\n  add(g[1].moves, 4)\n  g -> h\n  add(h[1].moves, 5)\n  g -> k: Game[3]\n  say("{length(g[1].moves)} {length(h[1].moves)} {length(k[1].moves)} {length(g)}")'), '1 2 1 3');
  runs('functions take and give lists', 'fn evens(l: int[]): int[]\n  var r: int[]\n  each x in l\n    if x % 2 == 0 then add(r, x)\n  end\n  return r\nend\nfn twice(var l: int[])\n  each i in 0 upto length(l)\n    l[i] * 2 -> l[i]\n  end\nend\nvar g: int[]\nfn all(): int[]\n  return g\nend\n' + main('  [1, 2, 3, 4] -> l\n  evens(l) -> e\n  twice(e)\n  say("{length(e)} {e[0]} {e[1]} {l[1]}")\n  [5] -> g\n  all() -> h\n  6 -> h[0]\n  say("{g[0]} {h[0]} {length(all())} {all()[0]}")'), '2 4 8 2|5 6 1 5');
  runs('a list that grows while you go through it', main('  [1] -> l\n  each x in l\n    if x < 50 then add(l, x * 2)\n  end\n  say("{length(l)} {l[6]}")'), '7 64');
  runs('a value from the same list goes in right', 'var l: int[]\nfn more(): int\n  each i in 0 upto 100\n    add(l, i)\n  end\n  return 77\nend\n' + main('  add(l, 1)\n  more() -> l[0]\n  say(l[0])\n  add(l, l[0])\n  say(l[length(l) - 1])'), '77|77');
  runs('each over an array and an enum list', 'enum Side: WHITE, BLACK\n' + main('  [BLACK, WHITE] -> s\n  each x in s\n    write(x, " ")\n  end\n  [3, 4, 5] -> a: u8[3]\n  each x in a\n    write(x, " ")\n  end\n  say("")'), 'BLACK WHITE 3 4 5');
  runs('names of their own win over newer words', 'fn add(a: int, b: int): int = a + b\nfn length(n: int): int = n * 2\n' + main('  0 -> round\n  say("{add(2, 3)} {length(4)} {round}")'), '5 8 0');
  for (const [n, at, max] of [['too far', '3', 2], ['below zero', 'int(number("-1"))', 2]]) runs(`list position ${n}`, main(`  [1, 2, 3] -> l\n  ${at} -> i\n  say(l[i])`), new RegExp(`position -?\\d is outside 0 to ${max}`));
  runs('taking from an empty list', main('  var l: int[]\n  say(remove(l, 0))'), /position 0 is outside 0 to -1/);
  wrong('adding the wrong thing', main('  var l: int[]\n  add(l, "x")'), /Expected int, got text/);
  wrong('adding to an array', main('  var l: int[4]\n  add(l, 1)'), /fixed size/);
  wrong('a list in a read-only input', 'fn f(l: int[])\n  add(l, 1)\nend\n' + main('  say(1)'), /read-only/);
  wrong('sharing a list between threads', 'shared var l: int[]\n' + main('  say(1)'), /can't share a list/);
  wrong('printing a whole list', main('  [1, 2] -> l\n  say(l)'), /Can't print int\[\]/);
  wrong('a literal of the wrong length', main('  [1, 2] -> l: int[3]'), /has 2 values, but 3/);
  // ---- text
  runs('joining text', main('  "a" + "b" -> t\n  each i in 0 upto 3\n    t + "{i}," -> t\n  end\n  "!" ->+ t\n  say(t, " ", length(t))'), 'ab0,1,2,! 9');
  runs('text stays as it was', 'var g: text[3]\n' + main('  each i in 0 upto 3\n    "number {i}" -> g[i]\n  end\n  word("one two", 1) -> w\n  each i in 0 upto 40\n    word("x y z", 2) -> z\n  end\n  say("{g[0]}, {g[2]}, {w}")'), 'number 0, number 2, two');
  runs('pieces of text', main('  "position startpos moves" -> t\n  say("{part(t, 9, 8)}|{part(t, 20, 99)}|{part(t, 99, 2)}|{part(t, -2, 4)}|{find(t, "start")}|{find(t, "zz")}|{char(t, 0)}|{char(t, 999)}|{letter(65)}")'), 'startpos|ves||po|9|-1|112|0|A');
  runs('splitting text', main('  each w in split("a,bb,,c", ",")\n    write("[", w, "]")\n  end\n  say("{length(split("", ","))} {length(split("abc", ""))} {length(split("a--b--", "--"))} {length("}{{")} {word("{1 + 1} b", 0)}")'), '[a][bb][][c]0 3 3 2 2');
  runs('text from anything', 'enum Side: WHITE, BLACK\nfn name(n: int): text = "n{n}"\n' + main('  text(5) + text(BLACK) + text(1.5) + name(3) -> t\n  say(t)\n  when name(3)\n    is "n3" then say("yes")\n  end\n  say(name(1) < name(2))'), '5BLACK1.5n3|yes|yes');
  runs('making text inside text', 'fn f(n: int): text\n  say("in {n}")\n  return "<{n}>"\nend\n' + main('  "{f(1)}{f(2)}{1}" -> t\n  say(t)'), 'in 1|in 2|<1><2>1');
  runs('accents survive', main('  "João" -> t\n  say(t + " ção")'), 'João ção');
  wrong('text and a number', main('  3 -> n\n  "x" + n -> t'), /Put a number in it like this: "\{x\}"/);
  // ---- order
  runs('left to right', 'var l: int[]\nfn f(n: int): int\n  write(n)\n  return n\nend\nfn g(a: int, b: int, c: int): int = a * 100 + b * 10 + c\n' + main('  [5, 6, 7] -> l\n  say(remove(l, 0), length(l), l[0])\n  say(f(1) - f(2), g(f(3), f(4), f(5)))\n  "{f(6)}{f(7)}" -> t\n  say(t)'), '526|12345-1345|6767');
  // ---- decimals
  runs('decimals', main('  0.1 + 0.2 -> x\n  f32(0.1) -> y\n  3 -> n\n  say("{x} {y} {1.0 / n} {n / 2} {n / 2.0} {y * 3} {1e21} {2.0} {1e-7} {-0.5} {123456.789} {x > 0.3}")'), '0.3 0.1 0.333333333333333 1 1.5 0.3 1e21 2 1e-7 -0.5 123456.789 yes');
  runs('to whole numbers', main('  2.99 -> x\n  say("{int(x)} {int(-x)} {round(x)} {round(2.5)} {round(-2.5)} {floor(-0.1)} {ceil(0.1)} {u8(x * 200)} {int(x * 1e10)} {i64(x * 1e30)} {u64(x * -1)} {i8(x - 500)}")'), '2 -2 3 3 -3 -1 1 255 2147483647 9223372036854775807 0 -128');
  runs('no number at all', main('  0.0 -> z\n  z / z -> x\n  say("{x} {1 / z} {-1 / z} {int(x)} {int(1 / z)} {x == x}")'), 'nan inf -inf 0 2147483647 no');
  runs('digits after the point', main('  2.0 -> two\n  say("{digits(two / 3, 2)} {digits(0.125, 2)} {digits(0.375, 2)} {digits(2.5, 0)} {digits(-0.001, 2)} {digits(1e22, 1)} {digits(7, 3)}")'), '0.67 0.12 0.38 2 0.00 10000000000000000000000.0 7.000');
  runs('roots and powers', main('  say("{digits(sqrt(2), 6)} {digits(exp(1), 6)} {digits(log(10), 6)} {pow(2, 10)} {digits(sin(1), 6)} {digits(cos(1), 6)} {sqrt(f32(16))} {abs(-1.5)} {min(1, 0.5)} {max(f32(2), 3)} {clamp(7.5, 0, 1)}")'), '1.414214 2.718282 2.302585 1024 0.841471 0.540302 4 1.5 0.5 3 1');
  runs('reading decimals', main('  say("{decimal("3.25") * 2} {decimal("-1e-2")} {decimal("x")} {f32("0.5")} {number("42.9")}")'), '6.5 -0.01 0 0.5 42');
  runs('decimal arrays', main('  var a: f32[100]\n  var b: f32[100]\n  each i in 0 upto 100\n    i * 0.5 -> a[i]\n  end\n  2 -> b\n  a * b + 1 -> a\n  say("{sum(a)} {a[99]} {sum(if (a > 50) & (a < 90) then a else 0.0)} {sum(clamp(a, 10, 20))}")\n  i16(round(a / 4)) -> c\n  say("{sum(c)} {c[99]}")'), /^5050 100 2730 18\d\d\|12\d\d 25$/);
  runs('decimals in tables, constants and structs', 'const HALF = 0.5\nconst NAME = "drift"\nconst F: f32 = 1\ntable T[i: 4]: f32 = i * HALF\ntable U[i: 3]: f64 = [1, 2.5, -3]\nvar v: f32 = 0.25\nvar n: text = "start"\nown var o: f64 = 2\nstruct P\n  x: f64\n  s: f32\nend\n' + main('  var p: P\n  p.x + v -> p.s\n  say("{T[3]} {U[1]} {U[2]} {p.s} {n} {NAME} {o} {F} {if p.s > 0 then 1 else 0.5}")'), '1.5 2.5 -3 0.25 start drift 2 1 1');
  runs('small decimals stay small', main('  f32(1) / 3 -> x\n  1.0 / 3 -> y\n  say(f64(x) == y, " ", x, " ", y)'), 'no 0.33333334 0.333333333333333');
  wrong('a decimal into an int', main('  2.5 -> x\n  x -> n: int'), /Expected int, got decimal\. Use int\(x\)/);
  wrong('a decimal position', 'var a: int[4]\n' + main('  say(a[1.5])'), /whole number as a position/);
  wrong('remainder of a decimal', main('  2.5 -> x\n  say(x % 2)'), /% needs whole numbers/);
  wrong('bits and decimals', main('  say(bit(3) * 0.5)'), /mixes bits with a decimal/);
  wrong('a shared decimal', 'shared var x: f32\n' + main('  say(1)'), /can't hold decimal/);
  // ---- files
  const F = file.replace(/\\/g, '/');
  runs('writing and reading text', main(`  say(write_file("${F}", "one{letter(10)}two{letter(13)}{letter(10)}"))\n  open_add("${F}") -> f\n  say_to(f, "three ", 3, " ", 0.5)\n  write_to(f, "end")\n  say(close(f))\n  open_read("${F}") -> g\n  while input_open(g)\n    write(read_line(g), "|")\n  end\n  close(g)\n  say("{file_size("${F}")} {length(read_file("${F}"))}")`), 'yes|yes|one|two|three 3 0.5|end|24 24');
  runs('no such file', main('  say("{open_read(N)} {file_size(N)} [{read_file(N)}] {write_file(N, N)}")').replace('fn main()', 'const N = "no/such/file"\nfn main()'), /^0 -1 \[\] (no|yes)$/);
  runs('raw bytes', 'struct P\n  a: int\n  b: f32\nend\n' + main(`  var l: P[]\n  resize(l, 3)\n  0.5 -> l[2].b\n  open_write("${F}") -> f\n  say(write_bytes(f, l))\n  [1, 2] -> a: u16[2]\n  write_bytes(f, a)\n  close(f)\n  var m: P[]\n  resize(m, 3)\n  var b: u16[2]\n  open_read("${F}") -> g\n  say("{read_bytes(g, m)} {m[2].b} {read_bytes(g, b)} {b[1]} {read_bytes(g, b)}")\n  close(g)`), 'yes|24 0.5 4 2 0');
  runs('a file that is not open', main('  say_to(3, "x")'), /this file isn't open/);
  wrong('raw bytes of text', 'struct P\n  n: text\nend\n' + main('  var p: P\n  write_bytes(1, p)'), /can't handle text or lists/);
  // ---- memory: a lot of it is made here, and only a little is in use at any time
  runs('memory is used again', P + 'var kept: text[]\n' + main('  var g: Game\n  0 -> n: i64\n  each i in 0 upto 300000\n    "a fairly long piece of text, number {i}" -> t\n    length(t) ->+ n\n    if i % 30000 == 0 then add(kept, t)\n    if i % 1000 == 0\n      var l: text[]\n      each k in 0 upto 100\n        add(l, "{k}")\n      end\n      add(g.moves, length(l))\n    end\n  end\n  say("{n} {kept[9]} {length(g.moves)} {sum(g.moves)}")'), '12488890 a fairly long piece of text, number 270000 300 30000');
};
