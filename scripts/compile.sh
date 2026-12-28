#!/usr/bin/env bash
set -euo pipefail
docker build -q -t relic-playground-sdk - < scripts/sdk.Dockerfile
docker run --rm --network none --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -e JOBS="${JOBS:-4}" -v "$PWD/.build:/work" -w /work relic-playground-sdk bash -ec '
  emcmake cmake -S engine -B wasm -G Ninja \
    -DSOUFFLE_GIT=OFF -DBUILD_TESTING=OFF -DPACKAGE_VERSION=2.5 \
    -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_FLAGS_RELEASE="-O2 -DNDEBUG -fexceptions" \
    -DCMAKE_EXE_LINKER_FLAGS="-fexceptions -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=536870912 -sSTACK_SIZE=4194304 -sENVIRONMENT=worker -sINVOKE_RUN=0 -sEXPORTED_RUNTIME_METHODS=FS,callMain -sEXIT_RUNTIME=1"
  cmake --build wasm --target souffle -j "$JOBS"
'
