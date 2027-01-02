// Checks files away from the window, so typing never waits
const { parentPort } = require('worker_threads'), fs = require('fs'), path = require('path');
const own = path.join(__dirname, 'driftc.js'), { inspect } = require(fs.existsSync(own) ? own : '../../driftc.js');
parentPort.on('message', ({ id, file, text }) => {
  try { parentPort.postMessage({ id, info: inspect(file, text) }); } catch (e) { parentPort.postMessage({ id, error: String(e.stack || e) }); }
});
