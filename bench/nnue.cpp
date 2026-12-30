// Same work as nnue.drift, with hand-written SIMD intrinsics
#include <immintrin.h>
#include <cstdint>
#include <cstdio>
#include <ctime>
constexpr int H = 1024;
alignas(64) int16_t W[768][H], OUT[2][H];
struct alignas(64) Acc { int16_t us[H], them[H]; };
#ifdef __AVX512BW__
constexpr int L = 32;
static void upd(const int16_t* a, const int16_t* p, const int16_t* m, int16_t* o) {
  for (int i = 0; i < H; i += L) _mm512_store_si512(o + i, _mm512_sub_epi16(_mm512_add_epi16(_mm512_load_si512(a + i), _mm512_load_si512(p + i)), _mm512_load_si512(m + i)));
}
static int dot(const int16_t* a, const int16_t* w) {
  __m512i s0 = _mm512_setzero_si512(), s1 = s0, lo = s0, hi = _mm512_set1_epi16(255);
  for (int i = 0; i < H; i += 2 * L) {
    __m512i x = _mm512_min_epi16(_mm512_max_epi16(_mm512_load_si512(a + i), lo), hi), y = _mm512_min_epi16(_mm512_max_epi16(_mm512_load_si512(a + i + L), lo), hi);
    s0 = _mm512_add_epi32(s0, _mm512_madd_epi16(_mm512_mullo_epi16(x, _mm512_load_si512(w + i)), x));
    s1 = _mm512_add_epi32(s1, _mm512_madd_epi16(_mm512_mullo_epi16(y, _mm512_load_si512(w + i + L)), y));
  }
  return _mm512_reduce_add_epi32(_mm512_add_epi32(s0, s1));
}
#else
#error needs AVX-512
#endif
int main() {
  uint32_t r = 12345;
  for (int i = 0; i < 768; i++) for (int j = 0; j < H; j++) { r = r * 1103515245 + 12345; W[i][j] = int(r >> 16 & 63) - 32; if (i < 2) OUT[i][j] = int(r >> 20 & 127) - 64; }
  static Acc st[64];
  for (int j = 0; j < H; j++) st[0].us[j] = st[0].them[j] = 100;
  int64_t check = 0; const int N = 4000000; timespec a, b; clock_gettime(CLOCK_MONOTONIC, &a);
  for (int i = 0; i < N; i++) {
    int p = i & 62, f = i * 7 % 768, d = i * 13 % 768;
    upd(st[p].us, W[d], W[f], st[p + 1].us); upd(st[p].them, W[d ^ 56], W[f ^ 56], st[p + 1].them);
    check += dot(st[p + 1].us, OUT[0]) + dot(st[p + 1].them, OUT[1]);
  }
  clock_gettime(CLOCK_MONOTONIC, &b); double ms = (b.tv_sec - a.tv_sec) * 1e3 + (b.tv_nsec - a.tv_nsec) / 1e6;
  printf("check %lld  %.0f thousand update+evaluate per second\n", (long long)check, N / ms);
}
