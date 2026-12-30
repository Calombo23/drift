// Hand-written C++ using the same algorithm and board layout as chess.drift
#include <immintrin.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cctype>
#include <ctime>
#include <initializer_list>
using U = uint64_t;
enum { P, N, B, R, Q, K, NONE };
constexpr U FA = 0x0101010101010101ULL, FH = FA << 7, R1 = 0xFF;
struct Board { U pc[6], sd[2], key; uint8_t at[64], ep, castle, turn, fifty; };
struct Moves { int n; uint16_t m[256]; };
static U PA[2][64], NA[64], KA[64], BTW[64][64], LINE[64][64], MAIN[64], ANTI[64], UD[64], RM[64], BM[64], SL[107648], Z[2][6][64], ZC[16], ZE[65], ZT;
static uint32_t RO[64], BO[64]; static uint8_t KEEP[64];
static U bit(int s) { return 1ULL << s; } static int lsb(U b) { return __builtin_ctzll(b); } static int cnt(U b) { return __builtin_popcountll(b); }
static U step(int s, int dx, int dy) { int x = (s & 7) + dx, y = (s >> 3) + dy; return x < 0 || x > 7 || y < 0 || y > 7 ? 0 : bit(y * 8 + x); }
static U ray(int s, int dx, int dy, U occ, bool in = false) { U r = 0; for (;;) { U n = step(s, dx, dy); if (!n || (in && !step(lsb(n), dx, dy))) return r; r |= n; if (n & occ) return r; s = lsb(n); } }
static U rs(int s, U o, bool i = false) { return ray(s, 1, 0, o, i) | ray(s, -1, 0, o, i) | ray(s, 0, 1, o, i) | ray(s, 0, -1, o, i); }
static U bs(int s, U o, bool i = false) { return ray(s, 1, 1, o, i) | ray(s, -1, 1, o, i) | ray(s, 1, -1, o, i) | ray(s, -1, -1, o, i); }
static U rook(int s, U o) { return SL[RO[s] + _pext_u64(o, RM[s])]; } static U bishop(int s, U o) { return SL[BO[s] + _pext_u64(o, BM[s])]; }
static U rnd() { static U s = 1070372; s ^= s >> 12; s ^= s << 25; s ^= s >> 27; return s * 2685821657736338717ULL; }
static void init() {
  unsigned off = 0; memset(KEEP, 15, 64); KEEP[0] = 13; KEEP[7] = 14; KEEP[4] = 12; KEEP[56] = 7; KEEP[63] = 11; KEEP[60] = 3;
  for (int s = 0; s < 64; s++) {
    for (int c = 0; c < 2; c++) PA[c][s] = step(s, -1, 1 - 2 * c) | step(s, 1, 1 - 2 * c);
    for (int a = -2; a <= 2; a++) for (int b = -2; b <= 2; b++) { if (a * a + b * b == 5) NA[s] |= step(s, a, b); if ((a || b) && a * a < 2 && b * b < 2) { KA[s] |= step(s, a, b);
      for (int t = 0; t < 64; t++) if (U r = ray(s, a, b, bit(t)); r & bit(t)) BTW[s][t] = r ^ bit(t), LINE[s][t] = ray(s, a, b, 0) | ray(s, -a, -b, 0) | bit(s); } }
    MAIN[s] = ray(s, 1, 1, 0) | ray(s, -1, -1, 0); ANTI[s] = ray(s, -1, 1, 0) | ray(s, 1, -1, 0); UD[s] = ray(s, 0, 1, 0) | ray(s, 0, -1, 0);
    RM[s] = rs(s, 0, true); BM[s] = bs(s, 0, true);
    RO[s] = off; for (int i = 0; i < 1 << cnt(RM[s]); i++) SL[off++] = rs(s, _pdep_u64(i, RM[s])); BO[s] = off; for (int i = 0; i < 1 << cnt(BM[s]); i++) SL[off++] = bs(s, _pdep_u64(i, BM[s]));
  }
  for (auto& c : Z) for (auto& p : c) for (U& z : p) z = rnd(); for (U& z : ZC) z = rnd(); for (int i = 0; i < 64; i++) ZE[i] = rnd(); ZT = rnd();
}
template<int D> static U sh(U b) { return D > 0 ? b << (D & 63) : b >> (-D & 63); }
template<bool C> static void put(Moves& l, int s, U t) { if (C) l.n += cnt(t); else for (; t; t &= t - 1) l.m[l.n++] = s | lsb(t) << 6; }
template<bool C, int D> static void pp(Moves& l, U t, int f) { if (C) l.n += cnt(t); else for (; t; t &= t - 1) { int d = lsb(t); l.m[l.n++] = (d - D) | d << 6 | f << 12; } }
template<bool C, int D> static void pr(Moves& l, U t) { for (int p : { Q, R, B, N }) pp<C, D>(l, t, 8 + p); }
template<int us, bool C> static void gen(const Board& b, Moves& l) {
  constexpr int th = 1 - us, up = 8 - 16 * us;
  U mine = b.sd[us], their = b.sd[th], occ = mine | their; int k = lsb(b.pc[K] & mine);
  U dg = (b.pc[B] | b.pc[Q]) & their, ot = (b.pc[R] | b.pc[Q]) & their, thr = occ ^ bit(k), tp = b.pc[P] & their; l.n = 0;
  U danger = sh<-up - 1>(tp & ~FA) | sh<-up + 1>(tp & ~FH) | KA[lsb(b.pc[K] & their)];
  for (U t = b.pc[N] & their; t; t &= t - 1) danger |= NA[lsb(t)]; for (U t = dg; t; t &= t - 1) danger |= bishop(lsb(t), thr); for (U t = ot; t; t &= t - 1) danger |= rook(lsb(t), thr);
  put<C>(l, k, KA[k] & ~mine & ~danger);
  U ch = (PA[us][k] & tp) | (NA[k] & b.pc[N] & their) | (bishop(k, occ) & dg) | (rook(k, occ) & ot), al = ~0ULL;
  if (ch) { if (cnt(ch) > 1) return; al = BTW[k][lsb(ch)] | ch; }
  U pin = 0; for (U t = (bishop(k, their) & dg) | (rook(k, their) & ot); t; t &= t - 1) { U x = BTW[k][lsb(t)] & mine; if (cnt(x) == 1) pin |= x; }
  U tg = al & ~mine;
  for (U t = b.pc[N] & mine & ~pin; t; t &= t - 1) put<C>(l, lsb(t), NA[lsb(t)] & tg);
  for (U t = (b.pc[B] | b.pc[Q]) & mine; t; t &= t - 1) { int s = lsb(t); U x = bishop(s, occ) & tg; if (pin & bit(s)) x &= LINE[k][s]; put<C>(l, s, x); }
  for (U t = (b.pc[R] | b.pc[Q]) & mine; t; t &= t - 1) { int s = lsb(t); U x = rook(s, occ) & tg; if (pin & bit(s)) x &= LINE[k][s]; put<C>(l, s, x); }
  constexpr U last = us ? R1 : R1 << 56, third = us ? R1 << 40 : R1 << 16; U pw = b.pc[P] & mine;
  U one = sh<up>(pw & (~pin | UD[k])) & ~occ, two = sh<up>(one & third) & ~occ & al, ps = one & al;
  U lf = sh<up - 1>(pw & ~FA & (~pin | (us ? MAIN[k] : ANTI[k]))) & their & al, rt = sh<up + 1>(pw & ~FH & (~pin | (us ? ANTI[k] : MAIN[k]))) & their & al;
  pp<C, up - 1>(l, lf & ~last, 0); pp<C, up + 1>(l, rt & ~last, 0); pp<C, up>(l, ps & ~last, 0); pp<C, up * 2>(l, two, 1);
  if ((ps | lf | rt) & last) { pr<C, up>(l, ps & last); pr<C, up - 1>(l, lf & last); pr<C, up + 1>(l, rt & last); }
  if (b.ep != 64) { int d = b.ep; U v = bit(d - up); if (!(ch & ~v & (tp | b.pc[N]))) for (U t = PA[th][d] & pw; t; t &= t - 1) { int s = lsb(t); U a = occ ^ bit(s) ^ bit(d) ^ v; if (!((bishop(k, a) & dg) | (rook(k, a) & ot))) l.m[l.n++] = s | d << 6 | 2 << 12; } }
  if ((b.castle & 3 << us * 2) && !ch) { constexpr int h = us * 56;
    if ((b.castle & 1 << us * 2) && !((occ | danger) & 0x60ULL << h)) l.m[l.n++] = k | (k + 2) << 6 | 3 << 12;
    if ((b.castle & 2 << us * 2) && !((occ & 0x0EULL << h) | (danger & 0x0CULL << h))) l.m[l.n++] = k | (k - 2) << 6 | 3 << 12; }
}
template<int us> static void play(Board& b, int m) {
  constexpr int th = 1 - us; int s = m & 63, d = m >> 6 & 63, f = m >> 12, p = b.at[s], x = b.at[d]; U both = bit(s) | bit(d);
  U key = b.key ^ ZT ^ ZE[b.ep] ^ ZC[b.castle] ^ Z[us][p][s] ^ Z[us][p][d];
  b.fifty = p == P ? 0 : b.fifty + 1; if (x != NONE) { b.sd[th] ^= bit(d); b.pc[x] ^= bit(d); key ^= Z[th][x][d]; b.fifty = 0; }
  b.sd[us] ^= both; b.pc[p] ^= both; b.at[s] = NONE; b.at[d] = p; b.ep = 64; b.castle &= KEEP[s] & KEEP[d]; b.turn = th;
  if (f) {
    if (f == 1) { int q = (s + d) / 2; if (PA[us][q] & b.pc[P] & b.sd[th]) b.ep = q; }
    else if (f == 2) { int v = d - 8 + 16 * us; b.sd[th] ^= bit(v); b.pc[P] ^= bit(v); b.at[v] = NONE; key ^= Z[th][P][v]; }
    else if (f == 3) { int a = d > s ? s + 3 : s - 4, c = (s + d) / 2; b.sd[us] ^= bit(a) | bit(c); b.pc[R] ^= bit(a) | bit(c); b.at[a] = NONE; b.at[c] = R; key ^= Z[us][R][a] ^ Z[us][R][c]; }
    else { int n = f - 8; b.pc[P] ^= bit(d); b.pc[n] ^= bit(d); b.at[d] = n; key ^= Z[us][P][d] ^ Z[us][n][d]; }
  }
  b.key = key ^ ZE[b.ep] ^ ZC[b.castle];
}
template<int us> static U perft(const Board& b, int d) {
  Moves l; if (d == 1) { gen<us, true>(b, l); return l.n; } gen<us, false>(b, l); U t = 0;
  for (int i = 0; i < l.n; i++) { Board n = b; play<us>(n, l.m[i]); t += perft<1 - us>(n, d - 1); } return t;
}
static void fen(Board& b, const char* f) {
  memset(&b, 0, sizeof b); memset(b.at, NONE, 64); b.ep = 64; int s = 56;
  for (; *f != ' '; f++) if (*f == '/') s -= 16; else if (isdigit(*f)) s += *f - '0'; else { int c = !!islower(*f), p = strchr("pnbrqk", tolower(*f)) - "pnbrqk"; b.pc[p] |= bit(s); b.sd[c] |= bit(s); b.at[s++] = p; }
  b.turn = *++f == 'b'; for (f += 2; *f != ' '; f++) if (const char* x = strchr("KQkq", *f)) b.castle |= 1 << (x - "KQkq");
}
int main() {
  init(); struct { const char* f; int d; U e; } T[] = { { "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", 6, 119060324 }, { "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 5, 193690690 },
    { "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 7, 178633661 }, { "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 6, 706045033 }, { "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", 5, 89941194 } };
  timespec a, z; clock_gettime(CLOCK_MONOTONIC, &a); U n = 0; int bad = 0;
  for (auto& t : T) { Board b; fen(b, t.f); U r = b.turn ? perft<1>(b, t.d) : perft<0>(b, t.d); bad += r != t.e; n += r; }
  clock_gettime(CLOCK_MONOTONIC, &z); double ms = (z.tv_sec - a.tv_sec) * 1e3 + (z.tv_nsec - a.tv_nsec) / 1e6;
  printf("%d wrong, %llu positions in %.0f ms, %.0f million per second\n", bad, (unsigned long long)n, ms, n / 1e3 / ms);
}
