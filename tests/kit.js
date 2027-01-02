// Tests the download that needs no Node.js:  node tests/kit.js FOLDER
// FOLDER is unzipped as people get it. Nothing else is on the search path, apart from what Windows or Linux needs itself.
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process');
const WIN = process.platform === 'win32', given = path.resolve(process.argv[2]), root = path.join(__dirname, '..');
// A folder name with a space and accents, as many people have
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'João Ção ')), kit = path.join(home, 'drift'); fs.cpSync(given, kit, { recursive: true, filter: () => true }); // without a filter, Node.js 22 for Windows gets accents wrong
const temp = path.join(home, 'temp folder'); fs.mkdirSync(temp);
const PATH = WIN ? `${process.env.SystemRoot}\\System32` : '/usr/bin:/bin', env = { SystemRoot: process.env.SystemRoot, TEMP: temp, TMP: temp, TMPDIR: temp, PATH };
const exe = path.join(kit, WIN ? 'drift.exe' : 'drift');
const go = (args, o = {}) => { const r = spawnSync(o.exe ?? exe, args, { cwd: kit, env: { ...env, ...o.env }, encoding: 'utf8', input: o.input ?? '', timeout: 600000 }); return ((r.stdout ?? '') + (r.stderr ?? '') + (r.error ? r.error.message : '') + `[${r.status}]`).replace(/\r/g, ''); };
const put = (f, s) => fs.writeFileSync(path.join(kit, f), s);
let ok = 0, bad = 0;
const check = (name, got, want) => { const fine = want instanceof RegExp ? want.test(got) : got === want; fine ? ok++ : bad++; console.log(`${fine ? 'ok    ' : 'FAILED'} ${name}${fine ? '' : `\n  expected ${String(want).slice(0, 400)}\n  got      ${got.slice(0, 1500)}`}`); };

