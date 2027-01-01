/* The "drift" command: the compiler (driftc.js, match.js) inside one program, so nobody needs Node.js.
   QuickJS runs the JavaScript. This file gives it files, programs and time; host.js makes those look like Node's.
   Built by release/kit.js. */
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdbool.h>
#include <stdint.h>
#include <errno.h>
#include <time.h>
#include <pthread.h>
#include <sys/stat.h>
#include "quickjs.h"
#include "drift_js.h" /* made by kit.js: const unsigned char drift_js[], const size_t drift_js_size */
#ifdef _WIN32
#include <windows.h>
#include <shellapi.h>
#include <io.h>
#include <fcntl.h>
#include <direct.h>
#else
#include <unistd.h>
#include <fcntl.h>
#include <signal.h>
#include <dirent.h>
#include <sys/wait.h>
extern char **environ;
#endif

typedef JSValueConst V;
#define FN(name) static JSValue name(JSContext *c, V self, int n, V *a)
static JSValue oops(JSContext *c, const char *what) { return JS_ThrowInternalError(c, "%s", what); }

#ifdef _WIN32
/* Windows wants UTF-16, JavaScript gives UTF-8 */
static wchar_t *wide(const char *s) { int n = MultiByteToWideChar(CP_UTF8, 0, s, -1, 0, 0); wchar_t *w = malloc(n * sizeof *w); MultiByteToWideChar(CP_UTF8, 0, s, -1, w, n); return w; }
static char *narrow(const wchar_t *w) { int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, 0, 0, 0, 0); char *s = malloc(n); WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, 0, 0); return s; }
static FILE *open_file(const char *p, const char *mode) { wchar_t *w = wide(p), *m = wide(mode); FILE *f = _wfopen(w, m); free(w); free(m); return f; }
#else
#define open_file fopen
#endif

