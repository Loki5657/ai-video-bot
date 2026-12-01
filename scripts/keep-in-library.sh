#!/usr/bin/env bash
# Keeps each finished long video in the channel's "library" (a GitHub release, which never expires) so
# compilations can be made from it later. Usage: scripts/keep-in-library.sh <channel> <run id> [out dir]
set -euo pipefail
CH="$1"; RUN="$2"; OUT="${3:-out}"
TAG="library-$CH"
gh release view "$TAG" >/dev/null 2>&1 || gh release create "$TAG" --title "Video library: $CH" \
  --notes "Long videos kept by the bot for compilations. Do not delete." --latest=false
TMP="$(mktemp -d)"
for d in "$OUT"/*/; do
  [ -f "$d/youtube-long.mp4" ] && [ -f "$d/publish.json" ] || continue
  base="$(basename "$d")-$RUN"
  cp "$d/youtube-long.mp4" "$TMP/$base.mp4"
  jq '{title, description, tags, language, date, channel, format, outroSeconds}' "$d/publish.json" > "$TMP/$base.json"
  [ -f "$d/youtube-thumbnail.jpg" ] && cp "$d/youtube-thumbnail.jpg" "$TMP/$base.jpg"
  gh release upload "$TAG" "$TMP/$base".* --clobber
  echo "Kept in the library: $base"
done
