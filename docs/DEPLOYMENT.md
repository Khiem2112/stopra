# Deploying Stopra on EC2

Stopra runs on a single Amazon Linux 2023 x86_64 EC2 instance. Cloudflare Tunnel provides HTTPS on a subdomain. The Nginx gateway serves the PWA and forwards `/api/` on the same origin. PostgreSQL, Redis, and OSRM communicate only within Docker. The security group blocks all inbound connections by default. Administer EC2 through AWS Systems Manager Session Manager.

## Upload the host bundle and map data to S3

Prerequisites: PowerShell 7, Python 3.12 or later, `tar`, Docker, an authenticated AWS CLI, a local PostgreSQL database populated with HCMC places, and an OSRM MLD graph compiled offline with the [graph preparation script](../infra/osrm/prepare_osrm.sh). The CI dataset is for testing only.

Run the publisher from the repository root on the operator's machine.

```powershell
.\script\local\publish_map_artifacts.ps1 `
  -BucketName 'stopra-prod-maps-123456789012' `
  -Region 'ap-southeast-1' `
  -Prefix 'bootstrap/hcmc-current' `
  -StackName 'stopra-prod' `
  -EnvironmentName 'prod' `
  -GitHubRepository 'OWNER/REPO' `
  -DryRun
```

Replace `stopra-prod-maps-123456789012` with Stopra's private bucket name in the deployment region. `-DryRun` prepares and validates local artifacts. Then rerun without this flag to create or configure the bucket and upload them.

- `host-bundles/<sha256>.tar.gz` contains the `infra/ec2` scripts, systemd units, and production Compose/Nginx configuration. The object name is the bundle's SHA256.
- `bootstrap/hcmc-current/` contains `hcmc-places.dump`, `hcmc-osrm.tar.gz`, `manifest.json`, and `SHA256SUMS`. The dump includes `places`, `place_sources`, and the `places_id_seq` sequence. Use `-PlacesDumpPath` for an existing PostgreSQL 15 dump with exactly these objects. Use `-OsrmDirectory` if the graph is outside `data/osrm`.
- `backups/postgres/` receives user-data backups from the EC2 timer after the application starts. The restore procedure is at the end of this document.

## Provision infrastructure and verify the host

For CD, create the GitHub OIDC provider `token.actions.githubusercontent.com` with audience `sts.amazonaws.com` once in the AWS account. After uploading, run the publisher's printed `aws cloudformation deploy` command. It passes `MapArtifactBucketName`, `MapArtifactPrefix`, and `HostBundleSha256`. Keep `ExposeHttpIngress=false` for the tunnel. Find the instance ID in the stack and connect through Session Manager with these commands.

```powershell
aws cloudformation describe-stacks --region ap-southeast-1 --stack-name stopra-prod --query 'Stacks[0].Outputs'
aws ssm start-session --region ap-southeast-1 --target i-REPLACE_ME
```

Use the stack's `InstanceId` value. On the host, `UserData` invokes `cfn-init` to download the host bundle using the EC2 IAM role, verify SHA256, and extract it. `stopra-bootstrap.sh` then installs Compose, mounts EBS at `/srv/stopra-data`, and synchronizes the map dataset to EBS. Verify bootstrap before enabling deployment.

```bash
sudo cloud-init status --wait --long
sudo test -f /var/lib/stopra/bootstrap-ready
sudo cat /var/lib/stopra/host-bundle.sha256
findmnt /srv/stopra-data
sudo systemctl status stopra-backup-db.timer
```

If bootstrap fails, inspect `/var/log/cloud-init-output.log` and `/var/log/cfn-init-cmd.log`. Schedule maintenance when migrating a running stack from a template with an embedded bundle to this template. The transition changes `UserData`, causing CloudFormation to restart the EBS-root EC2 instance. Back up first and inspect the change set. [CloudFormation EC2 update behavior](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-ec2-instance.html#cfn-ec2-instance-userdata)

## Update host scripts or configuration

Run the publisher with `-Artifacts Host` and the current bucket, region, and stack name. Apply the printed CloudFormation command to change `HostBundleSha256`. Then run `sudo /usr/local/sbin/stopra-refresh-host.sh` through Session Manager and compare `/var/lib/stopra/host-bundle.sha256` with the published hash. If the gateway configuration changes, recreate the gateway container during maintenance. Retain host bundles still referenced by a stack in S3 so replacement EC2 instances can bootstrap.

## Runtime configuration and GitHub Actions

Create a remotely managed Cloudflare Tunnel and configure a public HTTPS hostname pointing to `http://gateway:80`. Store its token as `CLOUDFLARE_TUNNEL_TOKEN` in the runtime configuration. Add the HTTPS hostname to `CORS_ORIGINS` and check Cloudflare DNS. `ExposeHttpIngress=true` opens only HTTP port 80; the host does not terminate TLS itself.

Choose one runtime configuration source. `/etc/stopra/stopra.env` must be a regular file owned by `root`, with mode `0600` and Docker Compose dotenv syntax. If absent, the host reads direct parameters such as `/stopra/prod/POSTGRES_PASSWORD` from SSM Parameter Store and writes a mode-`0600` file under `/run/stopra/`. Store secrets as `SecureString`. For a customer-managed KMS key, configure `RuntimeParameterKmsKeyArn` and grant decrypt access in the key policy. Use uppercase variable names and one value per line.

