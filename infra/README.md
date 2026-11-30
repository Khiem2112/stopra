# Infrastructure and Deployment

Stopra runs Docker Compose on one EC2 host managed by CloudFormation. Cloudflare HTTPS connects to the same-origin Nginx gateway. The application databases and routing services run on private Docker networks.

- [`docker/`](docker/) contains the local Compose setup, the production stack with `blue` and `green` release slots, and the Nginx configuration. Production keeps PostgreSQL, Redis, OSRM, the gateway and the Cloudflare connector running during application releases.
- [`osrm/`](osrm/) contains offline OSRM preprocessing. Build a release graph from the Ho Chi Minh City OSM extract and publish it with a PostgreSQL place-data dump. CloudFormation bootstrap downloads and verifies the artifacts on the EBS volume.
- [`cloudformation/`](cloudformation/) contains the AWS template, the host bundle builder, and the CloudFormation guide. The EC2 instance uses SSM for administration.
- [`ec2/`](ec2/) contains the bootstrap, volume mount, artifact sync, deploy, rollback and backup scripts. CloudFormation installs them from the S3 host bundle published by `script/local/publish_map_artifacts.ps1`.
- [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) defines the active pipeline. CI uses the isolated [Ho Chi Minh City fixtures](../testing/fixtures/ci/) to test the backend and smoke-test the application images. The `main` workflow can publish to ECR and deploy through the stack's SSM Document.

Follow the [deployment runbook](../docs/DEPLOYMENT.md) to provision a host, configure a GitHub release and operate backups or map updates.
