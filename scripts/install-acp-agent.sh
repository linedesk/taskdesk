#!/usr/bin/env bash
# An ACP agent for the acp engine (server/acpagents.ts) on a shared server: the version pinned in deploy/acp-agents.json
# (copied from the public ACP registry, out for at least 3 days; CLAUDE.md "Supply chain"), its archive's SHA-256 or
# the npm registry's integrity checked, installed root-owned to /usr/local/lib/taskdesk-agents/<agent>/, so the agent's
# own updater cannot replace it and the run-as wrapper's mode acp-<agent> (deploy/taskdesk-as) starts exactly that
# file as the task's owner. Each person's sign-in stays in their own home. Run as root. Safe to run again (a no-op
# when that version is there).
#   scripts/install-acp-agent.sh <agent>      e.g. kiro, opencode, cursor, gemini, github-copilot-cli, pi-acp, goose, qwen-code
# A newer version: change its entry in deploy/acp-agents.json (version, published, the archive and sha256 per target or
# the npm versions and integrity) once it is out for 3 days, and `checked` to the day you looked; acpagents.test.ts
# checks the file.
# ACP_AGENTS_DEST (a folder) installs somewhere else without root (tests); ACP_AGENTS_NOW (YYYY-MM-DD) is "today".
set -euo pipefail
id=${1:-}
[[ $id =~ ^[a-z0-9][a-z0-9-]{0,39}$ ]] || { echo "usage: $0 <agent>   (an id of deploy/acp-agents.json)" >&2; exit 2; }
APP="$(cd "$(dirname "$0")/.." && pwd)"
PINS="$APP/deploy/acp-agents.json"
ROOTLIB=${ACP_AGENTS_DEST:-/usr/local/lib/taskdesk-agents}
asroot=1
if [ -n "${ACP_AGENTS_DEST:-}" ]; then asroot=0; elif [ "$(id -u)" != 0 ]; then echo "Run as root (sudo $0 $id)." >&2; exit 1; fi
command -v node >/dev/null || { echo "node is missing" >&2; exit 1; }
case "$(uname -m)" in x86_64|amd64) TARGET=linux-x86_64 ;; aarch64|arm64) TARGET=linux-aarch64 ;; *) echo "No pinned agents for $(uname -m)" >&2; exit 1 ;; esac

# The entry as shell-safe lines (node reads the repo's own file; every value is checked before it is used).
# shellcheck disable=SC2016  # node code, not shell
read_pin='const [file, id, target] = process.argv.slice(1);
const j = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
const a = j.agents?.[id];
if (!a) { console.error(`No agent "${id}" in deploy/acp-agents.json`); process.exit(2); }
const out = (k, v) => console.log(`${k}\t${v ?? ""}`);
out("checked", j.checked); out("version", a.version); out("published", a.published); out("cmd", a.cmd);
const b = a.binary?.[target];
if (b) { out("archive", b.archive); out("sha256", b.sha256); }
for (const p of a.npm ?? []) out("npm", `${p.package}@${p.version} ${p.integrity}`);'
declare -A PIN=()
NPM=()
while IFS=$'\t' read -r k v; do
  if [ "$k" = npm ]; then NPM+=("$v"); else PIN[$k]=$v; fi
done < <(node -e "$read_pin" "$PINS" "$id" "$TARGET")

