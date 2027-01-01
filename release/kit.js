// Makes the "drift" command, which needs no Node.js:
//   node release/kit.js QUICKJS_FOLDER OUTPUT [--cc "gcc -static"]
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process');
const root = path.join(__dirname, '..'), [, , qjs, out, , cc = 'gcc'] = process.argv;
if (!out) { console.log('node release/kit.js QUICKJS_FOLDER OUTPUT [--cc "gcc -static"]'); process.exit(1); }
const read = f => fs.readFileSync(path.join(root, f), 'utf8').replace(/^#!.*/, '');
let js = read('release/host.js');
for (const f of ['driftc.js', 'match.js', 'speed.js']) js += `\nMODULES['${f}'] = (module, require, __dirname) => {${read(f)}\n};`;
js += `\nload_module('driftc.js').cli(host.args).catch(e => { console.error(['DriftError', 'EngineError'].includes(e.constructor?.name) ? e.message : 'Drift itself has a problem: ' + (e.stack ? e.message + '\\n' + e.stack : e)); host.exit(1); });\n`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-kit-')), bytes = Buffer.from(js);
fs.writeFileSync(path.join(dir, 'drift_js.h'), `static const size_t drift_js_size = ${bytes.length};\nstatic const unsigned char drift_js[] = {${[...bytes].join(',')},0};\n`);
const [exe, ...pre] = cc.split(' '), from = ['quickjs.c', 'libregexp.c', 'libunicode.c', 'dtoa.c'].map(f => path.join(qjs, f));
const r = spawnSync(exe, [...pre, '-O2', '-s', '-std=gnu11', '-w', '-D_GNU_SOURCE', '-funsigned-char', '-fwrapv', ...(process.platform === 'win32' ? ['-static', '-D__USE_MINGW_ANSI_STDIO=1', '-DWIN32_LEAN_AND_MEAN', '-D_WIN32_WINNT=0x0601'] : []),
  `-I${dir}`, `-I${qjs}`, path.join(root, 'release', 'host.c'), ...from, '-o', out, '-lm', '-lpthread', ...(process.platform === 'win32' ? ['-lshell32'] : [])], { stdio: 'inherit' });
fs.rmSync(dir, { recursive: true, force: true });
process.exit(r.status ?? 1);
