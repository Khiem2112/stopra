# Ho Chi Minh City CI fixtures

`seed_ci_places.sql` seeds normalized test records and refreshes the derived place taxonomy. Address records are CI inputs. Production uses the full map bootstrap.

`hcmc_ci_minimal.osm.pbf` is a 2,348,300-byte road subset from the Geofabrik Vietnam extract at replication sequence `4981` (`2026-11-25T21:22:46Z`). The crop covers the downtown, Cát Lái and Suối Tiên coordinates used by the backend tests. It includes selected drivable highway ways, restriction relations and their references. Copyright OpenStreetMap contributors. The extract is available under the Open Database License. [OpenStreetMap attribution and license](https://www.openstreetmap.org/copyright), [Geofabrik Vietnam extract](https://download.geofabrik.de/asia/vietnam.html)

To regenerate from an available Vietnam extract, use Osmium 1.19.0 and the following crop and filter.

```bash
osmium extract --bbox=106.675,10.752,106.816,10.884 --strategy=complete_ways \
  vietnam-latest.osm.pbf --output=hcmc-ci-crop.osm.pbf
osmium tags-filter hcmc-ci-crop.osm.pbf \
  'w/highway=motorway,motorway_link,trunk,trunk_link,primary,primary_link,secondary,secondary_link,tertiary,tertiary_link,residential,unclassified,living_street,service' \
  'r/type=restriction' --remove-tags --output=testing/fixtures/ci/hcmc_ci_minimal.osm.pbf
```

From the repository root, the same services and commands as CI can be run on a Docker-enabled Bash host with Python 3.12.

```bash
export APP_ENV=ci
export DATABASE_URL=postgresql+asyncpg://stopra:stopra_ci_password@127.0.0.1:25432/stopra_test_ci
export REDIS_URL=redis://127.0.0.1:26379/0
export OSRM_BASE_URL=http://127.0.0.1:25000
python -m pip install -e './app/backend[dev,ingest]'
bash testing/fixtures/ci/prepare_graph.sh
docker compose -f testing/fixtures/ci/compose.yml up -d --wait postgres redis osrm
(cd app/backend && python -m app.core.migrations)
docker compose -f testing/fixtures/ci/compose.yml exec -T postgres psql -X -v ON_ERROR_STOP=1 \
  -U stopra -d stopra_test_ci < testing/fixtures/ci/seed_ci_places.sql
(cd app/backend && ruff check . ../../script/seed_osm_places.py ../../script/seed_overture_places.py && pytest -rs)
docker compose -f testing/fixtures/ci/compose.yml down --volumes
```
