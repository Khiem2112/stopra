# Infrastructure and Deployment Layer

This folder centralizes container orchestration, routing engine preprocessing, CI templates, and AWS CloudFormation Infrastructure-as-Code for Stopra:

- `docker/`: Full-stack `docker-compose.yml` (FastAPI, PostGIS, OSRM, Redis, Nginx frontend proxy, and optional `cloudflared` Cloudflare Tunnel) plus Nginx same-origin reverse-proxy configuration (`/` serves the React PWA; `/api/` proxies internally to FastAPI).
- `osrm/`: Offline preprocessing script (`prepare_osrm.sh`) compiling `hcmc.osm.pbf` into persistent MLD graph artifacts for the OSRM container.
- `cloudformation/`: AWS CloudFormation template provisioning the single-node EC2 runtime, persistent EBS storage for PostGIS and OSRM data, minimal Security Group, and IAM Instance Profile (SSM administration plus optional Bedrock permissions; external LLM providers such as Gemini, OpenAI, or Claude are called independently via environment API keys).
- `github-actions/` mirrors the [active workflow](../.github/workflows/ci.yml). It runs CI and publishes application images to ECR after a successful push to `main` when the OIDC role is configured. The [deployment runbook](../docs/DEPLOYMENT.md) covers pulling a selected release on EC2.

## Deployment Architecture Decision

For a city-scale Ho Chi Minh City deployment, Stopra intentionally standardizes on **Docker Compose on a single AWS EC2 host + AWS CloudFormation + Cloudflare HTTPS subdomain** (via DNS proxy or Cloudflare Tunnel) rather than Kubernetes or Terraform. This eliminates cluster control-plane cost and orchestration complexity while keeping PostGIS, Redis, and OSRM private inside the Docker network and providing zero-CORS HTTPS access for mobile PWA features (GPS geolocation and voice input).
