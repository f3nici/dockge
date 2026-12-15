#!/usr/bin/env bash
# Smoke test a built image: it starts, answers /api/health with its own
# version, serves the web app, and its Docker HEALTHCHECK passes.
# Usage: extra/smoke.sh <image>
set -euo pipefail

IMAGE="${1:?usage: extra/smoke.sh <image>}"
NAME="dockge-smoke-$$"
PORT="${SMOKE_PORT:-5001}"
VERSION=$(node -p "require('./package.json').version")

cleanup() {
    echo "--- container log ---"
    docker logs "$NAME" 2>&1 | tail -n 60 || true
    docker rm -f "$NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker run -d --name "$NAME" \
    -p "127.0.0.1:${PORT}:5001" \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -e DOCKGE_STACKS_DIR=/opt/stacks \
    "$IMAGE" >/dev/null

body=""
for _ in $(seq 1 60); do
    if body=$(curl -fsS "http://127.0.0.1:${PORT}/api/health" 2>/dev/null); then
        break
    fi
    sleep 2
done

if [ -z "$body" ]; then
    echo "No answer from /api/health after 120s." >&2
    exit 1
fi
echo "/api/health: $body"

if ! printf '%s' "$body" | grep -q "\"version\":\"${VERSION}\""; then
    echo "Expected version ${VERSION} from /api/health." >&2
    exit 1
fi

if ! curl -fsS "http://127.0.0.1:${PORT}/" | grep -qi "<div id=\"app\""; then
    echo "The web app was not served at /." >&2
    exit 1
fi
echo "Web app served."

# The image's own HEALTHCHECK binary, run directly rather than waiting for
# its 60s interval.
docker exec "$NAME" /app/extra/healthcheck

# The password reset tool the README points to is in the image.
docker exec "$NAME" test -f /app/extra/reset-password.ts
echo "Smoke test passed for ${IMAGE}."
