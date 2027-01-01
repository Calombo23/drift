// drift speed: runs a program, looks a thousand times a second at which line it is on, and shows where the time goes
'use strict';
const fs = require('fs'), path = require('path'), { spawn, spawnSync } = require('child_process');

// Goes at the end of the C program. It writes the addresses it saw to a file when the program ends.
// On Windows a second thread stops the main one for a moment to look; on Linux a timer interrupts it.
const sampler = file => `
#define DR_SEEN 65536
static uint64_t dr_seen[DR_SEEN]; static volatile int dr_looks;
#ifdef _WIN32
static HANDLE dr_main_thread, dr_looker; static volatile LONG dr_enough;
static DWORD WINAPI dr_look(void *x) {
  HMODULE m = LoadLibraryA("winmm.dll"); if (m) { UINT (WINAPI *begin)(UINT) = (void *)GetProcAddress(m, "timeBeginPeriod"); if (begin) begin(1); }
  uint64_t base = (uint64_t)GetModuleHandleA(0);
  while (dr_looks < DR_SEEN && !dr_enough) {
    Sleep(1);
    CONTEXT c; memset(&c, 0, sizeof c); c.ContextFlags = CONTEXT_CONTROL;
    if (SuspendThread(dr_main_thread) == (DWORD)-1) continue;
    bool ok = GetThreadContext(dr_main_thread, &c); ResumeThread(dr_main_thread);
#ifdef __x86_64__
    if (ok) { dr_seen[dr_looks] = c.Rip - base + 0x140000000ull; dr_looks++; }
#endif
  }
  return 0;
}
#else
#include <errno.h>
#include <signal.h>
#include <ucontext.h>
#include <sys/syscall.h>
static void dr_look(int s, siginfo_t *i, void *u) {
  int e = errno; int at = dr_looks;
  if (at < DR_SEEN) {
#ifdef __x86_64__
    dr_seen[at] = ((ucontext_t *)u)->uc_mcontext.gregs[REG_RIP];
#elif defined(__aarch64__)
    dr_seen[at] = ((ucontext_t *)u)->uc_mcontext.pc;
#endif
    dr_looks = at + 1;
  }
  errno = e;
}
#endif
static void dr_looked(void) {
#ifdef _WIN32
  /* Stop looking first. If Windows closed that thread while it had us paused, nobody would wake us up again */
  InterlockedExchange(&dr_enough, 1); WaitForSingleObject(dr_looker, INFINITE);
#endif
  int n = dr_looks;
#ifdef _WIN32
  FILE *f = _wfopen(L${JSON.stringify(file)}, L"a"); /* folder names can have accents */
#else
  FILE *f = fopen(${JSON.stringify(file)}, "a");
#endif
  if (f) { for (int i = 0; i < n; i++) fprintf(f, "0x%llx\\n", (unsigned long long)dr_seen[i]); fclose(f); }
}
__attribute__((constructor)) static void dr_speed(void) {
  atexit(dr_looked);
#ifdef _WIN32
  DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &dr_main_thread, 0, 0, DUPLICATE_SAME_ACCESS);
  dr_looker = CreateThread(0, 1 << 20, dr_look, 0, 0, 0);
#else
  struct sigaction a; memset(&a, 0, sizeof a); a.sa_sigaction = dr_look; a.sa_flags = SA_SIGINFO | SA_RESTART; sigaction(SIGPROF, &a, 0);
  struct sigevent e; memset(&e, 0, sizeof e); e.sigev_notify = SIGEV_THREAD_ID; e.sigev_signo = SIGPROF;
#ifndef sigev_notify_thread_id
#define sigev_notify_thread_id _sigev_un._tid
#endif
  e.sigev_notify_thread_id = syscall(SYS_gettid);
  timer_t t; struct itimerspec w = { { 0, 1000003 }, { 0, 1000003 } };
  if (!timer_create(CLOCK_MONOTONIC, &e, &t)) timer_settime(t, 0, &w, 0);
#endif
}
`;

// A name people can recognise: "search think: drop" instead of f_think__drop_1_0
const SAID = { walk: 'going through the tree', look: 'going through the tree', worker: 'going through the tree', at: 'finding the nearest earlier position', apply: 'adding and subtracting rows' };
function title(c, names) {
  const id = names.get(c);
  if (!id) return null;
  const [a, b] = id.split('__');
  return b ? `${a}: ${SAID[b] ?? b}` : a;
}

