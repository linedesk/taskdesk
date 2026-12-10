#!/bin/bash
# The Mac app's update, for real, on a macOS runner (.github/workflows/mac-update.yml): installs a published app from
# its dmg into /Applications, sets the update channel, lets the app find and download its update (Squirrel.Mac), quits
# it and checks what a person's Mac needs:
#   1. ShipIt installs it: "Installation completed successfully", never "App Still Running" (#926), and nothing starts
#      the app again while ShipIt swaps the bundle (a start then shows macOS's "Taskdesk is damaged" dialog);
#   2. the installed app is the new version, and every piece of code in it is valid: `codesign --verify --deep
#      --strict`, `spctl -a -t exec` (notarized Developer ID), each Mach-O file signed with the hardened runtime by a
#      Developer ID Application certificate, no quarantine flag left inside;
#   3. the new app starts, its service answers, and it quits again.
#
#   scripts/mac-update-check.sh <from-tag> <channel> [<expected-version>]
#
# <from-tag>: the release whose Taskdesk-<arch>.dmg is installed first (desktop-vX.Y.Z, a pointer release
# desktop-stable / desktop-beta: its build, or `previous`: the Mac build before the newest one). <channel>: stable, beta or edge (the channel file the app reads,
# ~/.taskdesk/update-channel: a channel switch in Settings › Care writes the same file). <expected-version>: the version
# it must end on; without it, the newest build of that channel (no newer one: the check only verifies the app as is).
# Needs `gh` (GH_TOKEN), runs only on macOS, changes /Applications and ~/.taskdesk: a CI runner, not a person's Mac.
set -euo pipefail

FROM="${1:?from tag}"
CHANNEL="${2:?channel}"
EXPECT="${3:-}"
REPO="${GITHUB_REPOSITORY:-taskdeskdev/taskdesk}"
APP=/Applications/Taskdesk.app
ID=dev.taskdesk.app
CACHE="$HOME/Library/Caches/$ID.ShipIt"
ARCH=$([ "$(uname -m)" = arm64 ] && echo arm64 || echo x64)
WORK=$(mktemp -d)
fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok: $*"; }
[ "$(uname)" = Darwin ] || fail "macOS only"

# A pointer release names its build in its body (<!-- desktop: desktop-vX.Y.Z -->, electron/updater.cjs pointerTag).
tagOf() {
  case "$1" in
    desktop-v*) echo "$1" ;;
    *) gh release view "$1" -R "$REPO" --json body -q .body | sed -n 's/.*<!-- desktop: \(desktop-v[0-9.]*\) -->.*/\1/p' | head -1 ;;
  esac
}
# The Mac builds, oldest first: only releases that carry this architecture's zip and feed count, as for the app
# (updater.cjs pickMacRelease; a release whose Mac part failed has none).
macBuilds() {
  gh api "repos/$REPO/releases?per_page=40" -q ".[] | select(.draft | not) | select(.prerelease | not) | select(.tag_name | test(\"^desktop-v[0-9]+\\\\.[0-9]+\\\\.[0-9]+$\")) | select([.assets[].name] | (index(\"Taskdesk-darwin-$ARCH.zip\") and index(\"RELEASES-darwin-$ARCH.json\") and index(\"Taskdesk-$ARCH.dmg\"))) | .tag_name" |
    sed 's/^desktop-v//' | sort -t. -k1,1n -k2,2n -k3,3n
}
[ "$FROM" = previous ] && FROM="desktop-v$(macBuilds | tail -2 | head -1)"
FROM_TAG=$(tagOf "$FROM")
[ -n "$FROM_TAG" ] || fail "no build for $FROM"
FROM_V=${FROM_TAG#desktop-v}
if [ -z "$EXPECT" ]; then
  case "$CHANNEL" in
    edge) EXPECT=$(macBuilds | tail -1) ;;
    beta) EXPECT=$(printf '%s\n%s\n' "$(tagOf desktop-beta)" "$(tagOf desktop-stable)" | sed 's/^desktop-v//' | sort -t. -k1,1n -k2,2n -k3,3n | tail -1) ;;
    stable) EXPECT=$(tagOf desktop-stable | sed 's/^desktop-v//') ;;
    *) fail "unknown channel $CHANNEL" ;;
  esac
fi
# No channel goes back (updater.cjs): an older build on the channel means no update.
newest=$(printf '%s\n%s\n' "$FROM_V" "$EXPECT" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)
UPDATE=$([ "$newest" != "$FROM_V" ] && echo yes || echo no)
echo "from $FROM_V ($FROM), channel $CHANNEL, expect $([ $UPDATE = yes ] && echo "an update to $EXPECT" || echo "no update")"

