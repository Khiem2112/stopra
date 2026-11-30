# AWS CloudFormation Infrastructure

[`template.yaml`](template.yaml) creates a dedicated VPC and public subnet, an Amazon Linux 2023 x86_64 EC2 instance, two ECR repositories and an encrypted EBS data volume. The root volume is disposable and the data volume mounts at `/srv/stopra-data`. CloudFormation snapshots that data volume on deletion or replacement.

The default Security Group has no inbound access. Systems Manager handles administration and Cloudflare Tunnel provides HTTPS. `ExposeHttpIngress=true` enables inbound port 80 and maps it to the gateway, which speaks HTTP. IMDSv2 is required and its hop limit is `1`.

## Inputs

- `EnvironmentName` names stack resources and selects the runtime hierarchy `/stopra/<environment>/`.
- `VpcCidr` defaults to `10.42.0.0/16`. `PublicSubnetCidr` must be a subnet of that range and defaults to `10.42.1.0/24`.
- `InstanceType` defaults to `c7i-flex.large`. `LatestAmiId` selects an x86_64 Amazon Linux 2023 AMI and `DataVolumeSizeGiB` defaults to `30`.
- `ExposeHttpIngress` defaults to `false` for Cloudflare Tunnel.
- `GitHubRepository` enables GitHub OIDC roles for `OWNER/REPO`. The account needs the GitHub OIDC provider. Publishing trusts `main` and deployment trusts Environment `production`, which should restrict deploys to `main`.
- `MapArtifactBucketName` selects the existing private bucket for the host bundle, map artifacts and database backups. `MapArtifactPrefix` defaults to `bootstrap/hcmc-current`.
- `HostBundleSha256` pins `host-bundles/<sha256>.tar.gz` in the same bucket. The instance role can read that exact bundle and the map prefix, and write under `backups/postgres/`.
- `RuntimeParameterKmsKeyArn` optionally selects a customer-managed key for runtime SSM `SecureString` values. Grant the instance role decrypt access in its key policy.
- `EnableBedrockInvocation` defaults to `false`. Enabling it grants the host IAM invocation on `BedrockFoundationModelArn` and `BedrockInferenceProfileArn`. The Docker runtime uses the configured provider API keys.

## Validate and deploy

Publish the host bundle and initial map artifacts with `script/local/publish_map_artifacts.ps1`. The publisher prints the stack deploy command with the bundle checksum. To check the template and build the host bundle locally, run these commands from the repository root.

```powershell
sam validate --lint --template-file infra/cloudformation/template.yaml --region ap-southeast-1
python infra/cloudformation/build_host_bundle.py "$env:TEMP/stopra-host.tar.gz"
```

On a new EC2 instance, `cfn-init` downloads the pinned host bundle from S3 and verifies its checksum before installation. `stopra-bootstrap.sh` then mounts EBS, synchronizes map artifacts and enables Docker and the backup timer. To apply a new bundle on an existing host, publish with `-Artifacts Host`, update the stack and run `sudo /usr/local/sbin/stopra-refresh-host.sh` in Session Manager. Changes to the bind-mounted gateway config require recreating the gateway during maintenance. See the [deployment runbook](../../docs/DEPLOYMENT.md).

`EcrRepositoryPrefix`, `EcrPublishRoleArn`, `DeployRoleArn`, `DeployDocumentName` and `InstanceId` provide the values used by GitHub Actions. ECR uses immutable SHA tags with a lifecycle limit of 30 images per repository. The deploy role can only invoke the stack's `stopra-<environment>-deploy` document on the tagged stack host. It receives one `ReleaseSha` parameter, a full 40-character lowercase Git SHA. ENV_VAR interpolation requires SSM Agent 3.3.2746.0 or newer.
