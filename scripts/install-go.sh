#!/usr/bin/env bash
# Installs the pinned Go toolchain (the version of mesh/go.mod) for this person into ~/.taskdesk/go-<version>, checked
# against its SHA-256, and prints the path of its `go`. install.sh runs it on a Mac without Go, to build the Taskdesk
# network's helper into the app (electron/mesh.cjs). No root, nothing on the PATH.
#
#   GO="$(scripts/install-go.sh)"
#
# A new version: change VERSION and the sums below (https://go.dev/dl/?mode=json, at least 3 days old), together with
# mesh/go.mod's go line.
set -euo pipefail
VERSION=1.27.4
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) OS=darwin ARCH=arm64 SUM=91a44a2b8a716600ad94a4f143e156116620db8828086a6e3602291be9bd0bb4 ;;
  Darwin-x86_64) OS=darwin ARCH=amd64 SUM=2b799377704ef12db39bd254995d5c348c9cc8d86562ca817724390e56c38f43 ;;
  Linux-x86_64) OS=linux ARCH=amd64 SUM=7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840 ;;
  Linux-aarch64 | Linux-arm64) OS=linux ARCH=arm64 SUM=3392582988a273a87ab5043ee1b2c9c17a2c3c00580bf9326c47a2e0aaaeac92 ;;
  *) echo "go: no pinned build for $(uname -s) $(uname -m)" >&2; exit 1 ;;
esac
DEST="$HOME/.taskdesk/go-$VERSION"
if [ -x "$DEST/bin/go" ] && "$DEST/bin/go" version 2>/dev/null | grep -q "go$VERSION "; then
  echo "$DEST/bin/go"
  exit 0
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
file="go$VERSION.$OS-$ARCH.tar.gz"
curl -fsSL --retry 3 -o "$tmp/$file" "https://go.dev/dl/$file"
got="$( (command -v sha256sum >/dev/null && sha256sum "$tmp/$file" || shasum -a 256 "$tmp/$file") | cut -d' ' -f1)"
[ "$got" = "$SUM" ] || { echo "go: checksum mismatch, not installed" >&2; exit 1; }
mkdir -p "$tmp/x"
tar -C "$tmp/x" -xzf "$tmp/$file"
rm -rf "$DEST"
mkdir -p "$(dirname "$DEST")"
mv "$tmp/x/go" "$DEST"
echo "$DEST/bin/go"
