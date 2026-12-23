#!/usr/bin/env bash
# Runs every "-- name: X" block of a query file N times with EXPLAIN (ANALYZE, BUFFERS)
# and prints: name, median execution ms of runs 2..N (warm), pages touched in the last run.
# Usage: measure.sh <queries.sql> [runs]
# PSQL defaults to the local dev container and the production copy database.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
QUERIES="$1"; RUNS="${2:-5}"
# The first run warms the cache and is left out of the median, so at least two are needed.
[[ "$RUNS" =~ ^[0-9]+$ ]] && (( RUNS >= 2 )) || { echo "runs must be a number >= 2" >&2; exit 1; }
PSQL="${PSQL:-docker exec -i badman-next-postgres-1 psql -U badman -d badman_prod_copy}"

awk '/^-- name: /{name=$3; next} name{blocks[name]=blocks[name] $0 "\n"; if(!(name in seen)){order[++n]=name; seen[name]=1}}
     END{for(i=1;i<=n;i++){printf "%s\x1e%s\x1f", order[i], blocks[order[i]]}}' "$QUERIES" |
while IFS=$'\x1e' read -r -d $'\x1f' name sql; do
  script="$(cat "$DIR/params.sql")
\\pset format unaligned
\\pset tuples_only on"
  for _ in $(seq "$RUNS"); do
    script+="
EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql%;*};"
  done
  echo "$script" | $PSQL -q -X 2>&1 | jq -s -r --arg name "$name" '
    (map(.[0]["Execution Time"]) | .[1:] | sort) as $warm
    | ($warm | if length % 2 == 1 then .[length/2|floor] else (.[length/2-1] + .[length/2]) / 2 end) as $median
    | (last[0].Plan) as $p
    | "\($name)\t\($median*100|round/100) ms\t\(($p["Shared Hit Blocks"] + $p["Shared Read Blocks"])) pages"'
done
