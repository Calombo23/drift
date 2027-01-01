#!/bin/sh
# Makes a small gcc for Windows that can build Drift programs and nothing else:  sh release/gcc.sh W64DEVKIT OUTPUT
# It asks the full gcc which headers and libraries every kind of Drift program uses, and copies only those.
set -e
kit=$(cd "$1" && pwd); mkdir -p "$2"; out=$(cd "$2" && pwd); t=$(mktemp -d)
v=$(ls "$kit/lib/gcc/x86_64-w64-mingw32" | head -1)
copy() { mkdir -p "$out/$(dirname "$1")"; cp "$kit/$1" "$out/$1"; }
for f in bin/gcc.exe bin/as.exe bin/ld.exe bin/addr2line.exe $(cd "$kit" && find . -name cc1.exe -o -name collect2.exe -o -name lto-wrapper.exe -o -name 'libwinpthread*.dll'); do copy "$f"; done
mkdir -p "$out/lib/gcc/x86_64-w64-mingw32/$v"
cp -r "$kit/lib/gcc/x86_64-w64-mingw32/$v/include" "$out/lib/gcc/x86_64-w64-mingw32/$v/"; rm -rf "$out/lib/gcc/x86_64-w64-mingw32/$v/include/c++"
for f in "$kit/lib/gcc/x86_64-w64-mingw32/$v"/*.o "$kit/lib/gcc/x86_64-w64-mingw32/$v"/libgc*.a; do cp "$f" "$out/lib/gcc/x86_64-w64-mingw32/$v/"; done
# headers: every program, normal, checked and for tuning, for old and new processors
for f in *.drift; do
  grep -q '^fn main' "$f" || continue
  node driftc.js c "$f" > "$t/a.c"; node driftc.js c "$f" --check > "$t/b.c"
  for c in a b; do for arch in x86-64 x86-64-v2 x86-64-v3 x86-64-v4; do "$kit/bin/gcc.exe" -std=gnu11 -fwrapv -w -march=$arch -M "$t/$c.c" >> "$t/deps"; done; done
done
"$kit/bin/gcc.exe" -M train.c >> "$t/deps"
tr ' ' '\n' < "$t/deps" | tr '\\' '/' | sed -n 's#.*/include/#include/#p' | sort -u | while read -r h; do if [ -f "$kit/$h" ]; then copy "$h"; fi; done
for l in mingw32 mingwex msvcrt ucrt ucrtbase moldname kernel32 user32 advapi32 shell32 pthread winpthread m; do if [ -f "$kit/lib/lib$l.a" ]; then copy "lib/lib$l.a"; fi; done
(cd "$kit" && ls lib/*.o) | while read -r f; do copy "$f"; done
rm -rf "$t"; du -sm "$out"
