#!/bin/sh
# Download the Basketball-Reference CSVs that build.py reads.
# Source: https://github.com/sumitrodatta/bball-reference-datasets
set -e
cd "$(dirname "$0")"
mkdir -p raw
BASE=https://raw.githubusercontent.com/sumitrodatta/bball-reference-datasets/master/Data
for f in "Player Per Game" "Advanced" "Team Abbrev"; do
  echo "Downloading $f.csv"
  curl -sfL -o "raw/$f.csv" "$BASE/$(echo "$f" | sed 's/ /%20/g').csv"
done
