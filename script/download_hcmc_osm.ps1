$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$OsmDir = Join-Path $ProjectRoot "data\osm"
New-Item -ItemType Directory -Force -Path $OsmDir | Out-Null

$VietnamPbfUrl = "https://download.geofabrik.de/asia/vietnam-latest.osm.pbf"
$VietnamPbfPath = Join-Path $OsmDir "vietnam-latest.osm.pbf"
$HcmcPbfPath = Join-Path $OsmDir "hcmc.osm.pbf"

if (-not (Test-Path $VietnamPbfPath)) {
    Write-Host "Downloading Vietnam OSM extract from Geofabrik..."
    Invoke-WebRequest -Uri $VietnamPbfUrl -OutFile $VietnamPbfPath
} else {
    Write-Host "Found existing Vietnam extract at $VietnamPbfPath"
}

Write-Host "Clipping Ho Chi Minh City bounding box (106.35,10.35,107.05,11.16) via Docker osmium..."
docker run --rm -v "${OsmDir}:/data" iboates/osmium:latest `
    extract --bbox=106.35,10.35,107.05,11.16 `
    /data/vietnam-latest.osm.pbf `
    --output=/data/hcmc.osm.pbf `
    --overwrite

Write-Host "Ho Chi Minh City extract ready at $HcmcPbfPath"
