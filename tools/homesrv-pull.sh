#!/bin/sh
# Runs on the home server (cron, every 5 minutes): when GitHub has a newer release, downloads its installer
# into the folder a web server serves (Caddy) and keeps the newest KEEP versions.
# The portable exe stays on GitHub only.
#
# Setup (once):  ~/t3-theme-studio/pull.sh          (this file, chmod +x)
#                (optional) T3TS_GITHUB_TOKEN env var: only needed for a private fork; the public repo needs none
#                crontab: */5 * * * * $HOME/t3-theme-studio/pull.sh >> $HOME/t3-theme-studio/pull.log 2>&1
set -eu

REPO=kerupu526/t3-theme-studio
BASE=${T3TS_HOME:-$HOME/t3-theme-studio}
DIR=$BASE/releases
KEEP=3
TOKEN=${T3TS_GITHUB_TOKEN:-}

get() { # get <accept> <url> [curl args…]
  accept=$1; url=$2; shift 2
  if [ -n "$TOKEN" ]; then set -- -H "Authorization: Bearer $TOKEN" "$@"; fi
  curl -fsSL --retry 3 -H "Accept: $accept" -H "X-GitHub-Api-Version: 2022-11-28" "$@" "$url"
}

rel=$(get application/vnd.github+json "https://api.github.com/repos/$REPO/releases/latest")
tag=$(printf '%s' "$rel" | jq -r .tag_name)
v=${tag#v}
# 1.0+ (Tauri) publishes latest.json; 0.x (Electron) published latest.yml + a blockmap
if [ -f "$DIR/latest.json" ] && [ "$(jq -r .version "$DIR/latest.json")" = "$v" ]; then exit 0; fi

tmp=$(mktemp -d "$BASE/.pull.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
for f in "T3-Theme-Studio-Setup-$v.exe" latest.json; do
  id=$(printf '%s' "$rel" | jq -r --arg n "$f" '.assets[] | select(.name == $n) | .id')
  if [ -z "$id" ]; then echo "$(date '+%F %T') $tag: $f 아직 없음"; exit 0; fi
  get application/octet-stream "https://api.github.com/repos/$REPO/releases/assets/$id" -o "$tmp/$f"
done
[ "$(jq -r .version "$tmp/latest.json")" = "$v" ] || { echo "$(date '+%F %T') $tag: latest.json 버전이 달라요"; exit 1; }

mkdir -p "$DIR"
mv "$tmp/T3-Theme-Studio-Setup-$v.exe" "$DIR/"
rm -f "$DIR/latest.yml"
mv "$tmp/latest.json" "$DIR/latest.json" # last, so a reader never sees a version whose files aren't there yet

# keep the newest KEEP versions (by semver in the file names)
cd "$DIR"
ls | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | sort -uV | head -n -"$KEEP" | while read -r old; do
  rm -f -- *-"$old".exe *-"$old".exe.blockmap *-"$old"-portable.exe *-"$old".vsix
  echo "$(date '+%F %T') 지운 버전: $old"
done
echo "$(date '+%F %T') $tag 받음"