version=${PIN[version]:-} cmd=${PIN[cmd]:-} published=${PIN[published]:-} checked=${PIN[checked]:-}
[[ $version =~ ^[0-9][0-9A-Za-z.+-]{0,39}$ ]] || { echo "$id: bad version in the pin file" >&2; exit 1; }
[[ $cmd =~ ^[A-Za-z0-9._/-]{1,120}$ && $cmd != *..* && $cmd != /* ]] || { echo "$id: bad cmd in the pin file" >&2; exit 1; }
[[ $published =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "$id: no release date pinned, so not installable yet (see its note in deploy/acp-agents.json)." >&2; exit 1; }
[[ $checked =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "bad checked date in the pin file" >&2; exit 1; }
# Out for 3 days (the release date in the file, against today).
today=${ACP_AGENTS_NOW:-$(date -u +%F)}
age=$(( ($(date -u -d "$today" +%s) - $(date -u -d "$published" +%s)) / 86400 ))
[ "$age" -ge 3 ] || { echo "$id $version is out for $age days only: wait until it is 3 days old." >&2; exit 1; }

LIB=$ROOTLIB/$id
if [ -x "$LIB/$cmd" ] && [ "$(cat "$LIB/.version" 2>/dev/null)" = "$version" ] && { [ "$asroot" = 0 ] || [ "$(stat -c %U "$LIB/$cmd")" = root ]; }; then
  echo "$id $version"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
new=$tmp/agent
mkdir -p "$new"

if [ -n "${PIN[archive]:-}" ]; then
  url=${PIN[archive]} sum=${PIN[sha256]:-}
  [[ $url =~ ^https://[A-Za-z0-9.-]+/[A-Za-z0-9._~/?=\&%+-]+$ ]] || { echo "$id: bad archive address" >&2; exit 1; }
  [[ $sum =~ ^[0-9a-f]{64}$ ]] || { echo "$id: no sha256 pinned for $TARGET" >&2; exit 1; }
  curl -fsSL --proto '=https' --max-time 1800 "$url" -o "$tmp/download"
  echo "$sum  $tmp/download" | sha256sum -c --quiet -
  # No member may leave the folder (absolute paths or ..).
  list() { case "$url" in *.zip) unzip -Z1 "$tmp/download" ;; *.tar.gz|*.tgz) tar -tzf "$tmp/download" ;; *.tar.bz2) tar -tjf "$tmp/download" ;; *.tar.xz) tar -tJf "$tmp/download" ;; *) echo plain ;; esac; }
  if list | grep -qE '(^/|(^|/)\.\.(/|$))'; then echo "$id: the archive has paths outside its folder" >&2; exit 1; fi
  case "$url" in
    *.zip) unzip -q "$tmp/download" -d "$new" ;;
    *.tar.gz|*.tgz) tar -xzf "$tmp/download" -C "$new" --no-same-owner --no-same-permissions ;;
    *.tar.bz2) tar -xjf "$tmp/download" -C "$new" --no-same-owner --no-same-permissions ;;
    *.tar.xz) tar -xJf "$tmp/download" -C "$new" --no-same-owner --no-same-permissions ;;
    # A plain binary (Muse): the file itself.
    *) install -m 0755 "$tmp/download" "$new/$cmd" ;;
  esac
elif [ "${#NPM[@]}" -gt 0 ]; then
  command -v npm >/dev/null || { echo "npm is missing" >&2; exit 1; }
  specs=()
  for line in "${NPM[@]}"; do
    spec=${line%% *} integrity=${line#* }
    [[ $spec =~ ^(@[a-z0-9._-]+/)?[a-z0-9._-]+@[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || { echo "$id: not an exact npm version: $spec" >&2; exit 1; }
    [[ $integrity =~ ^sha512-[A-Za-z0-9+/=]{40,}$ ]] || { echo "$id: no integrity pinned for $spec" >&2; exit 1; }
    got=$(npm view "$spec" dist.integrity 2>/dev/null)
    [ "$got" = "$integrity" ] || { echo "$id: $spec has integrity $got on the npm registry, pinned $integrity" >&2; exit 1; }
    specs+=("$spec")
  done
  # Exact versions; their dependencies only as they were on the day the pin was checked (--before), no install scripts.
  npm install --prefix "$new" --ignore-scripts --no-audit --no-fund --omit=dev --no-save --before="${checked}T00:00:00Z" "${specs[@]}" >/dev/null
else
  echo "$id: nothing pinned for $TARGET (see deploy/acp-agents.json)" >&2
  exit 1
fi

[ -x "$new/$cmd" ] || { echo "$id: $cmd is not in what was installed" >&2; exit 1; }
echo "$version" >"$new/.version"
if [ "$asroot" = 1 ]; then
  install -d -m 0755 -o root -g root "$ROOTLIB"
  chown -R root:root "$new"
fi
chmod -R go-w,a+rX "$new"
chmod 0755 "$new"
mkdir -p "$ROOTLIB"
# The swap: the new folder in place, then the old one goes (a turn that runs on it keeps its open files).
rm -rf "$LIB.new" "$LIB.old"
cp -a "$new" "$LIB.new"
[ -e "$LIB" ] && mv -T "$LIB" "$LIB.old"
mv -T "$LIB.new" "$LIB"
rm -rf "$LIB.old"
echo "$id $version installed in $LIB"
