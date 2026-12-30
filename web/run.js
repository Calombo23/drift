// Runs the engine once: text in, text out. A small stand-in for the operating system.
async function runEngine(module, input, onLine) {
  const inBytes = new TextEncoder().encode(input), dec = new TextDecoder();
  let at = 0, mem, buf = '';
  const dv = () => new DataView(mem.buffer), DONE = {};
  const known = {
    fd_write(fd, iov, n, out) {
      const d = dv(); let total = 0;
      for (let i = 0; i < n; i++) { const p = d.getUint32(iov + 8 * i, true), l = d.getUint32(iov + 8 * i + 4, true); buf += dec.decode(new Uint8Array(mem.buffer, p, l)); total += l; }
      let k; while ((k = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, k)); buf = buf.slice(k + 1); }
      d.setUint32(out, total, true); return 0;
    },
    fd_read(fd, iov, n, out) {
      const d = dv(), p = d.getUint32(iov, true), l = Math.min(d.getUint32(iov + 4, true), inBytes.length - at);
      new Uint8Array(mem.buffer, p, l).set(inBytes.subarray(at, at + l)); at += l; d.setUint32(out, l, true); return 0;
    },
    clock_time_get(id, precision, out) { dv().setBigUint64(out, BigInt(Math.round(performance.now() * 1e6)), true); return 0; },
    fd_fdstat_get(fd, out) { new Uint8Array(mem.buffer, out, 24).fill(0); dv().setUint8(out, 2); return 0; },
    args_sizes_get(a, b) { dv().setUint32(a, 0, true); dv().setUint32(b, 0, true); return 0; },
    environ_sizes_get(a, b) { dv().setUint32(a, 0, true); dv().setUint32(b, 0, true); return 0; },
    args_get: () => 0, environ_get: () => 0, fd_close: () => 0, fd_seek: () => 70, fd_prestat_get: () => 8,
    proc_exit() { throw DONE; },
  };
  const imports = {};
  for (const { module: m, name } of WebAssembly.Module.imports(module)) (imports[m] ??= {})[name] = known[name] ?? (() => 52);
  const inst = await WebAssembly.instantiate(module, imports);
  mem = inst.exports.memory;
  try { inst.exports._start(); } catch (e) { if (e !== DONE) throw e; }
}