/* ---------------------------------------------------------------- files */
static char *read_all(FILE *f, size_t *size) {
  size_t n = 0, room = 1 << 16; char *b = malloc(room + 1);
  for (size_t k; (k = fread(b + n, 1, room - n, f)) > 0; ) { n += k; if (n == room) b = realloc(b, (room *= 2) + 1); }
  b[n] = 0; *size = n; return b;
}
/* read(path, asText) -> text, ArrayBuffer, or null if it can't be read */
FN(h_read) {
  const char *p = JS_ToCString(c, a[0]); if (!p) return JS_EXCEPTION;
  FILE *f = open_file(p, "rb"); JS_FreeCString(c, p);
  if (!f) return JS_NULL;
  size_t size; char *b = read_all(f, &size); fclose(f);
  JSValue r = JS_ToBool(c, a[1]) ? JS_NewStringLen(c, b, size) : JS_NewArrayBufferCopy(c, (uint8_t *)b, size);
  free(b); return r;
}
/* write(path, text) -> did it work */
FN(h_write) {
  const char *p = JS_ToCString(c, a[0]); size_t size; const char *s = JS_ToCStringLen(c, &size, a[1]);
  FILE *f = p && s ? open_file(p, "wb") : 0; bool ok = f && fwrite(s, 1, size, f) == size;
  if (f && fclose(f)) ok = false;
  JS_FreeCString(c, p); JS_FreeCString(c, s); return JS_NewBool(c, ok);
}
/* print(text, to stderr?) */
FN(h_print) {
  size_t size; const char *s = JS_ToCStringLen(c, &size, a[0]); if (!s) return JS_EXCEPTION;
  FILE *f = JS_ToBool(c, a[1]) ? stderr : stdout; fwrite(s, 1, size, f); fflush(f); JS_FreeCString(c, s); return JS_UNDEFINED;
}
/* kind(path) -> 0 nothing there, 1 file, 2 folder */
FN(h_kind) {
  const char *p = JS_ToCString(c, a[0]); if (!p) return JS_EXCEPTION; int k = 0;
#ifdef _WIN32
  wchar_t *w = wide(p); DWORD t = GetFileAttributesW(w); free(w);
  if (t != INVALID_FILE_ATTRIBUTES) k = t & FILE_ATTRIBUTE_DIRECTORY ? 2 : 1;
#else
  struct stat s; if (!stat(p, &s)) k = S_ISDIR(s.st_mode) ? 2 : 1;
#endif
  JS_FreeCString(c, p); return JS_NewInt32(c, k);
}
FN(h_mkdir) {
  const char *p = JS_ToCString(c, a[0]); if (!p) return JS_EXCEPTION;
#ifdef _WIN32
  wchar_t *w = wide(p); bool ok = CreateDirectoryW(w, 0); free(w);
#else
  bool ok = !mkdir(p, 0700);
#endif
  JS_FreeCString(c, p); return JS_NewBool(c, ok);
}
/* Removes a folder and everything in it. Links are removed, not followed */
#ifdef _WIN32
static void sweep(const wchar_t *dir) {
  wchar_t p[2048]; WIN32_FIND_DATAW d; _snwprintf(p, 2047, L"%ls\\*", dir); p[2047] = 0;
  HANDLE h = FindFirstFileW(p, &d);
  if (h != INVALID_HANDLE_VALUE) {
    do {
      if (!wcscmp(d.cFileName, L".") || !wcscmp(d.cFileName, L"..")) continue;
      _snwprintf(p, 2047, L"%ls\\%ls", dir, d.cFileName); p[2047] = 0;
      if (d.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY && !(d.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) sweep(p); else DeleteFileW(p);
    } while (FindNextFileW(h, &d));
    FindClose(h);
  }
  RemoveDirectoryW(dir);
}
#else
static void sweep(const char *dir) {
  DIR *d = opendir(dir); struct dirent *e; char p[4096]; struct stat s;
  if (d) {
    while ((e = readdir(d))) {
      if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
      if (snprintf(p, sizeof p, "%s/%s", dir, e->d_name) >= (int)sizeof p) continue;
      if (!lstat(p, &s) && S_ISDIR(s.st_mode)) sweep(p); else unlink(p);
    }
    closedir(d);
  }
  rmdir(dir);
}
#endif
FN(h_sweep) {
  const char *p = JS_ToCString(c, a[0]); if (!p) return JS_EXCEPTION;
#ifdef _WIN32
  wchar_t *w = wide(p); sweep(w); free(w);
#else
  sweep(p);
#endif
  JS_FreeCString(c, p); return JS_UNDEFINED;
}
FN(h_cwd) {
#ifdef _WIN32
  wchar_t w[4096]; if (!_wgetcwd(w, 4096)) return oops(c, "no current folder"); char *s = narrow(w);
#else
  char *s = getcwd(0, 0); if (!s) return oops(c, "no current folder");
#endif
  JSValue r = JS_NewString(c, s); free(s); return r;
}
/* Where this program itself is */
FN(h_self) {
#ifdef _WIN32
  wchar_t w[4096]; DWORD k = GetModuleFileNameW(0, w, 4095); w[k] = 0; char *s = narrow(w);
  JSValue r = JS_NewString(c, s); free(s); return r;
#else
  char s[4096]; ssize_t k = readlink("/proc/self/exe", s, sizeof s - 1); if (k < 0) k = 0; s[k] = 0; return JS_NewString(c, s);
#endif
}
/* env(name) -> text or undefined;  env(name, value) sets it */
FN(h_env) {
  const char *k = JS_ToCString(c, a[0]); if (!k) return JS_EXCEPTION; JSValue r = JS_UNDEFINED;
  const char *v = n > 1 ? JS_ToCString(c, a[1]) : 0;
#ifdef _WIN32
  wchar_t *wk = wide(k);
  if (v) { wchar_t *wv = wide(v); SetEnvironmentVariableW(wk, wv); free(wv); }
  else { DWORD z = GetEnvironmentVariableW(wk, 0, 0); if (z) { wchar_t *wv = malloc(z * sizeof *wv); GetEnvironmentVariableW(wk, wv, z); char *s = narrow(wv); r = JS_NewString(c, s); free(s); free(wv); } }
  free(wk);
#else
  if (v) setenv(k, v, 1); else { const char *s = getenv(k); if (s) r = JS_NewString(c, s); }
#endif
  JS_FreeCString(c, k); if (v) JS_FreeCString(c, v); return r;
}
static double now_ms(void) {
#ifdef _WIN32
  LARGE_INTEGER t, f; QueryPerformanceCounter(&t); QueryPerformanceFrequency(&f); return t.QuadPart * 1000.0 / f.QuadPart;
#else
  struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
#endif
}
FN(h_ms) { return JS_NewFloat64(c, now_ms()); }
FN(h_exit) { int32_t k = 0; JS_ToInt32(c, &k, a[0]); fflush(stdout); fflush(stderr); exit(k); }

/* ---------------------------------------------------------------- programs */
/* One list for all running programs: what they printed and when they ended, filled by a thread for each */
typedef struct Event { int id; char *text; size_t size; int code; struct Event *next; } Event;
static Event *first_event, **last_event = &first_event;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t more = PTHREAD_COND_INITIALIZER;
typedef struct { int id;
#ifdef _WIN32
  HANDLE process, in, out;
#else
  pid_t process; int in, out;
#endif
  bool ended; } Program;
#define MOST 4096
static Program *programs[MOST]; static int n_programs;

static void report_event(int id, char *text, size_t size, int code) {
  Event *e = malloc(sizeof *e); *e = (Event){ id, text, size, code, 0 };
  pthread_mutex_lock(&lock); if (!text) programs[id % MOST]->ended = true; *last_event = e; last_event = &e->next; pthread_cond_signal(&more); pthread_mutex_unlock(&lock);
}
/* JavaScript list of texts -> C list, with a 0 at the end */
static char **texts(JSContext *c, V list, int *count) {
  int32_t n = 0; JSValue l = JS_GetPropertyStr(c, list, "length"); JS_ToInt32(c, &n, l); JS_FreeValue(c, l);
  char **r = calloc(n + 1, sizeof *r);
  for (int i = 0; i < n; i++) { JSValue v = JS_GetPropertyUint32(c, list, i); const char *s = JS_ToCString(c, v); r[i] = strdup(s ? s : ""); JS_FreeCString(c, s); JS_FreeValue(c, v); }
  *count = n; return r;
}
static void free_texts(char **l, int n) { for (int i = 0; i < n; i++) free(l[i]); free(l); }

#ifdef _WIN32
/* Windows programs get one line, not a list. These are the rules they use to split it again */
static wchar_t *one_line(char **l, int n) {
  size_t room = 1; for (int i = 0; i < n; i++) room += 2 * strlen(l[i]) + 3;
  char *s = malloc(room), *p = s;
  for (int i = 0; i < n; i++) {
    if (i) *p++ = ' ';
    if (*l[i] && !strpbrk(l[i], " \t\n\"")) { strcpy(p, l[i]); p += strlen(p); continue; }
    *p++ = '"';
    for (const char *q = l[i]; ; q++) {
      int slashes = 0; while (*q == '\\') { slashes++; q++; }
      if (!*q) { while (slashes--) { *p++ = '\\'; *p++ = '\\'; } break; }
      if (*q == '"') { slashes = 2 * slashes + 1; }
      while (slashes-- > 0) *p++ = '\\';
      *p++ = *q;
    }
    *p++ = '"';
  }
  *p = 0; wchar_t *w = wide(s); free(s); return w;
}
static HANDLE ours(HANDLE h) { SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0); return h; }
static bool begin(char **l, int n, HANDLE in, HANDLE out, HANDLE err, HANDLE *process) {
  STARTUPINFOW s = { .cb = sizeof s, .dwFlags = STARTF_USESTDHANDLES, .hStdInput = in, .hStdOutput = out, .hStdError = err }; PROCESS_INFORMATION p;
  wchar_t *line = one_line(l, n); fflush(stdout); fflush(stderr);
  bool ok = CreateProcessW(0, line, 0, 0, TRUE, 0, 0, 0, &s, &p); free(line);
  if (ok) { CloseHandle(p.hThread); *process = p.hProcess; }
  return ok;
}
static HANDLE nowhere(DWORD how) { SECURITY_ATTRIBUTES s = { sizeof s, 0, TRUE }; return CreateFileW(L"NUL", how, FILE_SHARE_READ | FILE_SHARE_WRITE, &s, OPEN_EXISTING, 0, 0); }
#else
static bool begin(char **l, int n, int in, int out, int err, pid_t *process) {
  /* A pipe that closes by itself if the program starts, and carries the reason if it doesn't */
  int why[2]; if (pipe(why)) return false; fcntl(why[0], F_SETFD, FD_CLOEXEC); fcntl(why[1], F_SETFD, FD_CLOEXEC);
  fflush(stdout); fflush(stderr);
  pid_t p = fork();
  if (!p) { signal(SIGPIPE, SIG_DFL); dup2(in, 0); dup2(out, 1); dup2(err, 2); execvp(l[0], l); int e = errno; if (write(why[1], &e, sizeof e)) {} _exit(127); }
  close(why[1]); int e = 0; bool ok = p > 0 && read(why[0], &e, sizeof e) <= 0; close(why[0]);
  if (!ok && p > 0) waitpid(p, 0, 0);
  *process = p; return ok;
}
static int ended_with(int s) { return WIFEXITED(s) ? WEXITSTATUS(s) : 128 + WTERMSIG(s); }
#endif

