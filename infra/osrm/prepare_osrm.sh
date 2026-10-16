#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OSM_PBF="${PROJECT_ROOT}/data/osm/hcmc.osm.pbf"
OSRM_DIR="${PROJECT_ROOT}/data/osrm"

if [[ ! -f "${OSM_PBF}" ]]; then
  echo "Missing ${OSM_PBF}. Run script/download_hcmc_osm.ps1 first." >&2
  exit 1
fi

mkdir -p "${OSRM_DIR}"
cp "${OSM_PBF}" "${OSRM_DIR}/hcmc.osm.pbf"

# Disable MSYS path rewriting on Windows Git Bash so container paths remain intact
export MSYS_NO_PATHCONV=1

# Build Multi-Level Dijkstra routing graph for Ho Chi Minh City
docker run --rm -v "${OSRM_DIR}:/data" ghcr.io/project-osrm/osrm-backend:latest \
  osrm-extract -p /opt/car.lua /data/hcmc.osm.pbf

docker run --rm -v "${OSRM_DIR}:/data" ghcr.io/project-osrm/osrm-backend:latest \
  osrm-partition /data/hcmc.osrm

docker run --rm -v "${OSRM_DIR}:/data" ghcr.io/project-osrm/osrm-backend:latest \
  osrm-customize /data/hcmc.osrm

echo "OSRM graph prepared in ${OSRM_DIR}"
