# Infrastructure and Deployment Layer

This folder centralizes container orchestration and routing engine preprocessing for Stopra:

- `docker/`: Full-stack `docker-compose.yml` (FastAPI, PostGIS, OSRM, Redis, Nginx frontend proxy) plus Nginx same-origin reverse-proxy configuration (`/` serves the React PWA; `/api/` proxies internally to FastAPI).
- `osrm/`: Offline preprocessing script (`prepare_osrm.sh`) compiling `hcmc.osm.pbf` into persistent MLD graph artifacts for the OSRM container.
