# AWS CloudFormation Infrastructure

This directory contains the AWS CloudFormation template that provisions Stopra's single-node AWS runtime (`stopra-stack.yaml`).

## Provisioned Resources

- **IAM Role and Instance Profile**: Grants the EC2 host AWS Systems Manager (`AmazonSSMManagedInstanceCore`) for keyless administration without opening SSH port 22, plus optional `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` permissions (unused if Stopra calls external LLM APIs such as Gemini, OpenAI, or Claude via environment API keys).
- **EC2 Compute Host**: Runs Docker and Docker Compose v2 on Amazon Linux 2023 (defaults to `t3.medium` with 4 GiB RAM to keep PostGIS indexes and the Ho Chi Minh City OSRM graph resident in memory).
- **Persistent Encrypted EBS Volume** is attached to the host with `DeletionPolicy: Snapshot`. Follow the [deployment runbook](../../docs/DEPLOYMENT.md#cấp-ec2-và-mount-ổ-dữ-liệu) to mount it at `/srv/stopra-data` and configure Compose to store PostgreSQL/PostGIS data and OSRM artifacts there.
- **Security Group**: Defaults to zero inbound ports when paired with Cloudflare Tunnel (`cloudflared`) and AWS SSM. Set `ExposeHttpIngress=true` only if routing traffic directly via Cloudflare DNS proxy to port 80/443.
- **ECR repositories** retain release images under immutable commit SHA tags. The EC2 role can pull from both repositories. Set `GitHubRepository=OWNER/REPO` to enable a separate OIDC role that can publish from `main`. Follow the [deployment runbook](../../docs/DEPLOYMENT.md) to configure the GitHub variables.

## Validation and Deployment

Validate template syntax locally with AWS CLI:

```powershell
aws cloudformation validate-template --template-body file://infra/cloudformation/stopra-stack.yaml
```

Deploy the stack into an existing VPC and subnet:

```powershell
aws cloudformation deploy `
  --stack-name stopra-dev `
  --template-file infra/cloudformation/stopra-stack.yaml `
  --capabilities CAPABILITY_NAMED_IAM `
  --parameter-overrides `
    EnvironmentName=dev `
    VpcId=vpc-xxxxxxxx `
    SubnetId=subnet-xxxxxxxx `
    InstanceType=t3.medium `
    ExposeHttpIngress=false
```
