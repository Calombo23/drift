#!/bin/sh
# Drift against hand-written C++: same algorithms, same compilers.
# Runs are interleaved and the median of 11 is shown, because timings on shared machines jump around.
cd "$(dirname "$0")/.." && mkdir -p out
for cc in gcc clang; do
  cxx=$([ $cc = gcc ] && echo g++ || echo clang++)
  for t in perft nnue; do
    node driftc.js build $t.drift -o out/$t-drift-$cc --cc $cc
    $cxx -O3 -march=native -std=c++17 -w bench/$t.cpp -o out/$t-cpp-$cc
  done
done
for i in 1 2 3 4 5 6 7 8 9 10 11; do
  for x in out/perft-*-gcc out/perft-*-clang out/nnue-*-gcc out/nnue-*-clang; do
    echo "$(basename $x) $($x | tail -1 | grep -oE '[0-9]+ (million|thousand)')"
  done
done | sort -k1,1 -k2,2n | awk '{v[$1,++n[$1]]=$2; u[$1]=$3} END{for(k in n) printf "%-18s %6d %s per second\n", k, v[k,int((n[k]+1)/2)], u[k]}' | sort
