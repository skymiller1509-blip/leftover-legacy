#!/usr/bin/env bash
# Deploy Leftover Legacy to a Fly.io Sprite with the Sprites HTTP API.
# Usage: SPRITES_TOKEN=... SPRITE=leftover-legacy ./scripts/deploy.sh
set -euo pipefail
SPRITE="${SPRITE:-leftover-legacy}"
API="${SPRITES_API:-https://api.sprites.dev/v1}"
V="Sprites-Api-Version: 2026-12-01"
AUTH=(); [ -n "${SPRITES_TOKEN:-}" ] && AUTH=(-H "Authorization: Bearer $SPRITES_TOKEN")
APP_DIR=/home/sprite/leftover-legacy

cd "$(dirname "$0")/.."
tar czf /tmp/ll.tgz --exclude=.git --exclude=docs --exclude='*.png' server.js package.json lib public
# create the Sprite if needed (no-op if it exists)
curl -sS -o /dev/null -X POST "$API/sprites" "${AUTH[@]}" -H "$V" -H 'Content-Type: application/json' -d "{\"name\":\"$SPRITE\"}" || true
curl -sS -X PUT "$API/sprites/$SPRITE/fs/write?path=/tmp/ll.tgz" "${AUTH[@]}" -H "$V" -H 'Content-Type: application/octet-stream' --data-binary @/tmp/ll.tgz >/dev/null
curl -sS -X POST "$API/sprites/$SPRITE/exec" "${AUTH[@]}" -H "$V" -H 'Content-Type: application/json' \
  -d "{\"command\":\"mkdir -p $APP_DIR && tar xzf /tmp/ll.tgz -C $APP_DIR && chown -R sprite:sprite $APP_DIR && echo extracted\",\"user\":\"root\",\"stream\":false}" | grep -o '"stdout":"[^"]*"'
# register (or update) the main http service on :8080
curl -sS -X PUT "$API/sprites/$SPRITE/services/http" "${AUTH[@]}" -H "$V" -H 'Content-Type: application/json' \
  -d "{\"endpoint\":{\"port\":8080,\"protocol\":\"http\"},\"restart\":\"always\",\"process\":{\"argv\":[\"node\",\"server.js\"],\"cwd\":\"$APP_DIR\",\"env\":{\"PORT\":\"8080\",\"HOME\":\"/home/sprite\"}}}" | tail -c 400; echo
curl -sS -X POST "$API/sprites/$SPRITE/services/http/restart" "${AUTH[@]}" -H "$V" | tail -c 300; echo
