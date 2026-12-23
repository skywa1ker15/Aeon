#!/usr/bin/env bash
# site-data.sh DIST: puts the newest world data into DIST/data and checks the size of the site.
set -uo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

dist="${1:?folder of the built site}"
readonly WARN_MB=900 # GitHub Pages allows 1 GB.

copy_data() {
  ! data_is_empty || { warn "The $DATA_BRANCH branch holds no world yet, so the site will say so. The first run of \"Advance the world\" creates it."; return 0; }
  aeon publish --out "$dist/data"
}
with_attempts copy_data || exit 1

size="$(du -sm "$dist" | cut -f1)"
say "The site is $size MB."
summary "The site is $size MB of the 1,000 MB that GitHub Pages allows."
((size < WARN_MB)) || warn "The site is $size MB and GitHub Pages stops at 1 GB. See docs/LIMITS.md, \"Storage\"."