/* run(list, keep what it prints?, show errors?) -> null if it can't start, or [code, printed, errors]. Waits for the end */
FN(h_run) {
  int count; char **l = texts(c, a[0], &count); int keep = 0, show = 0; JS_ToInt32(c, &keep, a[1]); JS_ToInt32(c, &show, a[2]); /* 0 throw away, 1 keep, 2 on the screen */
  FILE *out = tmpfile(), *err = tmpfile(); int code = -1; bool ok = out && err;
#ifdef _WIN32
  /* tmpfile() needs rights on C:\ in old versions of Windows, so make our own */
  wchar_t dir[MAX_PATH + 1], name[2][MAX_PATH + 1]; HANDLE f[2]; SECURITY_ATTRIBUTES s = { sizeof s, 0, TRUE };
  if (out) fclose(out); if (err) fclose(err); GetTempPathW(MAX_PATH, dir); ok = true;
  for (int i = 0; i < 2; i++) { GetTempFileNameW(dir, L"dri", 0, name[i]); f[i] = CreateFileW(name[i], GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, &s, CREATE_ALWAYS, FILE_ATTRIBUTE_TEMPORARY, 0); ok &= f[i] != INVALID_HANDLE_VALUE; }
  HANDLE p = 0, none = nowhere(GENERIC_READ | GENERIC_WRITE);
  HANDLE so = keep == 1 ? f[0] : keep == 2 ? GetStdHandle(STD_OUTPUT_HANDLE) : none, se = show == 1 ? f[1] : show == 2 ? GetStdHandle(STD_ERROR_HANDLE) : none;
  ok = ok && begin(l, count, keep == 2 ? GetStdHandle(STD_INPUT_HANDLE) : none, so, se, &p);
  if (ok) { DWORD k; WaitForSingleObject(p, INFINITE); GetExitCodeProcess(p, &k); code = (int)k; CloseHandle(p); }
  CloseHandle(none); CloseHandle(f[0]); CloseHandle(f[1]);
  out = _wfopen(name[0], L"rb"); err = _wfopen(name[1], L"rb");
#else
  int none = open("/dev/null", O_RDWR | O_CLOEXEC); pid_t p = 0;
  ok = ok && begin(l, count, keep == 2 ? 0 : none, keep == 1 ? fileno(out) : keep == 2 ? 1 : none, show == 1 ? fileno(err) : show == 2 ? 2 : none, &p);
  if (ok) { int s; while (waitpid(p, &s, 0) < 0 && errno == EINTR) {} code = ended_with(s); }
  close(none); if (out) rewind(out); if (err) rewind(err);
#endif
  JSValue r = JS_NULL;
  if (ok) {
    r = JS_NewArray(c); JS_SetPropertyUint32(c, r, 0, JS_NewInt32(c, code));
    for (int i = 0; i < 2; i++) { FILE *x = i ? err : out; size_t size = 0; char *b = x ? read_all(x, &size) : 0; JS_SetPropertyUint32(c, r, 1 + i, JS_NewStringLen(c, b ? b : "", size)); free(b); }
  }
  if (out) fclose(out); if (err) fclose(err);
#ifdef _WIN32
  DeleteFileW(name[0]); DeleteFileW(name[1]);
#endif
  free_texts(l, count); return r;
}

