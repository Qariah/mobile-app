#!/usr/bin/env bash
# @ai
# scripts/train-ntf06-build-n.sh — build the throwaway "build N" of NTF-06 (a) in the train.
#
# NTF-06 (a) installs build N+1 over build N and expects the "New in this update" notice.
# N+1 must have a NEWER announcement id than N (config/qariahAnnouncement.ts). The train's own
# build is N+1: this script builds N from the same commit with an OLDER id. Why not a build
# N+1 with a newer id (the catalog text before 2026-12-04): that tests a build that nobody
# ships, and a new id needs its English and Arabic text (a unit test fails without it). An
# older id in build N needs no text (build N never posts), and the notice under test is the
# real one of the train build. On 2026-12-04 the train could not run NTF-06, because no build
# had another id (owner-queue #1376).
#
# Usage:
#   bash scripts/train-ntf06-build-n.sh --tree=<train tree> --out=<evidence dir> [--id=2000-01-ntf06-build-n] [--dry-run]
# --dry-run sets the id, checks it, and restores the file, with no build.
#
# It:
#   1. refuses when config/qariahAnnouncement.ts has a change in the tree;
#   2. sets QARIAH_ANNOUNCEMENT_ID to the older id (it must sort before the tree's id);
#   3. builds a --lab APK (no telemetry) with QARIAH_RELEASES_DIR=<out>/ntf06-archive, so the
#      archive never lands in ~/qariah-releases beside the store builds;
#   4. copies it to <out>/ntf06-build-n.apk;
#   5. restores the file with `git checkout` on every path (a trap), and checks it.
# Run it AFTER the uploads of step 4b: it replaces the tree's android/app/build output.
# Never upload build N. Exit 0 = built; 1 = the build failed; 2 = usage or a dirty file.

set -uo pipefail

tree=""
out=""
old_id="2000-01-ntf06-build-n"
dry=""
for a in "$@"; do
  case "$a" in
    --tree=*) tree="${a#--tree=}" ;;
    --out=*) out="${a#--out=}" ;;
    --id=*) old_id="${a#--id=}" ;;
    --dry-run) dry=1 ;;
    -h | --help)
      sed -n '2,27p' "$0"
      exit 0
      ;;
    *)
      echo "train-ntf06-build-n: unknown option '$a'" >&2
      exit 2
      ;;
  esac
done
[ -d "$tree" ] && [ -n "$out" ] || {
  echo "train-ntf06-build-n: give --tree=<train tree> --out=<evidence dir>" >&2
  exit 2
}
file="config/qariahAnnouncement.ts"
if ! git -C "$tree" diff --quiet -- "$file"; then
  echo "train-ntf06-build-n: $file has a change in $tree; restore it first" >&2
  exit 2
fi
cur="$(grep -E "^export const QARIAH_ANNOUNCEMENT_ID" "$tree/$file" | sed -E "s/.*'([^']*)'.*/\1/")"
if [ -z "$cur" ] || [[ "$cur" == *"null"* ]]; then
  echo "train-ntf06-build-n: the tree's announcement id is null: NTF-06 (a) has nothing to announce" >&2
  exit 2
fi
if [[ ! "$old_id" < "$cur" ]]; then
  echo "train-ntf06-build-n: '$old_id' does not sort before the tree's id '$cur'" >&2
  exit 2
fi
mkdir -p "$out" || exit 2

restore() {
  git -C "$tree" checkout -- "$file"
  if git -C "$tree" diff --quiet -- "$file"; then
    echo "train-ntf06-build-n: restored $file"
  else
    echo "train-ntf06-build-n: FAIL $file is still changed in $tree" >&2
  fi
}
trap restore EXIT

perl -pi -e "s/^(export const QARIAH_ANNOUNCEMENT_ID: string \| null = )'[^']*';/\$1'$old_id';/" "$tree/$file"
grep -q "'$old_id'" "$tree/$file" || {
  echo "train-ntf06-build-n: could not set the id in $file" >&2
  exit 2
}
echo "train-ntf06-build-n: build N with id '$old_id' (the train build has '$cur')"
if [ -n "$dry" ]; then
  echo "train-ntf06-build-n: dry run, no build"
  exit 0
fi
(
  cd "$tree" || exit 1
  QARIAH_RELEASES_DIR="$out/ntf06-archive" bash scripts/android-archive.sh --lab
) >"$out/ntf06-build-n.log" 2>&1
rc=$?
apk="$tree/android/app/build/outputs/apk/release/app-release.apk"
if [ "$rc" -ne 0 ] || [ ! -f "$apk" ]; then
  echo "train-ntf06-build-n: FAIL the build exited $rc; log $out/ntf06-build-n.log" >&2
  exit 1
fi
cp "$apk" "$out/ntf06-build-n.apk"
echo "train-ntf06-build-n: build N is $out/ntf06-build-n.apk (never upload it)"
