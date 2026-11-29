"""Package the files installed on Stopra's EC2 host."""

import argparse
import gzip
import tarfile
from io import BytesIO
from pathlib import Path
from typing import BinaryIO

ROOT = Path(__file__).resolve().parents[2]
HOST_FILES = {
    "infra/ec2/stopra-bootstrap.sh": ("usr/local/sbin/stopra-bootstrap.sh", 0o755),
    "infra/ec2/stopra-common.sh": ("usr/local/sbin/stopra-common.sh", 0o644),
    "infra/ec2/stopra-mount-ebs.sh": ("usr/local/sbin/stopra-mount-ebs.sh", 0o755),
    "infra/ec2/stopra-sync-map-data.sh": ("usr/local/sbin/stopra-sync-map-data.sh", 0o755),
    "infra/ec2/stopra-deploy.sh": ("usr/local/sbin/stopra-deploy.sh", 0o755),
    "infra/ec2/stopra-backup-db.sh": ("usr/local/sbin/stopra-backup-db.sh", 0o755),
    "infra/ec2/stopra-refresh-host.sh": ("usr/local/sbin/stopra-refresh-host.sh", 0o755),
    "infra/ec2/stopra-backup-db.service": ("etc/systemd/system/stopra-backup-db.service", 0o644),
    "infra/ec2/stopra-backup-db.timer": ("etc/systemd/system/stopra-backup-db.timer", 0o644),
    "infra/docker/docker-compose.prod.yml": ("opt/stopra/docker-compose.prod.yml", 0o644),
    "infra/docker/docker-compose.http.yml": ("opt/stopra/docker-compose.http.yml", 0o644),
    "infra/docker/nginx/gateway.conf": ("opt/stopra/nginx/gateway.conf", 0o644),
}


def write_bundle(output: BinaryIO) -> None:
    with (
        gzip.GzipFile(filename="", fileobj=output, mode="wb", mtime=0) as compressed,
        tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive,
    ):
        for source, (destination, mode) in HOST_FILES.items():
            content = (ROOT / source).read_text(encoding="utf-8").encode("utf-8")
            member = tarfile.TarInfo(destination)
            member.size = len(content)
            member.mode = mode
            member.uname = member.gname = "root"
            archive.addfile(member, BytesIO(content))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Path to the host tar.gz archive.")
    options = parser.parse_args()
    with options.output.open("wb") as output:
        write_bundle(output)


if __name__ == "__main__":
    main()