static void *listen_to(void *x) {
  Program *p = x; char b[65536]; int code = 0;
#ifdef _WIN32
  for (DWORD k; ReadFile(p->out, b, sizeof b, &k, 0) && k; ) { char *t = malloc(k); memcpy(t, b, k); report_event(p->id, t, k, 0); }
  CloseHandle(p->out); WaitForSingleObject(p->process, INFINITE); DWORD k; GetExitCodeProcess(p->process, &k); code = (int)k;
#else
  for (ssize_t k; (k = read(p->out, b, sizeof b)) > 0 || (k < 0 && errno == EINTR); ) if (k > 0) { char *t = malloc(k); memcpy(t, b, k); report_event(p->id, t, k, 0); }
  close(p->out); int s = 0; while (waitpid(p->process, &s, 0) < 0 && errno == EINTR) {} code = ended_with(s);
#endif
  report_event(p->id, 0, 0, code); return 0;
}
/* start(list) -> its number, or -1 if it can't start. Runs side by side with us */
FN(h_start) {
  int id = n_programs; Program *old = programs[id % MOST];
  if (old && !old->ended) return oops(c, "too many programs running");
  int count; char **l = texts(c, a[0], &count); Program *p = calloc(1, sizeof *p); p->id = id; bool ok;
#ifdef _WIN32
  HANDLE in, out; SECURITY_ATTRIBUTES s = { sizeof s, 0, TRUE };
  CreatePipe(&in, &p->in, &s, 1 << 16); CreatePipe(&p->out, &out, &s, 1 << 16); ours(p->in); ours(p->out);
  HANDLE none = nowhere(GENERIC_WRITE); ok = begin(l, count, in, out, none, &p->process); CloseHandle(in); CloseHandle(out); CloseHandle(none);
  if (!ok) { CloseHandle(p->in); CloseHandle(p->out); }
#else
  int in[2], out[2], none = open("/dev/null", O_RDWR | O_CLOEXEC); if (pipe(in) || pipe(out)) return oops(c, "no pipes left");
  for (int i = 0; i < 2; i++) { fcntl(in[i], F_SETFD, FD_CLOEXEC); fcntl(out[i], F_SETFD, FD_CLOEXEC); }
  ok = begin(l, count, in[0], out[1], none, &p->process); close(in[0]); close(out[1]); close(none); p->in = in[1]; p->out = out[0];
  if (!ok) { close(p->in); close(p->out); }
#endif
  free_texts(l, count); if (!ok) { free(p); return JS_NewInt32(c, -1); }
#ifdef _WIN32
  if (old) CloseHandle(old->process);
#endif
  free(old); programs[id % MOST] = p; n_programs++;
  pthread_t t; pthread_attr_t at; pthread_attr_init(&at); pthread_attr_setdetachstate(&at, PTHREAD_CREATE_DETACHED); pthread_attr_setstacksize(&at, 1 << 20); pthread_create(&t, &at, listen_to, p);
  return JS_NewInt32(c, id);
}
static Program *find(JSContext *c, V v) { int32_t id = -1; JS_ToInt32(c, &id, v); return id >= 0 && id < n_programs && programs[id % MOST]->id == id ? programs[id % MOST] : 0; }
/* send(number, text). A program that has ended just doesn't hear it */
FN(h_send) {
  Program *p = find(c, a[0]); size_t size; const char *s = JS_ToCStringLen(c, &size, a[1]); if (!s) return JS_EXCEPTION;
  pthread_mutex_lock(&lock); bool live = p && !p->ended; pthread_mutex_unlock(&lock);
  if (live) {
#ifdef _WIN32
    DWORD k; WriteFile(p->in, s, size, &k, 0);
#else
    for (size_t i = 0; i < size; ) { ssize_t k = write(p->in, s + i, size - i); if (k < 0 && errno != EINTR) break; if (k > 0) i += k; }
#endif
  }
  JS_FreeCString(c, s); return JS_UNDEFINED;
}
FN(h_kill) {
  Program *p = find(c, a[0]); if (!p) return JS_UNDEFINED;
  pthread_mutex_lock(&lock);
  if (!p->ended) {
#ifdef _WIN32
    TerminateProcess(p->process, 1);
#else
    kill(p->process, SIGKILL);
#endif
  }
  pthread_mutex_unlock(&lock); return JS_UNDEFINED;
}
/* done(number): it ended and nobody needs it any more */
FN(h_done) {
  Program *p = find(c, a[0]);
#ifdef _WIN32
  if (p) { CloseHandle(p->in); p->in = 0; }
#else
  if (p) { close(p->in); p->in = -1; }
#endif
  return JS_UNDEFINED;
}
/* wait(ms) -> list of [number, text] and [number, null, code]. Gives up after ms; below 0 never */
FN(h_wait) {
  double ms = 0; JS_ToFloat64(c, &ms, a[0]); JSValue r = JS_NewArray(c); int k = 0;
  struct timespec t; clock_gettime(CLOCK_REALTIME, &t);
  if (ms > 0) { int64_t ns = t.tv_nsec + (int64_t)(ms * 1e6); t.tv_sec += ns / 1000000000; t.tv_nsec = ns % 1000000000; }
  pthread_mutex_lock(&lock);
  while (!first_event && ms != 0) if (ms < 0) pthread_cond_wait(&more, &lock); else if (pthread_cond_timedwait(&more, &lock, &t)) break;
  Event *e = first_event; first_event = 0; last_event = &first_event; pthread_mutex_unlock(&lock);
  while (e) {
    JSValue x = JS_NewArray(c); JS_SetPropertyUint32(c, x, 0, JS_NewInt32(c, e->id)); JS_SetPropertyUint32(c, x, 1, e->text ? JS_NewStringLen(c, e->text, e->size) : JS_NULL); JS_SetPropertyUint32(c, x, 2, JS_NewInt32(c, e->code));
    JS_SetPropertyUint32(c, r, k++, x); Event *next = e->next; free(e->text); free(e); e = next;
  }
  return r;
}

