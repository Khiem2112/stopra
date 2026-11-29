#!/bin/bash
set -euo pipefail

# shellcheck source=stopra-common.sh
source /usr/local/sbin/stopra-common.sh
stopra_load_host
stopra_lock

volume_id=${STOPRA_DATA_VOLUME_ID:?Missing EBS volume ID}
[[ $volume_id =~ ^vol-[0-9a-f]+$ ]] || stopra_die 'Invalid EBS volume ID.'
serial=${volume_id/-/}

device=''
for ((attempt = 0; attempt < 120; attempt++)); do
    for serial_file in /sys/block/nvme*n1/device/serial; do
        [[ -r $serial_file ]] || continue
        read -r detected_serial <"$serial_file"
        if [[ $detected_serial == "$serial" ]]; then
            block_dir=${serial_file%/device/serial}
            device=/dev/${block_dir##*/}
            break
        fi
    done
    [[ -b $device ]] && break
    sleep 5
done
[[ -b $device ]] || stopra_die "EBS volume $volume_id did not attach."

device_mounts=$(lsblk -nr -o MOUNTPOINTS "$device")
if grep -Fxq / <<<"$device_mounts"; then
    stopra_die "EBS volume $volume_id matches the root filesystem device."
fi
device_type=$(lsblk -nr -o TYPE "$device")
[[ $device_type == disk ]] || stopra_die 'The EBS volume has a partition or mapped device.'

probe_status=0
filesystem=$(blkid -p -s TYPE -o value "$device") || probe_status=$?
case "$probe_status:$filesystem" in
    0:ext4) ;;
    2:)
        signatures=$(wipefs --no-act --noheadings --output TYPE "$device")
        [[ -z $signatures && ! $device_mounts =~ [^[:space:]] ]] ||
            stopra_die 'The EBS volume already has a signature or is mounted.'
        mkfs.ext4 "$device"
        ;;
    *) stopra_die 'The EBS volume could not be identified as blank or ext4.' ;;
esac

uuid=$(blkid -p -s UUID -o value "$device")
[[ $uuid =~ ^[0-9a-fA-F-]{36}$ ]] || stopra_die 'Missing or invalid EBS filesystem UUID.'
install -d -m 0755 "$STOPRA_DATA_DIR"
if mountpoint -q "$STOPRA_DATA_DIR"; then
    [[ $(findmnt -n -o UUID --mountpoint "$STOPRA_DATA_DIR") == "$uuid" ]] ||
        stopra_die 'The mounted filesystem UUID does not match the intended EBS volume.'
else
    [[ -z $(find "$STOPRA_DATA_DIR" -mindepth 1 -maxdepth 1 -print -quit) ]] ||
        stopra_die 'The unmounted data directory is non-empty. Move its contents before mounting EBS.'
fi

fstab_source=$(awk -v target="$STOPRA_DATA_DIR" '$0 !~ /^[[:space:]]*#/ && $2 == target { print $1 }' /etc/fstab)
if [[ -z $fstab_source ]]; then
    printf 'UUID=%s %s ext4 defaults,nofail,x-systemd.device-timeout=300s 0 2\n' "$uuid" "$STOPRA_DATA_DIR" >> /etc/fstab
elif [[ $fstab_source != "UUID=$uuid" ]]; then
    stopra_die "The fstab entry for $STOPRA_DATA_DIR refers to a different device."
fi

if ! mountpoint -q "$STOPRA_DATA_DIR"; then
    mount "$STOPRA_DATA_DIR"
fi
[[ $(findmnt -n -o UUID --mountpoint "$STOPRA_DATA_DIR") == "$uuid" ]] ||
    stopra_die 'The mounted filesystem UUID does not match the intended EBS volume.'

for directory in postgres osrm bootstrap deploy; do
    path=$STOPRA_DATA_DIR/$directory
    if [[ -e $path || -L $path ]]; then
        [[ -d $path && ! -L $path ]] || stopra_die "Unexpected data path: $path"
    else
        install -d -m 0755 "$path"
    fi
done

install -d -m 0755 /etc/systemd/system/docker.service.d
cat > /etc/systemd/system/docker.service.d/stopra-data.conf <<'UNIT'
[Unit]
RequiresMountsFor=/srv/stopra-data
UNIT
systemctl daemon-reload
printf 'Mounted EBS volume %s at %s.\n' "$volume_id" "$STOPRA_DATA_DIR"
