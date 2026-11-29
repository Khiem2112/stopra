#!/bin/bash

STOPRA_DATA_DIR=/srv/stopra-data
STOPRA_RUN_DIR=/run/stopra
STOPRA_UPSTREAM_DIR=$STOPRA_DATA_DIR/deploy/upstream
STOPRA_ACTIVE_CONFIG=$STOPRA_UPSTREAM_DIR/active-upstream.conf
STOPRA_OSRM_IMAGE=ghcr.io/project-osrm/osrm-backend:v26.11.0-debian

stopra_die() {
    printf 'Stopra: %s\n' "$*" >&2
    exit 1
}

stopra_require_root() {
    [[ $EUID -eq 0 ]] || stopra_die 'This command requires root.'
}

stopra_load_host() {
    stopra_require_root
    [[ -f /etc/stopra/host.env && ! -L /etc/stopra/host.env && $(stat -c '%u:%a' /etc/stopra/host.env) == 0:600 ]] ||
        stopra_die '/etc/stopra/host.env must be a root-owned regular file with mode 0600.'
    # CloudFormation installs this shell file with validated values and root-only write access.
    # shellcheck source=/dev/null
    source /etc/stopra/host.env
    : "${AWS_REGION:?Missing host AWS region}"
    : "${STOPRA_ENVIRONMENT:?Missing host environment name}"
    export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION" AWS_PAGER=''
}

stopra_require_mount() {
    mountpoint -q "$STOPRA_DATA_DIR" || stopra_die "$STOPRA_DATA_DIR is not mounted."
}

stopra_lock() {
    install -d -m 0700 "$STOPRA_RUN_DIR"
    [[ -d /run/lock ]] || install -d -m 0755 /run/lock
    exec 9>/run/lock/stopra-operation.lock
    flock -w "${1:-0}" 9 || stopra_die 'Another deployment, map update or backup is running.'
}

stopra_release_from_config() {
    sed -n 's/^# release: *//p' "$STOPRA_ACTIVE_CONFIG"
}

stopra_osrm_dir() {
    docker inspect --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' stopra-osrm 2>/dev/null
}

stopra_prepare_compose() {
    local env_temp
    local env_file=/etc/stopra/stopra.env
    if [[ -e $env_file ]]; then
        [[ -f $env_file && ! -L $env_file && $(stat -c '%u:%a' "$env_file") == 0:600 ]] ||
            stopra_die "$env_file must be a root-owned regular file with mode 0600."
    else
        env_file=$STOPRA_RUN_DIR/stopra.env
        env_temp=$(mktemp "$STOPRA_RUN_DIR/environment.XXXXXX")
        if ! aws ssm get-parameters-by-path --path "/stopra/$STOPRA_ENVIRONMENT" --with-decryption --output json |
            python3 -c '
import json
import re
import sys

parameters = json.load(sys.stdin)["Parameters"]
for parameter in sorted(parameters, key=lambda item: item["Name"]):
    name = parameter["Name"].rsplit("/", 1)[-1]
    value = parameter["Value"]
    if not re.fullmatch(r"[A-Z_][A-Z0-9_]*", name) or any(char in value for char in "\x00\r\n"):
        raise SystemExit("Parameter Store requires uppercase Compose variable names and single-line values.")
    encoded = json.dumps(value.replace("$", "$$"), ensure_ascii=False)
    print(f"{name}={encoded}")
' >"$env_temp"
        then
            rm -f -- "$env_temp"
            stopra_die 'Unable to load the environment from Parameter Store.'
        fi
        mv -fT -- "$env_temp" "$env_file"
    fi

    export STOPRA_ECR_REGISTRY STOPRA_ECR_REPOSITORY_PREFIX STOPRA_UPSTREAM_DIR
    export OSRM_IMAGE="$STOPRA_OSRM_IMAGE"
    compose=(docker compose --project-name stopra --env-file "$env_file" -f /opt/stopra/docker-compose.prod.yml)
    if [[ ${STOPRA_EXPOSE_HTTP_INGRESS:-false} == true ]]; then
        compose+=(-f /opt/stopra/docker-compose.http.yml)
    fi
}
