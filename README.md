# Drift 2: a language for chess engines

[![Tests](https://github.com/Calombo23/drift/actions/workflows/test.yml/badge.svg)](https://github.com/Calombo23/drift/actions/workflows/test.yml)
[![Release](https://img.shields.io/github/v/release/Calombo23/drift?label=Release&color=blue)](https://github.com/Calombo23/drift/releases/latest)
[![License](https://img.shields.io/badge/License-MIT-blue)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux%20%7C%20macOS%20(Intel)-lightgrey)](#which-computers)

## [Try Drift in your browser](https://claude.ai/artifact/YZrTKb3kFpu9jtHQCMvVh6)

Nothing to install, and it works on a phone. The lesson has nine short steps, and in step 7 you play chess against the engine you just wrote. (The same page is in this project as `web/playground.html`.)

Got stuck or found a bug? [Tell us here](https://github.com/Calombo23/drift/issues/new). The **Copy report** button in the playground copies everything we need.

Drift 2 turns `.drift` files into native programs. It keeps the left-to-right arrows of the first Drift, but it is a new, compiled language: old Drift programs won't run in it.

## Just want to play against it?

Download it for [Windows](https://github.com/Calombo23/drift/releases/latest/download/drift-windows.zip) or [Linux](https://github.com/Calombo23/drift/releases/latest/download/drift-linux.zip) and unzip it. It has no board of its own, so add the file whose name starts with `drift` to a free chess app such as En Croissant or Cute Chess. Nothing else to install. PC from before about 2013? Use the `older-pc` file.

GitHub builds these files in the open, with `.github/workflows/engine.yml`.

## Write your own

**Windows:** download [Drift for Windows](https://github.com/Calombo23/drift/releases/latest/download/drift-language-windows.zip) (27 MB) and unzip it. There is nothing to install. Double-click **Start here** and type:

```
drift build engine.drift --pgo bench
```

**Linux:** download [Drift for Linux](https://github.com/Calombo23/drift/releases/latest/download/drift-language-linux.zip) (2 MB) and unzip it. You need gcc, for example `sudo apt install gcc`. In the folder, run `chmod +x drift` once, then `./drift build engine.drift --pgo bench`.

Either way you get a new file called `engine` a few seconds later. To start your own, copy `small.drift`, a complete small engine, and change it. Keep your files in the same folder.

**Mac, or working on Drift itself:** clone this repository or download its code. You need Node.js and gcc or clang. Type `node driftc.js` wherever this page says `drift`, and `node driftc.js test` to check that everything works.

Add `engine` to a chess app that accepts UCI engines, such as Cute Chess or En Croissant, to play against it.

| Command | What it does |
|---|---|
| `build FILE -o NAME` | Makes a program |
| `run FILE` | Makes it and runs it |
| `check FILE` | Only looks for mistakes, in about a tenth of a second |
| `test FILE` | Runs the tests written in a file. Add part of a name to run only those |
| `speed FILE ARGS` | Runs it and shows which lines take the most time |
| `match A B` | Plays two engines and says whether the difference is luck |
| `tune FILE` | Improves every `tune` number by self-play |
| `test` | Tests Drift itself (only with Node.js) |
| `c FILE` | Prints the C code |

| Option for `build` | What it does |
|---|---|
| `--check` | Stops at any out-of-range position and names the line, and checks `follow` blocks. Slower; use while developing |
| `--pgo "args"` | Builds, runs the program with `args` to see what is hot, then rebuilds |
| `--cc clang` | Picks the C compiler. gcc is the default. Programs are about equally fast with both |
| `--arch x86-64-v3` | Builds for other computers. The default fits only processors like yours |

### See mistakes while you type

In the free editor [VS Code](https://code.visualstudio.com), Drift underlines mistakes as you write, suggests names, explains a word when the mouse rests on it, jumps to where something is defined (F12), and corrects a misspelt name in one click. Open the **Extensions** view, click its `...` menu, choose **Install from VSIX**, and pick `drift-vscode.vsix` from the Drift download. To make that file yourself: `node editor/vsix.js`. The playground underlines mistakes too.

### Which computers?

| System | State |
|---|---|
| Linux, Intel or AMD | Tested fully |
| Linux, ARM | Tested fully, on a real machine |
| Web browsers | Runs as WebAssembly, one thread; same moves as the normal build in a short check |
| Windows | Tested fully, on a real machine, with MinGW gcc. Since 2.0.2 the engine is 63% faster there (1.33 to 2.16 million positions a second on the same machine, +88 Elo at 40 ms a move) |
| Mac, Intel | Tested fully, on a real machine, with Apple's clang |
| Mac, Apple Silicon | Compiles. Not yet run: no free test machine so far |

For colours in VS Code, copy `editor/drift-vscode` into your `.vscode/extensions` folder and restart it.

## What top engines need, and what Drift gives them

Based on the source code of Stockfish (C++) and Reckless (Rust), read in December 2026.

| Need | In Drift |
|---|---|
| 64-bit boards | `bits` type; `each s in b` visits every set square; `count` `first` `last` `pext` `pdep` |
| No mixing of squares and boards | `bits` and `int` never mix by accident: the compiler asks for `bit(square)` |
| Separate code per side and node type | `fn gen[us: Side, mode: int](...)` makes one compiled copy per combination |
| No mixing of pieces and sides | Named enums are separate types |
| Lookup tables | `table KNIGHT_AT[s: 64]: bits = ...` fills itself when the program starts |
| Fast neural-network evaluation | Array formulas: `acc + W[add] - W[sub] -> next` becomes one SIMD loop |
| Compact hash table entries | `struct Entry: 16` refuses to compile at any other size |
| Hash table shared by threads | `shared var` uses lock-free relaxed atomics; large tables ask for huge pages |
| Hiding memory delays | `prefetch(tt[slot(key)])` |
| Many threads | `parallel n work` runs `work(0)` to `work(n-1)`; `own var` is private to each |
| Tree search with pruning | `search` blocks: minimax, alpha-beta and PVS, with hash table, clock and threads, from one description |
| Network updates without bugs | `follow` works them out and `--check` verifies them |
| Numbers found by testing | `tune` and `match` |
| No pauses | No garbage collector, no hidden memory allocation |

## The language

```
const SLOTS = 1 << 22           # known when compiling
enum Piece: PAWN, KNIGHT, NONE  # a new type with these values
var nodes: u64                  # shared by the program, starts at 0

fn double(n: int): int = n * 2

fn example(b: Board, var l: Moves)   # b is read-only, l can change
  5 -> x                        # new variable, type worked out
  7 -> y: u8                    # or stated
  1 ->+ x                       # add. Also ->-  ->|  ->&  ->^
  if x > 3 and y != 0
    say("x is ", x)
  else
    say("small")
  end
  if x == 0 then return         # the one-line form needs no end
  each s in b.piece[PAWN]       # every pawn's square
    x + s -> x
  end
  each i in 0 upto 8            # 0 to 7. "0 to 8" includes 8
    if i == 3 then skip         # next turn; "stop" leaves the loop
  end
  (if x > 9 then 1 else 2) -> z
  z then double then say        # same as say(double(z))
end
```

- **Types:** `int` (32 bits), `i8 i16 i32 i64`, `u8 u16 u32 u64`, `bits`, `bool`, `text`, `f32` and `decimal` (numbers with a point), structs, arrays such as `i16[768, 256]`, and lists that grow such as `int[]`.
- **Positions start at 0** here, unlike the first Drift, because squares do.
- **Bit operators come before comparisons:** `a & b == 0` means `(a & b) == 0`. In C it doesn't, a classic bug. `^` is XOR.
- **Whole arrays:** `+ - * /`, `if`, `clamp`, `min`, `max`, `abs`, `sqrt` and `round` work on every element; `sum` adds them up.
- **Left to right:** the parts of a line are worked out in the order you read them.
- **Everything starts at 0.** In the hottest code, `raw var l: Moves` skips the zeroing and starts with junk, so fill it before you read it.
- **Small types wrap:** storing 300 in a `u8` keeps 44.
- **Data files:** `var net: Net = file "net.bin"` puts a file's bytes in the program. Sizes must match.
- **Other built-ins:** `flip` `mulhi` `fast_pext` `clock_ms` `read_line` `input_ready` `input_open` `arg` `number` `write` `write_char` `crash`. Convert with a type name: `int(x)`.

### Names and files

A file sees its own names and those of the files it `use`s. A library never sees names from your program, so a variable of yours can't change what the library does. Two files still can't define the same name.

### Enums catch mix-ups

```
enum Piece: PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, NONE
enum Side: WHITE, BLACK

table VALUE[p: Piece]: int = [100, 320, 330, 500, 950, 0, 0]
```

A `Side` never passes for a `Piece`: comparing them, storing one as the other, or looking up `VALUE[side]` is an error. Calculating with an enum gives an `int`; `Piece(x)` turns a number back. `each p in Piece` visits every value, and `say` prints its name. `table` can be a written-out list, as here, or a formula. With several inputs, write a list of lists.

### when

```
when piece
  is KNIGHT, BISHOP then return 3
  is ROOK
    say("a rook")
    return 5
  else return 0
end
```

It works on numbers, enums and text. For an enum without `else`, forgetting a value is an error, so adding a new one later shows you every place to update.

### One copy for each case, chosen for you

```
fn play[us: Side](var b: Board, m: int)     # compiled once for WHITE, once for BLACK

play[WHITE](b, m)      # known now: a direct call
play[b.turn](b, m)     # known only while running: Drift jumps to the right copy
```

Inputs in `[ ]` can be an enum, `bool`, or a range such as `depth: 1 to 4`. With plain `int` the value must be known when compiling. Drift checks one copy even if nothing uses the function yet, except when an input is a plain `int`.

### Lists that grow

```
[3, 1, 2] -> l                 # or start empty: var l: int[]
add(l, 7)                      # at the end
insert(l, 0, 9)                # before position 0
remove(l, 1) -> x              # takes it out and gives it back
each n in l
  say(n)
end
say("{length(l)} numbers, the last is {l[length(l) - 1]}")
```

Also `clear(l)` and `resize(l, 100)`. A list can hold numbers, text, enums or structs, and a struct can hold lists. Storing a list in another variable copies it, so the two never change each other. A position past the end stops the program and names the line, also in a finished program.

Arrays with a fixed size, like `int[256]`, are still the quickest, so use those in the hot parts of an engine. Memory looks after itself: what your program can no longer reach is used again. While several threads run nothing is given back, so avoid making a lot of text or lists there.

### Text

```
"Anna" -> name
"Hi {name}, {2 + 3} moves" -> t      # values go in { }. Write {{ for a plain brace
t + "!" -> t                         # joined
each w in split(t, " ")
  say(w)
end
```

`length(t)`, `part(t, 3, 2)` (two letters from position 3), `find(t, "Anna")` (-1 if it isn't there), `word(t, 0)`, `char(t, 0)` (the letter's number), `letter(10)` (a new line). `text(x)` turns anything into text, `number(t)` and `decimal(t)` read a number. `==` and `<` compare. An accented letter counts as two.

### Numbers with a point

```
1.0 / 3 -> x                   # 0.333333333333333. But 1 / 3 is 0: both are whole numbers
round(x * 100) -> n            # the nearest whole number. Also floor and ceil; int(x) cuts off the rest
say(digits(x, 2))              # 0.33
```

`decimal` is exact to about 15 digits and `f32` to about 7, but `f32` is quicker for whole arrays. Also `sqrt`, `exp`, `log`, `pow`, `sin` and `cos`. Storing one in an `int` without `int(x)` or `round(x)` is an error, so nothing is lost by accident. The last digits can differ between computers.

### Files

```
open_write("log.txt") -> f     # 0 if it can't be done. Also open_read and open_add
say_to(f, "game ", 1, " ", 0.5)
close(f)
open_read("log.txt") -> f
while input_open(f)
  say(read_line(f))
end
close(f)
```

For a whole file at once: `read_file(name)` and `write_file(name, t)`. `file_size(name)` is -1 if there is no such file. `write_bytes(f, x)` and `read_bytes(f, x)` move arrays, structs and lists of numbers as raw bytes, the quickest way for a lot of data. In the playground, files last until you close the page.

### Tests

```
fn double(n: int): int = n * 2

test "double works"
  check(double(4) == 8)
end
```

`drift test my.drift` runs them all. A failed `check` shows both sides and the line, and the other tests still run. Tests also catch positions out of range, and they take no space in the finished program. `chess.drift` has some to look at.

## Libraries

| Library | What it gives you |
|---|---|
| `chess.drift` | The rules: boards, legal moves, making moves, judging exchanges |
| `uci.drift` | The connection to a chess app: `uci_go`, `uci_answer`, time limits, repeated positions |
| `eval.drift` | Scoring made by hand, in parts you choose: `eval_score[us, EVAL_SQUARES \| EVAL_PAWNS](b)` |
| `network.drift` | Scoring with the trained neural network: `network_score[us](b, ply)` |
| `order.drift` | Which moves to try first, learnt while searching: `order_score`, `order_learn`, `order_late` |

Each file starts with a short guide to using it. `eval_calm` and `network_calm` are for the `leaf` part of a search: they follow captures until things are calm.

`small.drift` puts them together: a complete engine in 51 lines. Test matches at 40 ms per move show what each part adds:

| Match | Score |
|---|---|
| `small.drift` with `eval.drift`, all parts, against only counting pieces | 37.5 / 40 |
| `small.drift` with the network, against `eval.drift` with all parts | 30.5 / 40 |
| The full engine (`engine.drift`) against `small.drift` | 30 / 40 |

Names in a library start with its own name (`uci_`, `eval_`, `network_`, `order_`), so they rarely clash with yours.

**Your own library** is just another `.drift` file next to your program: `use "openings.drift"`. In the playground, tap **New library**. It is saved in that browser only.

## Search trees: minimax and pruning

Describe a game in a `search` block and Drift writes the tree search.

```
search think(b: Board)
  moves l: Moves          # fill l with the legal moves
    gen[us, ALL](b, l)
  end
  play m                  # make move m; b is a fresh copy
    play[us](b, m)
  end
  none                    # no legal moves: checkmate or stalemate
    return if in_check[us](b) then ply - MATE else 0
  end
  leaf                    # full depth reached: score the position
    return material[us](b)
  end
end

think[WHITE, PVS](b, 6) -> score      # then read think_move, think_nodes, think_cuts
```

Scores are always from the point of view of the side to move. `us` is that side: 0 or 1. Turns must alternate.

Pick the method when you call it:

| Method | What it does |
|---|---|
| `MINIMAX` | Visits everything. Slow, but a perfect reference for finding bugs |
| `ALPHABETA` | Skips branches that can't change the result. Same score as minimax |
| `PVS` | Alpha-beta that tests later moves with a quick yes/no search first. Same score |

Optional parts make it stronger. `MINIMAX` ignores all of them except `check`, `begin`, `halt` and `report`.

| Part | What you write | Changes the score? |
|---|---|---|
| `order m` | Return a number; higher is tried first | No, it only makes pruning work better |
| `memory key, size` | One line, such as `memory b.key, 1 << 22`. A hash table of positions already searched, shared by all threads. 16 bytes per entry | It can: it may reuse a deeper result |
| `win n` | One line. Scores above `n` are forced wins. Needed with `memory` | No |
| `check` | Return `yes` if the side to move is in check. Other parts then see it as `checked` | No |
| `estimate` | Return a quick score; `ply` is available. Other parts then see it as `static`. It is 0 on the main line and in check | No |
| `draw` | Return `yes` for repetitions and similar draws | Yes, to 0 |
| `extend` | Return extra plies for this position, or a negative number for fewer. `known` is the remembered move, 0 if none | It can |
| `cut` | Return a score to end this whole branch. Not asked on the main line | It can |
| `pass` | Change `b` so that the turn is given up, and return `yes`. If the score is still too good, the branch ends (null move) | It can |
| `drop m` | Return `yes` to skip this move | It can |
| `drop_rest` | Runs after `drop` skips a move. Return an `order` number: every later move above it is skipped at once, without being picked first. Much quicker than dropping them one by one | It can |
| `possible m` | Return `yes` if remembered move `m` can be played here. It is then tried before `moves` and `order` run, which often aren't needed any more. `no` is always safe. `chess.drift` has `is_possible` for this | Only which of two equal moves comes first |
| `reduce m` | Return how many plies less to search this move. Surprises are searched again in full | It can |
| `learn m` | Runs when move `refuter` ends a branch: once for it with `good` = yes, then for each move tried before it with `good` = no | No, helps `order` |
| `begin` | Runs once in each thread before it starts; `thread` is its number | No |
| `halt` | Return `yes` to stop the search. Asked regularly, by the main thread only | |
| `report` | Runs after each finished depth; sees `score`, `move`, `nodes` and `ms` | No |

What the parts can use besides `us`: `ply` (moves from the start) almost everywhere; `depth`, `alpha` and `beta` in `leaf`, `cut`, `pass`, `drop`, `drop_rest` and `reduce`; `nth` (0 is the first move) in `drop`, `drop_rest` and `reduce`; `best` in `drop` and `drop_rest`; `pv` (1 on the main line) in every part tied to a position. The list struct needs a field `n` and an array `m`.

### Time limits and threads

```
think_deepen[WHITE, PVS](b, 60, 300, 500, 2) -> score
```

This searches depth 1, 2, 3 and so on up to 60. It starts no new depth after 300 ms, always stops at 500 ms, and uses 2 threads. The result comes from the last finished depth. Afterwards read `think_move` and `think_total` (positions, all threads). `think_stop` is `yes` once the search has been told to stop: long-running `leaf` code should look at it. `think_recall(b)` gives the remembered move for a position, and `think_forget()` empties the memory.

**Memory size.** `memory` sets how big it starts. `think_memory(512)` changes it to 512 MB while the program runs, empties it, and returns how many MB it really has: if the computer hasn't got that much, the old one stays. In a browser the size is fixed.

**Several best moves.** Set `think_lines` to 3 before `think_deepen` and it finds the three best moves. `report` then runs once for each, best first, with `think_line` saying which one it is.

**Letting people choose.** `uci_options(4096, 50, yes)` before the `uci_go` loop shows these settings in chess apps: memory up to 4096 MB, up to 50 best moves, and thinking on the other player's time. The start of `uci.drift` shows how to use them, and `engine.drift` does.

Preparing a lot of memory takes time: about a second for 4 GB. Do it while no clock is running. `uci_next` works like `uci_go`, but also says when that is: it returns `UCI_SETUP` before the first game and after a change, `UCI_THINK` when the app wants a move, and `UCI_QUIT` at the end. `engine.drift` uses it.

`tictactoe.drift` is the smallest full example, `minimax.drift` compares the methods on chess, and `engine.drift` uses every part.

## Where does the time go?

```
drift speed engine.drift
```

It runs the program, looks a thousand times a second at where it is, and shows which functions and lines take the most time. This is the start of its report for the engine:

```
By function
 19.3%  network_view: adding and subtracting rows
 17.0%  network_score
  9.9%  think: reading the hash table
  6.1%  think: picking the next move
  5.5%  wins
```

A program that uses `uci.drift` is given four positions to think about. For anything else, or to measure something particular, add what it should do: `drift speed engine.drift bench`. Short programs run several times. The program is built as usual, so the numbers are for the real, fast version. It works on Linux and Windows.

Measure, change one thing, measure again. That is how picking moves was found to take 13% of this engine's time, and why `drop_rest` exists.

## Is it better, or just lucky?

```
drift match new.drift old.drift --threads 2 --games 2000
```

`match` plays each random opening twice, once from each side, then reports the Elo difference and the range it probably lies in. It plays at least 200 games, then stops early once it is about 95% sure either that A is better or that A is not at least 5 Elo better. Any UCI engine works, not only Drift ones: give the program's name in place of a `.drift` file.

By default each move gets 5000 positions, so a busy computer doesn't disturb the result, but speed differences don't show either. Use `--ms 100` to give time instead.

## Numbers that tune themselves

Write `tune` before any number you guessed:

```
if static - (tune 85 in 30 to 180) * depth >= beta then return static
```

A normal build treats it as plain 85. Without limits, `tune 85` may go from half to double. Then:

```
drift tune engine.drift --minutes 60 --threads 2 --write
```

Drift nudges all the numbers at random, plays the two versions against each other and leans towards the winner (a method called SPSA). At the end it plays the new numbers against the old ones, and `--write` changes your file only if the new ones look at least 90% likely to be better. Good tuning needs tens of thousands of games, so leave it running overnight. A `tune` number can't be used where a value must be known when compiling, such as a `const`.

## Neural networks that keep themselves up to date

The first layer of a chess network is a sum of rows, one per piece. Recomputing it is slow, so engines add and subtract rows as pieces move. That code is a classic source of hidden bugs. `follow` writes it for you:

```
var net: Net = file "net.bin"      # the file becomes part of the program

follow view(b: Board)
  rows net.input                   # one row per piece and square
  start net.bias
  plies 128                        # how deep the search can go
  changed old                      # every square where b and old differ
    ...
  end
  row s                            # which row stands on square s, seen by side `who`; -1 for none
    ...
  end
end

view_at(b, ply)                    # brings view_sum[ply, side] up to date
```

It compares positions instead of trusting your move code, so it can't drift out of step as long as `changed` is right. `old` can be any earlier position, so compare everything that `row` depends on. Build with `--check` to verify every single update.

### Training

```
drift build selfplay.drift -o selfplay --pgo "1 40"
./selfplay 1 30000 > games1.txt                 # number 1 is the seed: use a new one each time
drift build train.drift -o train
./train net.bin 30 2 games1.txt                 # 30 rounds on 2 threads
```

The trainer is written in Drift too. On 694,000 positions it learnt as well as the C version it replaced, and in the same time (6 rounds in 10.8 and 11.5 seconds).

No graphics card needed for a network this small. `selfplay` uses the current engine, so a better network makes better games for the next one. The current network learnt from 81 million positions.

## Measured speed

Same algorithms in Drift and in hand-written C++ (`bench/`), on a 2-core Intel Xeon with AVX-512, 30 December 2026. Median of 11 runs; differences under about 10% are noise on this machine.

| Test | Drift, gcc | C++, gcc | Drift, clang | C++, clang |
|---|---|---|---|---|
| Legal moves, million positions/s | 1016 | 1050 | 1088 | 1108 |
| Neural-net update + evaluate, thousand/s | 7029 | 6550 | 5961 | 6954 |

Run `sh bench/run.sh` to repeat it. The C++ neural-net test needs AVX-512.

**In a browser**, where Drift makes WebAssembly by itself (`web/wasm.js`), Chromium on the same computer, median of 5 runs:

| Test | First version | Now |
|---|---|---|
| Legal moves, million positions/s | 144 | 648 |
| The full engine, thousand positions/s | 973 | 1857 |

**Without a fast PEXT instruction** (phones, ARM, older Intel and the first AMD Zen processors), sliding moves are found by multiplying with "magic" numbers instead. `fast_pext()` says which way the program was built, and the compiler keeps only that one. Turning PEXT off on the computer above, legal moves went from 362 to 905 million positions/s, and the engine ran 28% faster than before.

Drift goes through the same compilers as C and C++, so it can match them but has no way to be reliably faster. Telling the C compiler which inputs never overlap, as Rust does, was tried and made no measurable difference, so it was left out. So were 17 of gcc's own options. Asking it to put more functions inside each other made the engine 3 to 6% faster with gcc 13 and 14 on Linux, but did nothing for it on Windows, and slowed `minimax.drift` by 18% with gcc 14. Only one option stayed: on Linux, programs now sit at a fixed address, which makes counting legal moves 12 to 21% faster.

## The engine

A full UCI engine: a `search` block with every part in use, threads, and a small neural network trained only on its own games. Nothing was copied from another engine's network or games.

How it got stronger on 30 December 2026, each step measured with `match` at 5000 positions per move:

| Step | Elo against the step before | Likely range | Games |
|---|---|---|---|
| Hand-made evaluation | start | | |
| Three rounds of network training (128 wide) | +129, +114, +70 | | 346, 320, 558 |
| Tuned search numbers | +18 | +8 to +28 | 2436 |
| Losing captures judged and tried last | +71 | +49 to +93 | 408 |
| History kept from move to move | +41 | +26 to +58 | 858 |
| Bad captures and moves into danger pruned | +40 | +24 to +56 | 1000 |
| Narrow search windows | +55 | +37 to +74 | 644 |
| Shallower first look where nothing is remembered | +13 | -1 to +28 | 1000 |
| Network 256 wide, 8 output layers | +41 | +25 to +57 | 936 |
| The same, with 10 million new positions | +29 | +16 to +42 | 1300 |
| Tuned again | +14 | +4 to +23 | 2400 |
| Network trained on 40 million positions (31 December) | +42 | +26 to +58 | 774 |
| Network trained on 63 million positions (31 December) | +25 | +13 to +38 | 1480 |
| Network 512 wide, trained on 81 million positions (31 December). On the clock, so its lower speed counts | +21 | +10 to +32 | 1300 |
| Same moves, about 30% faster (1 January). On the clock | +50 | +32 to +68 | 362 |
| Hopeless moves dropped all at once, and the remembered move tried before listing the others (1 January). On the clock | +26 | +12 to +41 | 700 |

Tried and left out, because they didn't clearly help: scoring moves by the move before, reducing by history, and a deeper null move.

More ways of cutting bad moves, tried later the same day against the engine as it is now. None was kept:

| Idea | Elo | Likely range | Games |
|---|---|---|---|
| Drop quiet moves that kept failing before | -9 | -16 to -1 | 202 |
| Drop late moves sooner when the position isn't improving (44% fewer positions at the same depth) | -8 | -16 to 0 | 2672 |
| Give up early on branches that are far behind | -49 | -68 to -31 | 582 |
| Look less deeply at losing captures | -2 | -15 to +11 | 1200 |
| Use the pruning rules at greater depth | +4 | -6 to +15 | 1200 |
| Look less deeply away from the main line | -5 | -18 to +7 | 1200 |
| Look deeper where one move is much better than the rest (singular extension) | +1 | -7 to +9 | 2600 |

The second looked like +9 after 1200 games and the last like +17 after 600. Longer matches with new openings showed both were luck.

These don't simply add up: beating your own older versions overstates progress, and matches that stop early lean high. At 50 ms per move, the engine scored 68.1% over 202 games against the version from after the first tuning: +131 Elo, likely +102 to +163.

### How strong is that?

**About 3,300 on the CCRL Blitz scale**, measured against [Stash](https://github.com/mhouppin/stash-bot), an open-source engine with rated versions ([list of 25 December 2026](https://computerchess.org.uk/404/rating_list_all.html)). 60 games against each, 8 seconds plus 0.08 per move, one thread, random balanced openings played from both sides:

| Opponent | Rating | 30 December | 31 December | 1 January, version 2.2.1 | Drift's rating now |
|---|---|---|---|---|---|
| Stash 27 | 3049 | 34 / 60 | 44.5 / 60 | 45.5 / 60 | 3248 |
| Stash 30 | 3153 | 33.5 / 60 | 41 / 60 | 44 / 60 | 3329 |
| Stash 33 | 3273 | 19 / 60 | 29 / 60 | 38 / 60 | 3368 |
| **Average** | | 3143 | 3260 | **3315** | |

No game was lost on time. The three answers are 120 points apart, which shows how rough this is. This is an estimate, not an official rating: the games are much faster than CCRL's, all opponents come from one engine family, and with 180 games the average alone can be off by about 35 points either way.

Against Stockfish 19 (the "lite" WebAssembly build, one thread, 0.1 s per move):

| Stockfish's setting | Hand-made evaluation | After the first tuning | Now |
|---|---|---|---|
| 3000 | 3 / 20 | 9.5 / 40 | 15 / 40 |
| Full strength | 0.5 / 12 | 1.5 / 20 | 0.5 / 20 |

It is clearly stronger than before and still has almost no chance against Stockfish at full strength. These are quick games on one computer, not a rating.

## Files

- `driftc.js` the compiler; `match.js` the match tester and tuner
- `chess.drift` board, attacks, legal moves: reuse it in your own engine
- `uci.drift`, `eval.drift`, `network.drift`, `order.drift` the libraries; `net.bin` the trained network
- `small.drift` a small engine made from them; `brain.drift` and `engine.drift` the full engine
- `selfplay.drift`, `train.drift` make training games and train on them
- `minimax.drift`, `tictactoe.drift` the `search` block in use
- `perft.drift`, `nnue.drift`, `bench/` rules check and speed tests
- `web/index.html` play the engine; `web/playground.html` write Drift in a browser; `web/build.sh` rebuilds both
- `web/wasm.js` turns programs into WebAssembly without any other compiler; `web/lesson.js` the lesson
- `.github/workflows/` tests everything on Linux, Windows and Mac each time the project changes
- `tests/` the test suite; `editor/` the extension for VS Code

## Licence

MIT, copyright 2026 Calombo23. You may use, change and share Drift, also in paid software, as long as you keep the notice in `LICENSE`.
