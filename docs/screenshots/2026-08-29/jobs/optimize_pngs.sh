#!/bin/sh
# Lossless recompression of job-rendered PNGs. Keeps a file only if it got smaller and decodes to the
# same pixels (`magick compare -metric AE` = 0). Date/time chunks are left out, so a re-render of the
# same job gives the same bytes. Default: PNGs changed against HEAD under the job-rendered folders;
# pass paths to choose. Never the ui/ captures, feat-measure or feat-coordinates (the capture spec's).
#   sh docs/screenshots/2026-08-29/jobs/optimize_pngs.sh [file.png ...]
set -eu
cd "$(dirname "$0")/.."
if [ $# -eq 0 ]; then
  set -- $(git status --porcelain --untracked-files=all -- home hero brain features modalities motion |
    awk '$1 != "D" { print $NF }' | sed 's|^docs/screenshots/2026-08-29/||' | grep '\.png$' |
    grep -v -e 'feat-measure' -e 'feat-coordinates' || true)
fi
tmp=$(mktemp -d)
for f in "$@"; do
  out="$tmp/x.png"
  magick "$f" -strip -define png:exclude-chunks=date,time,tIME -define png:compression-level=9 \
    -define png:compression-filter=5 -define png:compression-strategy=1 "$out"
  ae=$(magick compare -metric AE "$f" "$out" null: 2>&1 | cut -d' ' -f1) || true
  a=$(wc -c < "$f"); b=$(wc -c < "$out")
  if [ "$ae" = 0 ] && [ "$b" -lt "$a" ]; then mv "$out" "$f"; echo "kept $a -> $b $f"; else echo "skip ae=$ae $a -> $b $f"; fi
done
rm -rf "$tmp"
