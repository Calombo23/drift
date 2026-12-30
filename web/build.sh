#!/bin/sh
# Prepares the two web pages:  index.html (play the engine)  and  playground.html (write Drift)
cd "$(dirname "$0")" && rm -rf tmp && mkdir tmp && cp ../*.drift ../net.bin tmp/
sed -i.bak 's/^const SLOTS = 1 << 22/const SLOTS = 1 << 19/' tmp/brain.drift   # 8 MB of memory suits phones
# The engine page uses zig, whose optimiser makes a faster engine:  pip install ziglang
if python3 -m ziglang version >/dev/null 2>&1; then
  node ../driftc.js build tmp/engine.drift -o engine.wasm --cc "python3 -m ziglang cc -target wasm32-wasi" &&
  node -e "require('fs').writeFileSync('engine.js','const ENGINE_WASM=\"'+require('fs').readFileSync('engine.wasm').toString('base64')+'\";\n')"
fi
node - <<'J'
const fs = require('fs'), read = f => fs.readFileSync(f, 'utf8');
// Chess rules, shared with the match tester
const m = read('../match.js');
fs.writeFileSync('rules.js', m.slice(m.indexOf('const START'), m.indexOf('// ------------------------------------------------------------ talking')));
// The compiler and the libraries, as text for the playground's worker
const lib = {}; for (const f of ['chess.drift', 'uci.drift', 'eval.drift', 'network.drift', 'order.drift', 'brain.drift', 'engine.drift', 'small.drift', 'minimax.drift', 'tictactoe.drift', 'perft.drift']) lib[f] = read('tmp/' + f);
fs.writeFileSync('compiler.js', `const DRIFT = ${JSON.stringify({ driftc: read('../driftc.js').replace(/^#!.*\n/, ''), wasm: read('wasm.js'), lib, net: fs.readFileSync('tmp/net.bin').toString('base64') }).replace(/<\//g, '<\\/')};\n`);
J
rm -rf tmp engine.wasm