check('no Node.js in reach', String(spawnSync('node', ['-v'], { env }).error?.code ?? (WIN ? 'found' : 'ENOENT')), 'ENOENT');
check('shows help', go([]), /^Drift 2\n\n  drift build FILE[^]*\[1\]$/);
const node = (...a) => spawnSync(process.execPath, [path.join(root, 'driftc.js'), ...a], { cwd: kit, encoding: 'utf8', maxBuffer: 1e9 }).stdout.replace(/\r/g, '');
for (const f of fs.readdirSync(kit).filter(f => f.endsWith('.drift') && /^fn main/m.test(fs.readFileSync(path.join(kit, f), 'utf8')))) {
  const r = spawnSync(exe, ['c', f], { cwd: kit, env, encoding: 'utf8', maxBuffer: 1e9 }).stdout.replace(/\r/g, '');
  check(`same C code as with Node.js: ${f}`, r.length > 1000 && r === node('c', f) ? 'same' : `different, ${r.length} letters`, 'same');
}
put('hello.drift', 'fn main()\n  say("hello {arg(0)} ", 6 * 7)\nend\n');
check('run', go(['run', 'hello.drift', 'two words']), 'hello two words 42\n[0]');
check('run with awkward words', go(['run', 'hello.drift', 'a "b\\" c\\\\']), 'hello a "b\\" c\\\\ 42\n[0]');
fs.mkdirSync(path.join(kit, 'my engine')); put('my engine/olá.drift', 'use "../chess.drift"\nfn main()\n  var b: Board\n  set_start(b)\n  var l: Moves\n  legal_moves(b, l)\n  say(l.n)\nend\n');
check('file in a folder with odd names', go(['run', path.join('my engine', 'olá.drift')]), '20\n[0]');
put('wrong.drift', 'fn main()\n  say(hullo)\n  5 -> x\n  x.y -> z\nend\n');
check('shows every mistake', go(['build', 'wrong.drift']), /wrong\.drift[^]*hullo[^]*\[1\]$/);
check('same mistakes as with Node.js', go(['build', 'wrong.drift']), (spawnSync(process.execPath, [path.join(root, 'driftc.js'), 'build', 'wrong.drift'], { cwd: kit, encoding: 'utf8' }).stderr + '[1]').replace(/\r/g, ''));
check('no such file', go(['build', 'nothing.drift']), /Can't find .*nothing\.drift\n\[1\]$/);
put('ask.drift', 'fn main()\n  read_line() -> l\n  say("you said {l}")\nend\n');
check('a program can read what you type', go(['run', 'ask.drift'], { input: 'hi there\n' }), 'you said hi there\n[0]');
check('--check finds a mistake', (put('range.drift', 'var a: int[4]\nfn main()\n  int(number("7")) -> i\n  say(a[i])\nend\n'), go(['run', 'range.drift', '--check'])), /range\.drift:4: position 7 is outside 0 to 3\n\[1\]$/);
check('looks for mistakes only', go(['check', 'engine.drift']), 'No mistakes found\n[0]');
check('runs the tests of a library', go(['test', 'chess.drift']), /All 5 tests passed\n\[0\]$/);
check('runs the tests of the trainer', go(['test', 'train.drift']), /All 3 tests passed\n\[0\]$/);
put('data.drift', 'var l: text[]\nfn main()\n  each i in 0 upto 3\n    add(l, "ção {i * 0.5}")\n  end\n  open_write("olá.txt") -> f\n  each t in l\n    say_to(f, t)\n  end\n  say(close(f))\n  read_file("olá.txt") -> all\n  split(all, letter(10)) -> back\n  say("{length(back)} {back[2]} {file_size("olá.txt")} {digits(sqrt(2), 5)} {1e21} {0.1 + 0.2}")\nend\n');
check('lists, files and decimals', go(['run', 'data.drift']), 'yes\n4 ção 1 26 1.41421 1e21 0.3\n[0]');
const t = Date.now(); check('builds the engine', go(['build', 'engine.drift']), '[0]'); console.log(`       in ${((Date.now() - t) / 1000).toFixed(1)} s`);
const engine = path.join(kit, WIN ? 'engine.exe' : 'engine');
check('the engine runs', go(['bench'], { exe: engine }), /\d+ nodes in \d+ ms/); console.log('       ' + go(['bench'], { exe: engine }).trim());
check('builds it with training', go(['build', 'engine.drift', '-o', 'trained', '--pgo', 'bench']), '[0]');
check('both search the same', go(['bench'], { exe: path.join(kit, WIN ? 'trained.exe' : 'trained') }).split(' ')[0], go(['bench'], { exe: engine }).split(' ')[0]);
const speed = go(['speed', 'engine.drift', 'bench']); console.log(speed.replace(/^/gm, '       '));
check('speed shows functions', speed, /^Where the time goes in engine\.drift bench: \d+ looks[^]*By function\n +\d+\.\d%  [^]*network_score[^]*\[0\]$/);
check('speed shows lines', speed, /By line\n( +\d+\.\d%  \w+\.drift:\d+ +\S.*\n){5}/);
check('speed asks an engine to think', go(['speed', 'small.drift']), /small\.drift, thinking about 4 positions: \d{3}[^]*\[0\]$/);
check('plays a match', go(['match', 'engine.drift', 'small.drift', '--games', '20', '--threads', '2', '--nodes', '1000']), /20 games: \d+ won[^]*\[0\]$/);
check('says when an engine is no good', go(['match', engine, 'nothing']), /nothing can't be started[^]*\[1\]$/);
put('tune_me.drift', fs.readFileSync(path.join(kit, 'engine.drift'), 'utf8'));
check('tunes', go(['tune', 'tune_me.drift', '--minutes', '0.1', '--nodes', '500', '--games', '20']), /Tuning \d+ numbers[^]*games played[^]*\[0\]$/);
check('leaves nothing behind in the temporary folder', fs.readdirSync(temp).join(' '), '');
if (WIN) check('Start here works', spawnSync('cmd.exe', ['/d', '/c', 'Start here.cmd'], { cwd: kit, env: { ...env, ComSpec: path.join(PATH, 'cmd.exe') }, encoding: 'utf8', input: 'drift run hello.drift you\r\nexit\r\n', timeout: 60000 }).stdout, /drift build FILE[^]*Try this[^]*hello you 42/);
if (WIN) { fs.renameSync(path.join(kit, 'gcc'), path.join(kit, 'gone')); check('says when there is no gcc', go(['build', 'hello.drift']), /Install gcc or clang first[^]*\[1\]$/); }
try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
console.log(bad ? `${bad} of ${ok + bad} tests failed` : `All ${ok} tests passed`); process.exitCode = bad ? 1 : 0;
