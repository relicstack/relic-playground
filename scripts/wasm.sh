#!/usr/bin/env bash
# Build the browser interpreter. Cache the finished pair, never the build tree.
set -euo pipefail
version=ee5cda51867af375d684414219a99421b5ed8594
hash=aff93ce829752ee8cdaf11095a6d966c6d34234898fbf0e2fc016d97da42f46f
mkdir -p .build
if [[ ! -f .build/engine.tar.gz ]]; then
    curl -fsSL --retry 3 "https://codeload.github.com/souffle-lang/souffle/tar.gz/$version" \
      -o .build/engine.tar.gz
fi
echo "$hash  .build/engine.tar.gz" | sha256sum --check
mkdir -p .build/engine
tar -xzf .build/engine.tar.gz -C .build/engine --strip-components=1
# Upstream exports the in-memory filesystem. Also expose the CLI entry point.
sed -i 's/EXPORTED_RUNTIME_METHODS=\["FS"\]/EXPORTED_RUNTIME_METHODS=["FS","callMain"]/' .build/engine/src/CMakeLists.txt
grep -Fq 'EXPORTED_RUNTIME_METHODS=["FS","callMain"]' .build/engine/src/CMakeLists.txt
bash scripts/compile.sh
mkdir -p .build/runtime
cp .build/wasm/src/souffle.{js,wasm} .build/runtime/
cat .build/engine/LICENSE .build/engine/licenses/*.txt > .build/runtime/notices.txt
docker run --rm --network none relic-playground-sdk sh -ec '
  cd /emsdk/upstream/emscripten
  cat LICENSE system/lib/libcxx/LICENSE.TXT system/lib/libc/musl/COPYRIGHT
' >> .build/runtime/notices.txt
