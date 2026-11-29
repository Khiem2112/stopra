#!/bin/bash
set -euo pipefail

# shellcheck source=stopra-common.sh
source /usr/local/sbin/stopra-common.sh
stopra_load_host
stopra_lock

/opt/aws/bin/cfn-init --stack "$STOPRA_STACK_NAME" --resource StopraHost --region "$AWS_REGION"
systemctl daemon-reload
systemctl enable --now stopra-backup-db.timer