# 1. Install the dmg like a person (drag to /Applications).
gh release download "$FROM_TAG" -R "$REPO" -p "Taskdesk-$ARCH.dmg" -D "$WORK"
hdiutil attach -nobrowse -readonly -mountpoint "$WORK/mnt" "$WORK/Taskdesk-$ARCH.dmg" >/dev/null
rm -rf "$APP"
ditto "$WORK/mnt/Taskdesk.app" "$APP"
hdiutil detach "$WORK/mnt" >/dev/null
mkdir -p "$HOME/.taskdesk"
echo "$CHANNEL" > "$HOME/.taskdesk/update-channel"
rm -rf "$CACHE"

running() { lsappinfo list 2>/dev/null | grep -c "bundle path=\"$APP\"" || true; }
open -a "$APP"
for _ in $(seq 1 60); do [ "$(running)" -ge 1 ] && break; sleep 1; done
[ "$(running)" -ge 1 ] || fail "the app did not start"
ok "$FROM_V runs"

if [ $UPDATE = yes ]; then
  # The app checks a minute after its start, then every 5 minutes.
  for _ in $(seq 1 120); do
    ls -d "$CACHE"/update.*/Taskdesk.app >/dev/null 2>&1 && grep -q 'Detected this as an install request' "$CACHE/ShipIt_stderr.log" 2>/dev/null && break
    sleep 5
  done
  ls -d "$CACHE"/update.*/Taskdesk.app >/dev/null 2>&1 || fail "the app did not download an update within 10 min"
  ok "update downloaded"
  sleep 5
else
  sleep 75
fi

# 2. Quit, and watch that nothing starts the app again until ShipIt is done.
osascript -e "tell application id \"$ID\" to quit" || true
for _ in $(seq 1 60); do [ "$(running)" = 0 ] && break; sleep 0.5; done
[ "$(running)" = 0 ] || fail "the app did not quit"
again=0
for _ in $(seq 1 90); do
  [ "$(running)" = 0 ] || again=1
  if [ $UPDATE = yes ] && grep -qE 'Installation completed|Installation cancelled|Installation error' "$CACHE/ShipIt_stderr.log" 2>/dev/null; then break; fi
  sleep 0.5
done
if [ $UPDATE = yes ]; then
  echo "--- ShipIt"; cat "$CACHE/ShipIt_stderr.log" || true; echo "---"
  grep -q 'App Still Running' "$CACHE/ShipIt_stderr.log" && fail "ShipIt gave up: the app was running again (#926)"
  grep -q 'Installation completed successfully' "$CACHE/ShipIt_stderr.log" || fail "ShipIt did not install the update"
  ok "ShipIt installed it"
fi
[ $again = 0 ] || fail "something started the app again while it quit"
ok "nothing started the app again during the quit"

V=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")
[ "$V" = "$([ $UPDATE = yes ] && echo "$EXPECT" || echo "$FROM_V")" ] || fail "the app is $V"
ok "the app is $V"

# 3. Every piece of code in it is valid.
codesign --verify --deep --strict "$APP" || fail "codesign --verify --deep --strict"
spctl -a -t exec -vv "$APP" 2>&1 | tee "$WORK/spctl"
grep -q 'source=Notarized Developer ID' "$WORK/spctl" || fail "Gatekeeper does not accept the app"
ok "the bundle is sealed and notarized"
n=0
while IFS= read -r -d '' f; do
  head -c 4 "$f" | xxd -p | grep -qE '^(feedfacf|cffaedfe|cafebabe|bebafeca|feedface|cefaedfe)$' || continue
  n=$((n + 1))
  codesign --verify --strict "$f" 2>/dev/null || fail "invalid signature: ${f#$APP/}"
  info=$(codesign -dvv "$f" 2>&1)
  grep -q '^Authority=Developer ID Application' <<<"$info" || fail "not signed with Developer ID: ${f#$APP/}"
  grep -qE 'flags=0x[0-9a-f]*\(.*runtime' <<<"$info" || fail "no hardened runtime: ${f#$APP/}"
done < <(find "$APP/Contents" -type f -perm -u+x -print0)
[ $n -gt 10 ] || fail "found only $n executables"
ok "$n executables: each signed with Developer ID and the hardened runtime"
if xattr -r -l "$APP" 2>/dev/null | grep -q com.apple.quarantine; then fail "a quarantine flag inside the app"; fi
ok "no quarantine flag inside"

# 4. The new app starts, its service answers, it quits.
open -a "$APP"
for _ in $(seq 1 60); do [ "$(running)" -ge 1 ] && break; sleep 1; done
[ "$(running)" -ge 1 ] || fail "the updated app did not start"
for _ in $(seq 1 90); do curl -fsS -m 3 -H 'x-taskdesk: 1' http://127.0.0.1:5270/api/version >/dev/null 2>&1 && break; sleep 2; done
curl -fsS -m 3 -H 'x-taskdesk: 1' http://127.0.0.1:5270/api/version || fail "the app's service does not answer"
echo
osascript -e "tell application id \"$ID\" to quit" || true
ok "the updated app runs and its service answers"
rm -rf "$WORK"
