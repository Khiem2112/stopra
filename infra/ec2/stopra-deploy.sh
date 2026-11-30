#!/bin/bash
set -euo pipefail
umask 077

# shellcheck source=stopra-common.sh
source /usr/local/sbin/stopra-common.sh
stopra_load_host
stopra_require_mount
stopra_lock

[[ $# -eq 1 && ( $1 == --rollback || $1 =~ ^[0-9a-f]{40}$ ) ]] ||
    stopra_die 'Usage: stopra-deploy.sh <40-character release SHA> | --rollback'
request=$1
install -d -m 0755 "$STOPRA_UPSTREAM_DIR"
pending_config=$STOPRA_UPSTREAM_DIR/.pending-upstream.conf

write_upstream() {
    local slot=$1 release=$2 previous=$3 temp
    temp=$(mktemp "$STOPRA_UPSTREAM_DIR/.upstream.XXXXXX") || return
    cat >"$temp" <<EOF_CONF
# slot: $slot
# release:$release
# previous-release:$previous
set \$stopra_active_slot "$slot";
set \$active_frontend "frontend-$slot:80";
set \$active_backend "backend-$slot:8000";
EOF_CONF
    mv -fT -- "$temp" "$STOPRA_ACTIVE_CONFIG"
}

gateway() {
    docker exec stopra-gateway "$@"
}

http() {
    gateway curl --silent --show-error --fail --connect-timeout 3 --max-time 15 "$@"
}

wait_for_slot() {
    local slot=$1 observed attempt
    for ((attempt = 0; attempt < 15; attempt++)); do
        observed=$(http http://127.0.0.1/_gateway/active 2>/dev/null || true)
        [[ $observed == "$slot" ]] && return 0
        sleep 1
    done
    return 1
}

wait_for_draining_workers() {
    local workers attempt
    for ((attempt = 0; attempt < 45; attempt++)); do
        workers=$(gateway ps -o args) || return 1
        [[ $workers != *'nginx: worker process is shutting down'* ]] && return 0
        sleep 1
    done
    return 1
}

reload_gateway() {
    gateway nginx -t && gateway nginx -s reload && wait_for_slot "$1"
}

restore_pending() {
    local old_slot temp
    old_slot=$(sed -n 's/^# slot: //p' "$pending_config") || return
    [[ $old_slot == blue || $old_slot == green ]] || return 1
    temp=$(mktemp "$STOPRA_UPSTREAM_DIR/.upstream.XXXXXX") || return
    cp -- "$pending_config" "$temp" && mv -fT -- "$temp" "$STOPRA_ACTIVE_CONFIG" || return 1
    if [[ $(docker inspect -f '{{.State.Running}}' stopra-gateway 2>/dev/null || true) == true ]]; then
        reload_gateway "$old_slot" || return 1
    fi
    rm -- "$pending_config"
}

candidate_touched=false
release_committed=false
docker_credentials=''
cleanup() {
    local result=$? candidate_safe_to_remove=true
    trap - EXIT INT TERM
    if (( result != 0 )) && [[ $release_committed == false ]]; then
        if [[ -f $pending_config ]]; then
            printf 'Deployment failed after cutover. Restoring the previous gateway configuration.\n' >&2
            if ! restore_pending || ! wait_for_draining_workers; then
                printf 'Gateway recovery or request drain could not be confirmed. Keeping both slots.\n' >&2
                candidate_safe_to_remove=false
            fi
        else
            printf 'Deployment failed before cutover. The active slot was preserved.\n' >&2
        fi
        if [[ $candidate_touched == true && $candidate_safe_to_remove == true ]]; then
            "${compose[@]}" rm -sf "backend-$candidate_slot" "frontend-$candidate_slot" ||
                printf 'Unable to clean the failed candidate containers.\n' >&2
        fi
    fi
    [[ -z $docker_credentials ]] || rm -rf -- "$docker_credentials"
    exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -f $pending_config ]]; then
    printf 'Recovering the previous gateway configuration from an interrupted deployment.\n'
    restore_pending || stopra_die 'Unable to recover the previous gateway configuration.'
fi
if [[ ! -f $STOPRA_ACTIVE_CONFIG ]]; then
    write_upstream blue '' ''
fi
active_slot=$(sed -n 's/^# slot: //p' "$STOPRA_ACTIVE_CONFIG")
active_release=$(stopra_release_from_config)
previous_release=$(sed -n 's/^# previous-release: *//p' "$STOPRA_ACTIVE_CONFIG")
case $active_slot in
    blue) candidate_slot=green ;;
    green) candidate_slot=blue ;;
    *) stopra_die 'The active gateway slot is invalid.' ;;
