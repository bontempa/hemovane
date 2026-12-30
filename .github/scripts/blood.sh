#!/usr/bin/env bash
# Source on Ubuntu 24.04, on the native runner for each architecture.
set -euo pipefail
version=0.0.28
case $(uname -m) in
  x86_64) arch=x86_64; digest=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b ;;
  aarch64) arch=arm64; digest=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce ;;
  *) exit 1 ;;
esac
sdk=$(mktemp -d)
url=https://github.com/anomalyco/blood/releases/download/v$version
asset="blood-$version-linux-$arch.tar.gz"
archive="$sdk/$asset"
cached="${BLOOD_SDK_DOWNLOAD_DIR:-$sdk}/$asset"
if [[ -f $cached ]] && printf '%s  %s\n' "$digest" "$cached" | sha256sum -c --status; then
  archive=$cached
else
  curl --retry 3 -fsSL "$url/$asset" -o "$archive"
  printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -
  if [[ $cached != "$archive" ]]; then
    install -D -m 0644 "$archive" "$cached"
  fi
fi
tar xzf "$archive" -C "$sdk"
export PATH="$sdk:/usr/lib/llvm-18/bin:$PATH" BLOOD_CPU=generic
export BLOOD_CC=/usr/bin/clang-18 BLOOD_CACHE_DIR="$HOME/.cache/blood"
mkdir -p -m 700 "$BLOOD_CACHE_DIR"
chmod 700 "$BLOOD_CACHE_DIR"
blood --version | awk -v version="$version" 'NR == 1 { print; match_version = ($2 == version) } END { exit !match_version }'
blood pkg fetch
