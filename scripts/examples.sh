#!/usr/bin/env bash
set -euo pipefail
mkdir -p .build/examples
image=ghcr.io/relicstack/relic@sha256:646342c4e6e208eb7958bd5a5f96b1ae5264a71c268209a5a918fd70a9ac41bd
docker run --rm --network none --read-only --tmpfs /tmp:rw,nosuid,nodev,size=512m \
    --cap-drop ALL --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
    -v "$PWD/scripts/examples.py:/examples.py:ro" -v "$PWD/.build/examples:/out" \
    --entrypoint python3 "$image" /examples.py
