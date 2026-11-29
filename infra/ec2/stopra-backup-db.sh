#!/bin/bash
set -euo pipefail
umask 077

# shellcheck source=stopra-common.sh
source /usr/local/sbin/stopra-common.sh
stopra_load_host

dump_options=(-Fc --no-owner --no-privileges)
case "${1:-}" in
    '')
        dump_options+=(--data-only --strict-names)
        for table in schema_migrations user_accounts user_sessions trips saved_trips trip_shares day_plans \
            tourism_content tourism_revisions tourism_revisions_id_seq agent_logs; do
            dump_options+=(--table="public.$table")
        done
        ;;
    --full) ;;
    *) stopra_die 'Usage: stopra-backup-db.sh [--full]' ;;
esac
(( $# <= 1 )) || stopra_die 'Usage: stopra-backup-db.sh [--full]'

if [[ -z ${MAP_ARTIFACT_BUCKET_NAME:-} ]]; then
    printf 'No backup bucket is configured.\n'
    exit 0
fi
stopra_require_mount
stopra_lock 600

[[ $(docker inspect -f '{{.State.Health.Status}}' stopra-postgres 2>/dev/null || true) == healthy ]] ||
    stopra_die 'PostgreSQL must be running and healthy to back up.'

stage=$(mktemp -d "$STOPRA_DATA_DIR/deploy/.pg-backup.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
filename=$(date -u '+%Y%m%dT%H%M%S.%NZ').dump

docker exec stopra-postgres sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh \
    "${dump_options[@]}" >"$stage/$filename"
(
    cd "$stage"
    sha256sum "$filename" >"$filename.sha256"
)

destination=s3://$MAP_ARTIFACT_BUCKET_NAME/backups/postgres
aws s3 cp "$stage/$filename" "$destination/$filename" --sse AES256 --only-show-errors
aws s3 cp "$stage/$filename.sha256" "$destination/$filename.sha256" --sse AES256 --only-show-errors
printf 'Uploaded PostgreSQL backup and checksum to %s/%s.\n' "$destination" "$filename"
