#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo "usage: ci-pack.sh <channel> <tag> <platform>" >&2
  exit 2
fi

channel="$1"
tag="$2"
platform="$3"

case "$channel" in
  main|dev) ;;
  *) echo "channel must be main or dev, got: $channel" >&2; exit 2 ;;
esac

case "$platform" in
  mac) installer="ROAM-mac.dmg"; builder_args=(--mac) ;;
  windows) installer="ROAM-windows.exe"; builder_args=(--win nsis --x64) ;;
  *) echo "platform must be mac or windows, got: $platform" >&2; exit 2 ;;
esac

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bundle_dir="$(mktemp -d)"

gh release download "$tag" --pattern game-dist.tar.gz --dir "$bundle_dir"
rm -rf "$root/game/dist"
mkdir -p "$root/game/dist"
tar -xzf "$bundle_dir/game-dist.tar.gz" -C "$root/game/dist"
test -f "$root/game/dist/index.html"

cd "$root/desktop"
version="$(node scripts/game-version.mjs)"
npm ci
npm run build

channel_args=()
if [ "$channel" = "dev" ]; then
  channel_args=(-c.productName="ROAM Dev" -c.appId=com.roam.game.dev -c.extraMetadata.name=roam-desktop-dev)
fi

npx electron-builder "${builder_args[@]}" --publish never \
  -c.extraMetadata.version="$version" ${channel_args[@]+"${channel_args[@]}"}

if [ "$platform" = "mac" ]; then
  app="$(find release/mac-universal -maxdepth 1 -name '*.app' -print -quit)"
  test -n "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
fi

test -f "release/$installer"
gh release upload "$tag" "release/$installer" --clobber
