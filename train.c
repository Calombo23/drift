/* Trains the engine's network from selfplay output, on ordinary processor cores.
     cc -O3 -march=native -ffast-math train.c -o train -lm -lpthread
     ./train net.bin EPOCHS games1.txt games2.txt ...
   Half the positions are mirrored left to right each time, which stretches the data.
   Shape: 768 inputs -> 2 x 512 -> 1 of 8. A side's own view comes first.
   H is the width: NETWORK_WIDTH in network.drift must be the same. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <math.h>
#include <time.h>
#include <pthread.h>
#define H 512
#define B 8 /* output layers: which one depends on how many pieces are left */
#define T 2
#define BATCH 8192
#define SCALE 400.0f
#ifndef RESULT
#define RESULT 0.1f /* how much the game's result counts, next to the search score */
#endif
#define QA 255
#define QB 64
#define WMAX 1.98f
typedef struct { uint8_t n, sq[32], pc[16]; int16_t score; uint8_t black, res; } Pos;
#define PC(p, i) ((p)->pc[(i) >> 1] >> ((i) & 1) * 4 & 15)
typedef struct { float w[768][H], b[H], o[B][2][H], ob[B]; } Net;
#define N ((int)(sizeof(Net) / 4))
static Net net, m, v, grad[T]; static Pos *data; static size_t count, held; static double loss[T]; static uint32_t *order; static size_t from, upto; static uint8_t hit[T][768]; static float lr; static long step_;
static const char *P = "pnbrqkPNBRQK";
static uint64_t rs = 88172645463325252ULL; static uint64_t rnd(void) { rs ^= rs << 13; rs ^= rs >> 7; rs ^= rs << 17; return rs; }
static void load(const char *f) {
  FILE *h = fopen(f, "r"); if (!h) { perror(f); exit(1); }
  static size_t cap; char b[128], t; int s, r;
  while (fscanf(h, "%127s %c %d %d", b, &t, &s, &r) == 4) {
    if (count == cap) { cap = cap ? cap * 2 : 1 << 20; data = realloc(data, cap * sizeof(Pos)); }
    Pos *p = &data[count]; p->n = 0; int q = 0;
    for (char *c = b; *c; c++) if (*c <= '8') q += *c - '0'; else { int k = strchr(P, *c) - P; if (p->n < 32) { p->sq[p->n] = q ^ 56; if (p->n & 1) p->pc[p->n >> 1] |= k << 4; else p->pc[p->n >> 1] = k; p->n++; } q++; }
    if (q != 64) continue;
    p->black = t == 'b'; p->score = p->black ? -s : s; p->res = p->black ? 2 - r : r; count++;
  }
  fclose(h);
}
/* Row for a piece, seen by side `who` (0 White): its own pieces first, board flipped for Black */
static inline int row(int pc, int sq, int who) { int black = pc < 6; return ((black != who) * 6 + pc % 6) * 64 + (who ? sq ^ 56 : sq); }
static inline int part(const Pos *p) { return (p->n - 2) * B / 31; }
static float sig(float x) { return 1 / (1 + expf(-x)); }
static float run(const Pos *p, float a[2][H], int rows[2][32], int mirror) {
  const int z = part(p); float out = net.ob[z];
  for (int k = 0; k < 2; k++) {
    memcpy(a[k], net.b, sizeof net.b);
    for (int i = 0; i < p->n; i++) { int r = rows[k][i] = row(PC(p, i), p->sq[i] ^ mirror, p->black ^ k); const float *w = net.w[r]; for (int j = 0; j < H; j++) a[k][j] += w[j]; }
    float s = 0; for (int j = 0; j < H; j++) { float x = a[k][j] < 0 ? 0 : a[k][j] > 1 ? 1 : a[k][j]; s += x * x * net.o[z][k][j]; } out += s;
  }
  return out;
}
static float goal(const Pos *p) { return (1 - RESULT) * sig(p->score / SCALE) + RESULT * p->res / 2; }
static void *work(void *arg) {
  int t = (int)(intptr_t)arg; Net *g = &grad[t]; float a[2][H]; int rows[2][32]; loss[t] = 0;
  for (size_t i = from + t; i < upto; i += T) {
    const Pos *p = &data[order[i]]; float y = sig(run(p, a, rows, (i * 0x9E3779B97F4A7C15ULL ^ order[i] * step_ * 0xD6E8FEB86659FD93ULL) >> 63 ? 7 : 0)), e = y - goal(p), d = 2 * e * y * (1 - y); loss[t] += e * e; const int z = part(p); g->ob[z] += d;
    for (int k = 0; k < 2; k++) {
      float da[H];
      for (int j = 0; j < H; j++) { float x = a[k][j], c = x < 0 ? 0 : x > 1 ? 1 : x; g->o[z][k][j] += d * c * c; da[j] = x > 0 && x < 1 ? d * 2 * x * net.o[z][k][j] : 0; g->b[j] += da[j]; }
      for (int q = 0; q < p->n; q++) { hit[t][rows[k][q]] = 1; float *w = g->w[rows[k][q]]; for (int j = 0; j < H; j++) w[j] += da[j]; }
    }
  }
  return 0;
}
static void both(void *(*f)(void *)) { pthread_t th[T]; for (int t = 0; t < T; t++) pthread_create(&th[t], 0, f, (void *)(intptr_t)t); for (int t = 0; t < T; t++) pthread_join(th[t], 0); }
static void *adam(void *arg) {
  int t = (int)(intptr_t)arg; float *x = (float *)&net, *mm = (float *)&m, *vv = (float *)&v; float c1 = 1 - powf(0.9f, step_), c2 = 1 - powf(0.999f, step_), k = 1.0f / (upto - from);
  for (int i = N * t / T; i < N * (t + 1) / T; i++) {
    float g = 0; for (int u = 0; u < T; u++) { g += ((float *)&grad[u])[i]; ((float *)&grad[u])[i] = 0; } g *= k;
    mm[i] = 0.9f * mm[i] + 0.1f * g; vv[i] = 0.999f * vv[i] + 0.001f * g * g; x[i] -= lr * (mm[i] / c1) / (sqrtf(vv[i] / c2) + 1e-8f);
    if (x[i] > WMAX) x[i] = WMAX; if (x[i] < -WMAX) x[i] = -WMAX;
  }
  return 0;
}
static void save(const char *f) { /* 16-bit integers, in the order of struct Network in network.drift */
  FILE *h = fopen(f, "wb"); int16_t x;
  #define PUT(val, q) x = (int16_t)lrintf((val) * (q)), fwrite(&x, 2, 1, h)
  for (int i = 0; i < 768; i++) for (int j = 0; j < H; j++) PUT(net.w[i][j], QA);
  for (int j = 0; j < H; j++) PUT(net.b[j], QA); for (int z = 0; z < B; z++) for (int k = 0; k < 2; k++) for (int j = 0; j < H; j++) PUT(net.o[z][k][j], QB);
  for (int z = 0; z < B; z++) { int32_t ob = lrintf(net.ob[z] * QA * QB); fwrite(&ob, 4, 1, h); }
  fclose(h);
}
int main(int c, char **a) {
  if (c < 4) { puts("train net.bin EPOCHS games.txt ..."); return 1; }
  for (int i = 3; i < c; i++) load(a[i]); int epochs = atoi(a[2]);
  held = count / 50; if (held > 100000) held = 100000; size_t n = count - held; printf("%zu positions, last %zu kept aside for testing\n", count, held);
  if (n < BATCH) { printf("Too few positions: training needs at least %d, and millions to work well\n", BATCH); return 1; }
  order = malloc(n * sizeof *order); for (size_t i = 0; i < n; i++) order[i] = i;
  for (int i = 0; i < N; i++) ((float *)&net)[i] = ((rnd() >> 40) / (float)(1 << 24) - 0.5f) * 0.1f; for (int j = 0; j < H; j++) net.b[j] = 0.1f;
  long total = epochs * (n / BATCH);
  for (int e = 1; e <= epochs; e++) {
    time_t t0 = time(0); double sum = 0; for (size_t i = n - 1; i > 0; i--) { size_t j = rnd() % (i + 1); uint32_t t = order[i]; order[i] = order[j]; order[j] = t; }
    for (size_t b = 0; b + BATCH <= n; b += BATCH) { from = b; upto = b + BATCH; step_++; lr = 0.001f * (0.01f + 0.99f * 0.5f * (1 + cosf(3.14159f * step_ / total))); both(work); for (int t = 0; t < T; t++) sum += loss[t]; both(adam); }
    double test = 0; float ac[2][H]; int r[2][32]; for (size_t i = n; i < count; i++) { float d = sig(run(&data[i], ac, r, 0)) - goal(&data[i]); test += d * d; }
    printf("epoch %d: training error %.5f, on unseen positions %.5f, %lds\n", e, sum / (n / BATCH * BATCH), test / held, (long)(time(0) - t0)); fflush(stdout); save(a[1]);
  }
}