Required settings include `POSTGRES_PASSWORD` and, when using the tunnel, `CLOUDFLARE_TUNNEL_TOKEN`. If the password contains URL-reserved characters, set `POSTGRES_PASSWORD_URLENCODED` to its percent-encoded value so Compose can construct `DATABASE_URL`. Use the same `POSTGRES_USER`, `POSTGRES_DB`, and password as the initialized PostgreSQL data on EBS. For admin or voice features, configure `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `ELEVENLABS_API_KEY`, and `ELEVENLABS_VOICE_ID` as needed. Set API keys for enabled LLM providers according to [.env.example](../.env.example).

Create the GitHub Environment `production` and restrict its deployment branch to `main`. Set these repository variables.

- `STOPRA_AWS_REGION`: the stack's AWS region.
- `STOPRA_ECR_REPOSITORY_PREFIX`: `EcrRepositoryPrefix`.
- `STOPRA_ECR_PUBLISH_ROLE_ARN`: `EcrPublishRoleArn`.
- `STOPRA_SSM_DEPLOY_ROLE_ARN`: `DeployRoleArn`.
- `STOPRA_SSM_DOCUMENT_NAME`: `DeployDocumentName`.
- `STOPRA_INSTANCE_ID`: `InstanceId`.
- `STOPRA_SSM_DEPLOY_ENABLED`: `true` after bootstrap and runtime configuration are complete.

## Releases and rollback

Pull requests and pushes to `main` run Ruff, the full pytest suite with disposable PostgreSQL/PostGIS, Redis, and OSRM, plus `npm ci`, TypeScript type checking, and the frontend build. On pushes to `main` with an ECR role configured, Buildx builds both images tagged with the full commit SHA, checks that exact image pair through Nginx at `/`, `/api/v1/live`, and `/api/v1/health`, then pushes missing tags to ECR. When deployment is enabled, the workflow uses the `production` environment's role to invoke the fixed SSM Document with `ReleaseSha`. It checks that the commit is still at the head of `main` before sending the command, serializes deployments, and records SSM results in the job summary.

On EC2, deployment runs migrations once before starting the new slot. If the database has no places, deployment restores the bootstrap dump, rebuilds `place_search_tags`, and verifies record counts against the manifest. The candidate slot is checked directly through Docker for the homepage, all three dependency health checks, geocoding of `120 Nguyễn Huệ`, and a route between two coordinates with `routing_mode=osrm`. Once checks pass, the gateway switches upstreams using `nginx -t` and a reload, verifies again through the gateway, waits for requests to drain, and stops the old slot. If post-reload checks fail, the script restores the previous upstream and reports deployment failure. Keep migrations compatible with both releases while the slots run together.

To return to the previous release through Session Manager, run rollback. It restarts the previous image pair and runs the same validation gates. Applied migrations remain in effect.

```bash
sudo /usr/local/sbin/stopra-deploy.sh --rollback
```

To deploy a specific SHA manually, pass the full SHA instead of `--rollback`. Monitor the GitHub job summary or read results directly in Session Manager. After deployment, check HTTPS on the Cloudflare hostname and test GPS or the microphone on a real device when using voice features.

## Update map data

Compile the new graph offline and run `script/local/publish_map_artifacts.ps1` with `-Artifacts Map` and the current bucket and prefix. Through Session Manager, run synchronization to verify checksums, download the new data, and update the EBS pointer. S3 bootstrap data only restores automatically into an empty database. To update places in a serving database, use a verified offline import procedure that preserves references to existing place IDs.

```bash
sudo /usr/local/sbin/stopra-sync-map-data.sh
sudo /usr/local/sbin/stopra-sync-map-data.sh --restart-osrm
```

Use `--restart-osrm` only when switching the running container to the new graph. The command attempts to restore the old graph if the new graph is unhealthy. Routes may temporarily use `fallback_haversine` while OSRM restarts.

## PostgreSQL backups and recovery

`stopra-backup-db.timer` runs nightly at 03:00 Vietnam time (20:00 UTC the previous day). It stores a dynamic-data dump and SHA256 checksum under `backups/postgres/` in the private bucket. Retain the corresponding bootstrap dump if place data and referenced IDs need reconstruction. To take a full database backup on demand, run these commands on the host.

```bash
sudo /usr/local/sbin/stopra-backup-db.sh --full
sudo journalctl -u stopra-backup-db.service
```

Use an operator account with read access to the backup prefix to download the dump and `<timestamp>.dump.sha256`. Verify the checksum in the directory containing both files. Set `PGHOST`, `PGUSER`, and credentials for an isolated PostGIS 15 instance before rehearsing a full restore into a new database.

```bash
dump='<timestamp>.dump'
sha256sum --check "$dump.sha256"
createdb --template=template0 stopra_restore
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname=stopra_restore "$dump"
```

For a dynamic-data backup, first prepare a compatible schema and load a place dump retaining the original IDs. Use `pg_restore --list` to generate a restore list and compare the backup's `schema_migrations` with the target database. Once the migration ledger matches, remove `TABLE DATA public schema_migrations` from the list and pass the verified list using `--use-list`. Check row counts, referential constraints, and smoke tests against restored data before switching traffic. [CloudFormation infrastructure details](../infra/cloudformation/README.md)