// A chess engine without a command of its own to measure: let it think about a few positions
const THINK = ['startpos', 'fen r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', 'fen r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', 'fen 8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1'];
const think = exe => new Promise(done => {
  const p = spawn(exe, [], { stdio: ['pipe', 'pipe', 'ignore'] }); let i = 0, text = '';
  const next = () => p.stdin.write(i < THINK.length ? `position ${THINK[i++]}\ngo movetime 1500\n` : 'quit\n');
  const late = setTimeout(() => p.kill(), 30000); // an engine that never answers
  p.stdin.on('error', () => {}); p.on('error', () => done(1)); p.on('exit', c => { clearTimeout(late); done(c ?? 1); });
  p.stdout.on('data', d => { text += String(d).replace(/\r/g, ''); while (/^bestmove.*\n/m.test(text)) { text = text.replace(/^[^]*?bestmove.*\n/, ''); next(); } });
  next();
});

async function run(src, exe, args, file, names, sources) {
  const engine = !args.length && sources.has('uci.drift');
  const began = Date.now(); let n = 0, runs = 0;
  const count = () => { try { return fs.readFileSync(file, 'utf8').split('\n').length - 1; } catch { return 0; } };
  // Short programs run several times, until there is enough to go by
  for (let before = 0; n < 3000 && Date.now() - began < 12000; before = n) {
    const r = engine ? { status: await think(exe) } : spawnSync(exe, args, { stdio: ['ignore', 'ignore', 'inherit'] }); runs++;
    if (r.error || r.status) return { wrong: `The program stopped with an error${r.status ? ` (${r.status})` : ''}` };
    n = count();
    if (engine) break;
    if (runs >= 3 && n < 15 || runs > 400) break;
    if (n === before && runs > 20) break;
  }
  if (n < 100) return { wrong: 'This program ends too quickly to measure. Give it more to do, such as:  speed engine.drift bench' };
  const tool = spawnSync('addr2line', ['-e', exe, '-f', '-i', '-a', `@${file}`], { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (tool.error || tool.status) return { wrong: 'This needs addr2line, which comes with gcc' };
  // For each address: the innermost line first, then where that was called from. Take the first one that is Drift code
  const fns = new Map(), lines = new Map(), add = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
  let total = 0;
  for (const part of tool.stdout.replace(/\r/g, '').split(/^0x[0-9a-f]+\n/m).slice(1)) {
    const l = part.trim().split('\n'); let found = false; total++;
    for (let i = 0; i + 1 < l.length; i += 2) {
      const at = /([^/\\]+\.drift)(?:~([^:]*))?:(\d+)/.exec(l[i + 1]);
      if (!at) continue;
      const name = title(l[i].replace(/\.(constprop|isra|part|cold|lto_priv).*$/, ''), names) ?? 'starting up';
      if (!at[2]) add(lines, `${at[1]}:${at[3]}`); // the parts of a search are not lines anyone wrote
      add(fns, at[2] ? `${name.split(':')[0]}: ${at[2]}` : name); found = true; break;
    }
    // clang gives some instructions no line: then at least the function is known
    const own = l.filter((_, i) => i % 2 === 0).map(x => title(x.replace(/\.(constprop|isra|part|cold|lto_priv).*$/, ''), names)).find(Boolean);
    if (!found) add(fns, own ?? '(the system: memory, clock, printing)');
  }
  const out = [], share = x => `${(x / total * 100).toFixed(1).padStart(5)}%`, top = (m, k) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).filter(x => x[1] / total >= 0.005);
  out.push(`Where the time goes in ${path.basename(src)}${args.length ? ' ' + args.join(' ') : ''}${engine ? ', thinking about 4 positions' : ''}: ${total} looks${runs > 1 ? ` in ${runs} runs` : ''}`, '', 'By function');
  for (const [k, v] of top(fns, 12)) out.push(`${share(v)}  ${k}`);
  out.push('', 'By line');
  const rows = top(lines, 12), w = Math.max(0, ...rows.map(r => r[0].length));
  for (const [k, v] of rows) {
    const [f, l] = [k.slice(0, k.lastIndexOf(':')), +k.slice(k.lastIndexOf(':') + 1)], text = (sources.get(f)?.split('\n')[l - 1] ?? '').trim();
    out.push(`${share(v)}  ${k.padEnd(w)}  ${text.length > 76 ? text.slice(0, 73) + '...' : text}`);
  }
  out.push('', 'Making a line that takes 5% twice as fast makes the program about 2.5% faster, so start at the top.');
  return { text: out.join('\n') };
}
module.exports = { sampler, run };