/* ---------------------------------------------------------------- start */
static int complain(JSContext *c) {
  JSValue e = JS_GetException(c), st = JS_GetPropertyStr(c, e, "stack"); const char *s = JS_ToCString(c, e), *t = JS_IsUndefined(st) ? 0 : JS_ToCString(c, st);
  fprintf(stderr, "Drift itself has a problem. Please report it at https://github.com/Calombo23/drift/issues\n%s\n%s", s ? s : "", t ? t : ""); return 1;
}
typedef struct { int n; char **list; int code; } Start;
static void *run_drift(void *x) {
  Start *st = x; JSRuntime *rt = JS_NewRuntime(); JS_SetMaxStackSize(rt, 200 << 20); JSContext *c = JS_NewContext(rt); st->code = 0;
  JSValue g = JS_GetGlobalObject(c), h = JS_NewObject(c), args = JS_NewArray(c);
  static const struct { const char *name; JSCFunction *f; int n; } F[] = { { "read", h_read, 2 }, { "write", h_write, 2 }, { "print", h_print, 2 }, { "kind", h_kind, 1 }, { "mkdir", h_mkdir, 1 }, { "sweep", h_sweep, 1 }, { "cwd", h_cwd, 0 }, { "self", h_self, 0 },
    { "env", h_env, 1 }, { "ms", h_ms, 0 }, { "exit", h_exit, 1 }, { "run", h_run, 3 }, { "start", h_start, 1 }, { "send", h_send, 2 }, { "kill", h_kill, 1 }, { "done", h_done, 1 }, { "wait", h_wait, 1 } };
  for (size_t i = 0; i < sizeof F / sizeof *F; i++) JS_SetPropertyStr(c, h, F[i].name, JS_NewCFunction(c, F[i].f, F[i].name, F[i].n));
  for (int i = 1; i < st->n; i++) JS_SetPropertyUint32(c, args, i - 1, JS_NewString(c, st->list[i]));
  JS_SetPropertyStr(c, h, "args", args);
#ifdef _WIN32
  JS_SetPropertyStr(c, h, "windows", JS_TRUE);
#else
  JS_SetPropertyStr(c, h, "windows", JS_FALSE);
#endif
#if defined(__aarch64__)
  JS_SetPropertyStr(c, h, "arch", JS_NewString(c, "arm64"));
#else
  JS_SetPropertyStr(c, h, "arch", JS_NewString(c, "x64"));
#endif
  JS_SetPropertyStr(c, g, "host", h);
  JSValue r = JS_Eval(c, (const char *)drift_js, drift_js_size, "drift", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(r)) st->code = complain(c);
  else { /* the event loop is in host.js. It says when there is nothing left to do */
    JSValue turn = JS_GetPropertyStr(c, g, "turn");
    for (bool go = true; go && !st->code; ) {
      JSContext *w; int k; while ((k = JS_ExecutePendingJob(rt, &w)) > 0) {}
      if (k < 0) { st->code = complain(w); break; }
      JSValue v = JS_Call(c, turn, JS_UNDEFINED, 0, 0);
      if (JS_IsException(v)) st->code = complain(c);
      go = JS_ToBool(c, v) || JS_IsJobPending(rt); JS_FreeValue(c, v);
    }
  }
  fflush(stdout); return 0;
}
int main(int n, char **list) {
#ifdef _WIN32
  SetConsoleOutputCP(CP_UTF8); _setmode(1, _O_BINARY); _setmode(2, _O_BINARY);
  int k; wchar_t **w = CommandLineToArgvW(GetCommandLineW(), &k); list = calloc(k + 1, sizeof *list); n = k;
  for (int i = 0; i < k; i++) list[i] = narrow(w[i]);
#else
  signal(SIGPIPE, SIG_IGN);
#endif
  /* big programs nest deeply, so give the compiler plenty of stack */
  Start s = { n, list, 0 }; pthread_t t; pthread_attr_t a; pthread_attr_init(&a); pthread_attr_setstacksize(&a, 256 << 20);
  if (pthread_create(&t, &a, run_drift, &s)) { fprintf(stderr, "Not enough memory\n"); return 1; }
  pthread_join(t, 0); return s.code;
}