esac
[[ -z $active_release || $active_release =~ ^[0-9a-f]{40}$ ]] || stopra_die 'The active release SHA is invalid.'
[[ -z $previous_release || $previous_release =~ ^[0-9a-f]{40}$ ]] || stopra_die 'The previous release SHA is invalid.'

release=$request
if [[ $request == --rollback ]]; then
    [[ -n $previous_release ]] || stopra_die 'No previous release is recorded for rollback.'
    release=$previous_release
fi

export STOPRA_RELEASE="$release"
if [[ $candidate_slot == blue ]]; then
    export STOPRA_BLUE_RELEASE="$release" STOPRA_GREEN_RELEASE="${active_release:-$release}"
else
    export STOPRA_BLUE_RELEASE="${active_release:-$release}" STOPRA_GREEN_RELEASE="$release"
fi
OSRM_GRAPH_DIR=$(stopra_osrm_dir || true)
if [[ -z $OSRM_GRAPH_DIR ]]; then
    if [[ -d $STOPRA_DATA_DIR/osrm/current ]]; then
        OSRM_GRAPH_DIR=$(readlink -e -- "$STOPRA_DATA_DIR/osrm/current")
    else
        OSRM_GRAPH_DIR=$STOPRA_DATA_DIR/osrm
    fi
fi
compgen -G "$OSRM_GRAPH_DIR/hcmc.osrm.*" >/dev/null || stopra_die "No OSRM graph is available at $OSRM_GRAPH_DIR."
export OSRM_GRAPH_DIR
stopra_prepare_compose

base_services=(postgres redis osrm gateway)
tunnel_ready_config=$("${compose[@]}" --profile tunnel config --format json |
    jq -er '(.services.cloudflared.environment.TUNNEL_TOKEN // "") | length > 0 | tostring')
if [[ $tunnel_ready_config == true ]]; then
    base_services+=(cloudflared)
elif [[ ${STOPRA_EXPOSE_HTTP_INGRESS:-false} != true ]]; then
    stopra_die 'Set CLOUDFLARE_TUNNEL_TOKEN on the host to deploy with closed inbound ports.'
fi

backend_image=$STOPRA_ECR_REGISTRY/$STOPRA_ECR_REPOSITORY_PREFIX/backend:$release
frontend_image=$STOPRA_ECR_REGISTRY/$STOPRA_ECR_REPOSITORY_PREFIX/frontend:$release
if [[ $request != --rollback ]] || ! docker image inspect "$backend_image" "$frontend_image" >/dev/null 2>&1; then
    docker_credentials=$(mktemp -d "$STOPRA_RUN_DIR/docker.XXXXXX")
    export DOCKER_CONFIG="$docker_credentials"
    aws ecr get-login-password | docker login --username AWS --password-stdin "$STOPRA_ECR_REGISTRY"
    docker pull "$backend_image"
    docker pull "$frontend_image"
fi

"${compose[@]}" up -d --no-recreate --wait --wait-timeout 180 "${base_services[@]}"
if [[ $tunnel_ready_config == true ]]; then
    tunnel_ready=false
    for ((attempt = 0; attempt < 30; attempt++)); do
        if http http://cloudflared:2000/ready >/dev/null 2>&1; then
            tunnel_ready=true
            break
        fi
        sleep 2
    done
    [[ $tunnel_ready == true ]] || stopra_die 'Cloudflare Tunnel is unavailable.'
fi

psql_on_host_db() {
    docker exec -i stopra-postgres sh -c 'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"' sh "$@"
}

