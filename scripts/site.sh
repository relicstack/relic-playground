#!/usr/bin/env bash
set -euo pipefail
mkdir -p dist
cp src/* .build/runtime/souffle.{js,wasm} .build/examples/examples.json dist/
cat NOTICE LICENSE .build/examples/notices.txt .build/runtime/notices.txt > dist/licenses.txt
