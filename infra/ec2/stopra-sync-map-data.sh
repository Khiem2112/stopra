#!/bin/bash
set -euo pipefail

# shellcheck source=stopra-common.sh
source /usr/local/sbin/stopra-common.sh
stopra_load_host
stopra_require_mount
stopra_lock

restart_osrm=false
case "${1:-}" in
    '') ;;
    --restart-osrm) restart_osrm=true ;;
    *) stopra_die 'Usage: stopra-sync-map-data.sh [--restart-osrm]' ;;
esac
(( $# <= 1 )) || stopra_die 'Usage: stopra-sync-map-data.sh [--restart-osrm]'
if [[ -z ${MAP_ARTIFACT_BUCKET_NAME:-} ]]; then
    printf 'No map artifact bucket is configured.\n'
    exit 0
fi

map_uri=s3://$MAP_ARTIFACT_BUCKET_NAME/${MAP_ARTIFACT_PREFIX:?Missing map artifact prefix}
osrm_dir=$STOPRA_DATA_DIR/osrm
releases=$osrm_dir/releases
bootstrap_dir=$STOPRA_DATA_DIR/bootstrap
for link in "$osrm_dir/current" "$osrm_dir/previous" \
    "$bootstrap_dir/hcmc-places.dump" "$bootstrap_dir/manifest.json" "$bootstrap_dir/SHA256SUMS"; do
    [[ ! -e $link || -L $link ]] || stopra_die "Move the manually installed $link before enabling S3 map sync."
done
install -d -m 0755 "$releases"
stage=$(mktemp -d "$releases/.staging.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/artifacts"

fetch() {
    aws s3 cp "$map_uri/$1" "$stage/artifacts/$1" --only-show-errors
}

verify_release() {
    local version_dir=$1 recorded_digest
    recorded_digest=$(sha256sum "$version_dir/artifacts/SHA256SUMS") || return
    [[ ${recorded_digest%% *} == "$checksum_digest" ]] || return 1
    (
        cd "$version_dir/artifacts" &&
        sha256sum --check --strict --status SHA256SUMS
    ) && (
        cd "$version_dir" &&
        sha256sum --check --strict --status OSRM_SHA256SUMS
    )
}

set_link() {
    local target=$1 link=$2 current_tmp
    if [[ -e $link && ! -L $link ]]; then
        stopra_die "Expected a map artifact symlink at $link."
    fi
    current_tmp=$(mktemp -d "${link%/*}/.link.XXXXXX")
    ln -s -- "$target" "$current_tmp/link"
    mv -fT -- "$current_tmp/link" "$link"
    rmdir -- "$current_tmp"
}

fetch SHA256SUMS
checksums=$stage/artifacts/SHA256SUMS
python3 - "$checksums" <<'PY'
import pathlib
import re
import sys

expected = {"hcmc-osrm.tar.gz", "hcmc-places.dump", "manifest.json"}
for line in pathlib.Path(sys.argv[1]).read_text(encoding="ascii").splitlines():
    match = re.fullmatch(r"[0-9a-f]{64}  (hcmc-osrm\.tar\.gz|hcmc-places\.dump|manifest\.json)", line)
    if not match or match[1] not in expected:
        raise SystemExit("Invalid or duplicate SHA256SUMS entry.")
    expected.remove(match[1])
if expected:
    raise SystemExit("SHA256SUMS is missing an artifact.")
PY

checksum_digest=$(sha256sum "$checksums")
checksum_digest=${checksum_digest%% *}
current_dir=$(readlink -f -- "$osrm_dir/current" 2>/dev/null || true)
if [[ -L $osrm_dir/current && $current_dir != "$releases/"* ]]; then
    stopra_die 'The OSRM current link points outside the managed releases directory.'
fi
version_dir=$releases/$checksum_digest

if [[ -n $current_dir && -f $current_dir/artifacts/SHA256SUMS ]] && verify_release "$current_dir"; then
    version_dir=$current_dir
    printf 'Map artifacts are up to date.\n'
elif [[ -f $version_dir/artifacts/SHA256SUMS ]] && verify_release "$version_dir"; then
    printf 'Using previously verified map artifacts.\n'
else
    fetch hcmc-osrm.tar.gz
    fetch hcmc-places.dump
    fetch manifest.json
    (
        cd "$stage/artifacts"
        sha256sum --check --strict SHA256SUMS
    )
    jq -e --arg image "$STOPRA_OSRM_IMAGE" '
        .schema_version == 1 and .osrm_image == $image and
        (.places | type == "number" and . > 0 and . == floor) and
        (.place_sources | type == "number" and . >= 0 and . == floor)
    ' "$stage/artifacts/manifest.json" >/dev/null || stopra_die 'Invalid map artifact manifest.'
    python3 - "$stage" <<'PY'
import pathlib
import re
import shutil
import sys
import tarfile

directory = pathlib.Path(sys.argv[1])
with tarfile.open(directory / "artifacts" / "hcmc-osrm.tar.gz", "r|gz") as archive:
    for member in archive:
        name = member.name.removeprefix("./")
        if not member.isfile() or not re.fullmatch(r"hcmc\.osrm\.[A-Za-z0-9_.-]+", name):
            raise SystemExit("The OSRM archive contains an unexpected member.")
        with (directory / name).open("xb") as output, archive.extractfile(member) as source:
            shutil.copyfileobj(source, output)
PY
    (
        cd "$stage"
        sha256sum hcmc.osrm.* > OSRM_SHA256SUMS
    )
    chmod 0755 "$stage"
    if [[ -e $version_dir ]]; then
        version_dir=$releases/$checksum_digest-${stage##*.}
    fi
    mv -T -- "$stage" "$version_dir"
fi

container_dir=$(stopra_osrm_dir || true)
if [[ $restart_osrm == true && -n $container_dir ]] &&
    [[ $container_dir != "$version_dir" || $(docker inspect -f '{{.State.Health.Status}}' stopra-osrm) != healthy ]]; then
    STOPRA_RELEASE=$(stopra_release_from_config)
    [[ $STOPRA_RELEASE =~ ^[0-9a-f]{40}$ ]] || stopra_die 'The active app release is missing.'
    export STOPRA_RELEASE OSRM_GRAPH_DIR="$version_dir"
    stopra_prepare_compose
    if ! "${compose[@]}" up -d --no-deps --force-recreate --wait --wait-timeout 120 osrm; then
        rollback_dir=$container_dir
        if [[ $rollback_dir == "$version_dir" ]]; then
            rollback_dir=$current_dir
            if [[ ! -d $rollback_dir || $rollback_dir == "$version_dir" ]]; then
                rollback_dir=$(readlink -e -- "$osrm_dir/previous" || true)
            fi
        fi
        [[ -d $rollback_dir && $rollback_dir != "$version_dir" ]] ||
            stopra_die 'OSRM graph activation failed and no previous graph is available.'
        printf 'The new OSRM graph failed health checks. Restoring the previous graph.\n' >&2
        export OSRM_GRAPH_DIR="$rollback_dir"
        "${compose[@]}" up -d --no-deps --force-recreate --wait --wait-timeout 120 osrm ||
            stopra_die 'The previous OSRM graph could not be restarted.'
        stopra_die 'OSRM graph activation failed.'
    fi
    container_dir=$version_dir
fi

for artifact in hcmc-places.dump manifest.json SHA256SUMS; do
    set_link "../osrm/current/artifacts/$artifact" "$bootstrap_dir/$artifact"
done

if [[ $version_dir != "$current_dir" ]]; then
    if [[ $current_dir == "$releases/"* && -d $current_dir ]]; then
        set_link "releases/${current_dir##*/}" "$osrm_dir/previous"
    fi
    set_link "releases/${version_dir##*/}" "$osrm_dir/current"
    printf 'Selected map artifact version %s.\n' "${version_dir##*/}"
fi

if docker info >/dev/null 2>&1; then
    previous_dir=$(readlink -f -- "$osrm_dir/previous" 2>/dev/null || true)
    for old_dir in "$releases"/*; do
        [[ -d $old_dir && ! -L $old_dir ]] || continue
        [[ ${old_dir##*/} =~ ^[0-9a-f]{64}(-[a-zA-Z0-9]+)?$ ]] || continue
        if [[ $old_dir != "$version_dir" && $old_dir != "$previous_dir" && $old_dir != "$container_dir" ]]; then
            rm -rf -- "$old_dir"
        fi
    done
fi
