#!/usr/bin/env bash
# Builds the Docker image and checks it in a locked-down container (read-only, no capabilities):
# health, first-run setup, project + settings + drawing APIs, and the drawing state endpoint.
# Uses a throwaway volume and port 18080; removes everything afterwards.
# Usage: scripts/smoke-test.sh [image-tag]
set -euo pipefail
cd "$(dirname "$0")/.."
TAG="${1:-pixel-painter:smoke}"
NAME=pp-smoke-$$
VOL=pp-smoke-$$
PORT=18080
ORIGIN="http://localhost:$PORT"
JAR="$(mktemp)"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true; rm -f "$JAR"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; docker logs "$NAME" 2>&1 | tail -20 >&2; exit 1; }

echo "Building $TAG"
docker build -q -t "$TAG" . >/dev/null

docker run -d --name "$NAME" --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  -e PEPPER="$(head -c 32 /dev/urandom | base64)" -e SETUP_TOKEN=smoke-token -e BREACH_CHECK=off \
  -e PUBLIC_ORIGIN="$ORIGIN" -p "127.0.0.1:$PORT:8080" -v "$VOL:/data" "$TAG" >/dev/null

for _ in $(seq 1 40); do curl -sf "$ORIGIN/api/health" >/dev/null && break; sleep 0.5; done
curl -sf "$ORIGIN/api/health" >/dev/null || fail "health check"
echo "ok   health"

H=(-s -H "Origin: $ORIGIN" -H "X-PP: 1" -H "Content-Type: application/json" -b "$JAR" -c "$JAR")
expect() { # expect <label> <grep pattern> <curl args...>
  local label=$1 pattern=$2; shift 2
  local out; out=$(curl "${H[@]}" "$@") || fail "$label (request failed)"
  grep -q -- "$pattern" <<<"$out" || fail "$label: got $out"
  echo "ok   $label"
}
expect "admin setup"      '"isAdmin":true'      -X POST "$ORIGIN/api/setup" -d '{"token":"smoke-token","username":"admin","password":"a long enough password 1"}'
expect "create project"   '"ok":true'      -X PUT "$ORIGIN/api/projects/smoke00001" -d '{"name":"Smoke"}'
expect "project settings" '"ok":true'      -X PUT "$ORIGIN/api/projects/smoke00001/settings" -d '{"settings":{"pack":{"version":"1.21.4","paths":{}}}}'
expect "create drawing"   '"ok":true'      -X PUT "$ORIGIN/api/drawings/smoke00002" -d '{"projectId":"smoke00001","folderId":null,"name":"stone","width":16,"height":16,"template":true}'
expect "library"          '"template":1'   "$ORIGIN/api/library"
code=$(curl "${H[@]}" -o /dev/null -w "%{http_code}" "$ORIGIN/api/drawings/smoke00002/state")
[ "$code" = 200 ] || fail "drawing state returned $code"
echo "ok   drawing state"
code=$(curl -s -o /dev/null -w "%{http_code}" -X PUT -H "Content-Type: application/json" "$ORIGIN/api/projects/smoke00003" -d '{"name":"x"}')
[ "$code" -ge 400 ] || fail "request without session/CSRF header was accepted ($code)"
echo "ok   unauthenticated write refused ($code)"
curl -sf "$ORIGIN/" | grep -q '<div id="root">' || fail "app page"
curl -sf "$ORIGIN/manifest.webmanifest" >/dev/null || fail "PWA manifest"
echo "ok   app page and PWA manifest"
if docker logs "$NAME" 2>&1 | grep -qiE '"level":(50|60)|uncaught'; then fail "errors in the server log"; fi
echo "All smoke checks passed ($TAG)"
