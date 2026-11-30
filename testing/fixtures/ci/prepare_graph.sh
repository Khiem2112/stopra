#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
fixture_dir="$project_root/testing/fixtures/ci"
graph_dir="$project_root/data/testing/ci-osrm"
image="$(docker compose -f "$fixture_dir/compose.yml" config --images osrm)"

mkdir -p "$graph_dir"
cp "$fixture_dir/hcmc_ci_minimal.osm.pbf" "$graph_dir/hcmc.osm.pbf"

export MSYS_NO_PATHCONV=1
osrm=(docker run --rm)
# Docker Desktop translates Windows bind mounts without the Git Bash host UID.
if [[ $OSTYPE != msys* ]]; then
    osrm+=(--user "$(id -u):$(id -g)")
fi
osrm+=(--mount "type=bind,source=$graph_dir,target=/data" "$image")
"${osrm[@]}" osrm-extract --threads 4 -p /opt/car.lua /data/hcmc.osm.pbf
"${osrm[@]}" osrm-partition --threads 4 /data/hcmc.osrm
"${osrm[@]}" osrm-customize --threads 4 /data/hcmc.osrm
rm -- "$graph_dir/hcmc.osm.pbf"
