#!/bin/bash
set -euo pipefail
umask 077

# shellcheck source=stopra-common.sh
source /usr/local/sbin/stopra-common.sh
stopra_load_host

install -d -m 0700 /var/lib/stopra
rm -f /var/lib/stopra/bootstrap-ready

install -d -m 0755 /etc/systemd/system/docker.service.d
printf '[Unit]\nRequiresMountsFor=/srv/stopra-data\n' \
    > /etc/systemd/system/docker.service.d/stopra-data.conf
systemctl daemon-reload
dnf install -y docker jq e2fsprogs findutils

install -d -m 0755 /usr/local/lib/docker/cli-plugins
compose_binary=$(mktemp /usr/local/lib/docker/cli-plugins/.docker-compose.XXXXXX)
trap 'rm -f -- "$compose_binary" /swapfile.stopra.tmp' EXIT
curl --fail --silent --show-error --location --retry 4 --max-time 120 \
    https://github.com/docker/compose/releases/download/v2.39.4/docker-compose-linux-x86_64 \
    -o "$compose_binary"
printf '%s  %s\n' 7af95166a730b87e172d4fc9aefea8725d3c6c7327d59149267b452114ddb7d4 "$compose_binary" \
    | sha256sum --check --status
chmod 0755 "$compose_binary"
mv -fT -- "$compose_binary" /usr/local/lib/docker/cli-plugins/docker-compose

if [[ ! -e /swapfile ]]; then
    dd if=/dev/zero of=/swapfile.stopra.tmp bs=1M count=2048 status=none
    chmod 0600 /swapfile.stopra.tmp
    mkswap /swapfile.stopra.tmp
    mv -fT -- /swapfile.stopra.tmp /swapfile
fi
grep -Eq '^/swapfile[[:space:]]' /etc/fstab || printf '/swapfile none swap defaults 0 0\n' >> /etc/fstab
if ! swapon --show=NAME --noheadings | grep -Fx /swapfile >/dev/null; then
    swapon /swapfile
fi

/usr/local/sbin/stopra-mount-ebs.sh
systemctl daemon-reload
/usr/local/sbin/stopra-sync-map-data.sh
systemctl enable --now docker.service stopra-backup-db.timer
touch /var/lib/stopra/bootstrap-ready