restore_places_if_empty() {
    local bootstrap=$STOPRA_DATA_DIR/bootstrap dump manifest expected_places expected_sources backfill places_empty
    dump=$bootstrap/hcmc-places.dump
    manifest=$bootstrap/manifest.json
    [[ -f $dump ]] || return 0
    places_empty=$(psql_on_host_db -Atc 'SELECT NOT EXISTS (SELECT 1 FROM public.places);')
    [[ $places_empty == t ]] || return 0
    expected_places=$(jq -er '.places | select(type == "number" and . > 0 and . == floor)' "$manifest")
    expected_sources=$(jq -er '.place_sources | select(type == "number" and . >= 0 and . == floor)' "$manifest")
    [[ $expected_places =~ ^[0-9]+$ && $expected_sources =~ ^[0-9]+$ ]] || stopra_die 'Invalid bootstrap row counts.'
    backfill=$(docker run --rm --pull=never --entrypoint cat "$backend_image" /srv/app/script/backfill_place_search_tags.sql)

    # Keep COPY, the row-count assertion and backfill in one transaction. A failed
    # restore producer withholds COMMIT, so psql rolls back when the stream closes.
    # pg_restore clears search_path, so restore it before the backfill queries.
    {
        printf 'BEGIN;\nLOCK TABLE public.places, public.place_sources IN SHARE ROW EXCLUSIVE MODE;\n' &&
        printf "DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM public.places) THEN RAISE EXCEPTION 'Places is no longer empty'; END IF; END \$\$;\n" &&
        docker exec -i stopra-postgres pg_restore --data-only --no-owner --no-privileges --file=- <"$dump" &&
        printf '\nDO $$ BEGIN IF (SELECT count(*) FROM public.places) <> %s OR (SELECT count(*) FROM public.place_sources) <> %s THEN RAISE EXCEPTION '\''Bootstrap row count mismatch'\''; END IF; END $$;\n' "$expected_places" "$expected_sources" &&
        printf 'SET LOCAL search_path TO pg_catalog, public;\n' &&
        printf '%s\nANALYZE public.places, public.place_sources, public.place_search_tags;\nCOMMIT;\n' "$backfill"
    } | psql_on_host_db -f -
    printf 'Verified and restored %s places and %s place sources.\n' "$expected_places" "$expected_sources"
}

smoke() {
    local stage=$1 frontend=$2 backend=$3 status
    status=$(http --output /dev/null --write-out '%{http_code}' "$frontend/") ||
        stopra_die "$stage smoke failed: frontend did not return HTTP 200."
    [[ $status == 200 ]] || stopra_die "$stage smoke failed: frontend did not return HTTP 200."
    http "$backend/api/v1/health" | jq -e '
        .status == "ok" and .components.postgres == "ok" and
        .components.redis == "ok" and .components.osrm == "ok"
    ' >/dev/null || stopra_die "$stage smoke failed: backend dependencies are unhealthy."
    http --get --data-urlencode 'q=120 Nguyễn Huệ' "$backend/api/v1/geocode" |
        jq -e '.resolved == true' >/dev/null || stopra_die "$stage smoke failed: address did not resolve."
    http --header 'Content-Type: application/json' --data \
        '{"stops":[{"lat":10.7725,"lng":106.6980,"is_start":true},{"lat":10.7798,"lng":106.6990,"is_end":true}]}' \
        "$backend/api/v1/trips/plan" | jq -e '.routing_mode == "osrm"' >/dev/null ||
        stopra_die "$stage smoke failed: OSRM could not plan the route."
    printf '%s smoke passed for frontend, dependencies, geocoding and OSRM routing.\n' "$stage"
}

if [[ $release == "$active_release" ]] && wait_for_slot "$active_slot" &&
    [[ $(docker inspect -f '{{.State.Health.Status}}' "stopra-backend-$active_slot" "stopra-frontend-$active_slot" 2>/dev/null || true) == $'healthy\nhealthy' ]]; then
    smoke 'Active release' http://127.0.0.1 http://127.0.0.1
    printf 'Release %s is already active on %s.\n' "$release" "$active_slot"
    exit 0
fi

wait_for_draining_workers || stopra_die 'Previous gateway workers are still handling requests. Try again after they drain.'
"${compose[@]}" run --rm --no-deps -T "backend-$candidate_slot" python -m app.core.migrations
restore_places_if_empty

candidate_touched=true
"${compose[@]}" up -d --no-deps --wait --wait-timeout 120 "backend-$candidate_slot" "frontend-$candidate_slot"
smoke 'Pre-cutover' "http://frontend-$candidate_slot" "http://backend-$candidate_slot:8000"

journal=$(mktemp "$STOPRA_UPSTREAM_DIR/.pending.XXXXXX")
cp -- "$STOPRA_ACTIVE_CONFIG" "$journal"
mv -fT -- "$journal" "$pending_config"
recorded_previous=$active_release
if [[ $release == "$active_release" ]]; then
    recorded_previous=$previous_release
fi
write_upstream "$candidate_slot" "$release" "$recorded_previous"
reload_gateway "$candidate_slot" || stopra_die 'Gateway reload did not activate the candidate slot.'
smoke 'Post-cutover' http://127.0.0.1 http://127.0.0.1
release_committed=true
rm -- "$pending_config"

if [[ -n $active_release ]]; then
    if wait_for_draining_workers; then
        "${compose[@]}" stop --timeout 30 "backend-$active_slot" "frontend-$active_slot" ||
            printf 'Unable to stop all previous slot containers after draining.\n' >&2
    else
        printf 'Earlier gateway workers are still draining. Leaving the previous slot running.\n' >&2
    fi
fi
printf 'Release %s is active on %s. Previous release: %s.\n' "$release" "$candidate_slot" "${recorded_previous:-none}"
