# Runbook triển khai Stopra trên AWS

## Kiến trúc pilot

Dùng một EC2 Amazon Linux 2023 chạy Docker Compose cho Nginx/PWA, FastAPI, PostgreSQL/PostGIS, OSRM, Redis và cloudflared. Cloudflare Tunnel cung cấp một subdomain HTTPS. Nginx phục vụ PWA ở `/` và chuyển `/api/` đến FastAPI. Thử tải ban đầu với `t3.large` (2 vCPU, 8 GiB RAM). Pilot chấp nhận gián đoạn khi host gặp sự cố hoặc được thay thế. [Cấu hình EC2 T3](https://aws.amazon.com/ec2/instance-types/t3/)

CloudFormation cấp EC2, security group, IAM, ổ EBS riêng và hai repository ECR. Template tạo thư mục `/srv/stopra-data` và gắn block device. Operator mount ổ theo runbook này. [CloudFormation của Stopra](../infra/cloudformation/stopra-stack.yaml)

GitHub Actions chạy kiểm tra khi mở PR vào `main` và khi push lên `main`. Push đạt kiểm tra sẽ build và đẩy hai image lên ECR theo commit SHA khi đã cấu hình OIDC. Operator chọn bản production trong lần chạy thành công, rồi dùng Session Manager để EC2 pull và chạy bằng Compose. [Workflow CI và publish](../.github/workflows/ci.yml)

## Chuẩn bị bản phát hành và dữ liệu

- Dùng hai image ECR mang cùng commit SHA và artifact `stopra-deploy-<sha>` từ lần chạy GitHub Actions xuất bản thành công. Tải artifact và giải nén file ZIP của GitHub. Chuyển `stopra-deploy.tar.gz` lên EC2 rồi giải nén vào `/opt/stopra/releases/<sha>`, giữ nguyên các thư mục `infra/` và `script/` bên trong.
- Đóng gói một bản dump dữ liệu địa điểm đã hợp nhất. `places` giữ ID địa điểm và dữ liệu chuẩn hóa. `place_sources` giữ liên kết tới địa điểm và JSON `properties` chứa taxonomy nguồn. `places_id_seq` giữ bộ đếm ID. Tài khoản, phiên đăng nhập, hành trình, nội dung quản trị và log local nằm ngoài bản seed.
- Đóng gói toàn bộ file `hcmc.osrm.*` của một graph đã build offline. Ghi lại digest image OSRM đã kiểm tra với graph và phiên bản OSM dùng để build. [Script build graph](../infra/osrm/prepare_osrm.sh)
- Lưu dump, graph và checksum trong kho artifact riêng, ví dụ bucket S3 private. Nếu EC2 tải từ S3 bằng instance role, cấp quyền đọc đúng artifact cho role. Template hiện chưa cấp quyền S3. Ghi lại revision source, phiên bản Overture, nguồn OSM, tham số import và số lượng đối chiếu. [Nguồn dữ liệu Stopra](./PLACE_DATA.md)

Tạo dump và graph từ PowerShell ở thư mục gốc repo sau khi batch import đang chạy đã hoàn tất. Bản dump chỉ chứa dữ liệu nguồn cần để sinh lại tag. [Tài liệu pg_dump](https://www.postgresql.org/docs/15/app-pgdump.html)

```powershell
$artifactDir = 'data/backups/deploy'
New-Item -ItemType Directory -Path $artifactDir -Force | Out-Null

docker exec stopra-postgres sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --data-only --strict-names --table=public.places --table=public.place_sources --table=public.places_id_seq --file=/tmp/hcmc-places.dump'
if ($LASTEXITCODE -ne 0) { throw 'Place export failed' }
docker cp 'stopra-postgres:/tmp/hcmc-places.dump' "$artifactDir/hcmc-places.dump"
if ($LASTEXITCODE -ne 0) { throw 'Copying place dump failed' }
docker exec stopra-postgres rm /tmp/hcmc-places.dump

$graphFiles = @(Get-ChildItem -LiteralPath 'data/osrm' -File -Filter 'hcmc.osrm.*' | Select-Object -ExpandProperty Name)
if ($graphFiles.Count -eq 0) { throw 'OSRM graph files are missing' }
tar -czf "$artifactDir/hcmc-osrm.tar.gz" -C 'data/osrm' @graphFiles
if ($LASTEXITCODE -ne 0) { throw 'OSRM archive creation failed' }

$checksums = Get-FileHash -Algorithm SHA256 -Path "$artifactDir/hcmc-places.dump", "$artifactDir/hcmc-osrm.tar.gz" |
    ForEach-Object { '{0}  {1}' -f $_.Hash.ToLowerInvariant(), (Split-Path -Leaf $_.Path) }
$checksumFile = Join-Path (Resolve-Path -LiteralPath $artifactDir).Path 'SHA256SUMS'
$lineFeed = [char]10
[System.IO.File]::WriteAllText($checksumFile, ($checksums -join $lineFeed) + $lineFeed)
```

## Cấp EC2 và mount ổ dữ liệu

Chọn VPC và subnet có đường ra đến SSM, ECR, registry Docker, Cloudflare và các API ngoài được bật. Dùng AWS CLI từ máy operator đã cấu hình account và region. Tạo hoặc dùng lại IAM OIDC provider `token.actions.githubusercontent.com` với audience `sts.amazonaws.com` trước khi cấp role cho GitHub. Thay ID của VPC, subnet, instance và `OWNER/REPO` trong ví dụ. `ExposeHttpIngress=false` giữ security group không có inbound. Truy cập host qua Session Manager. [Kết nối OIDC với AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws) · [Điều kiện cho Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-prerequisites.html)

```bash
aws cloudformation deploy \
  --stack-name stopra-prod \
  --template-file infra/cloudformation/stopra-stack.yaml \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides EnvironmentName=prod VpcId=vpc-REPLACE_ME \
    SubnetId=subnet-REPLACE_ME InstanceType=t3.large ExposeHttpIngress=false \
    GitHubRepository=OWNER/REPO

aws cloudformation describe-stacks \
  --stack-name stopra-prod --query 'Stacks[0].Outputs' --output table
aws ssm start-session --target i-REPLACE_ME
```

Trong GitHub repository, mở **Settings > Secrets and variables > Actions > Variables**. Đặt `STOPRA_ECR_PUBLISH_ROLE_ARN` từ output `EcrPublishRoleArn`, `STOPRA_ECR_REPOSITORY_PREFIX` từ `EcrRepositoryPrefix` và `STOPRA_AWS_REGION` theo region của stack. Job publish chỉ chạy khi có role ARN, và role chỉ cho phép repo đã khai báo publish từ `main`. Chọn một lần chạy mới thành công để lấy bản release đầu tiên.

- Trên EC2, đối chiếu output `DataVolumeId` với `lsblk -o NAME,SERIAL,SIZE,FSTYPE,MOUNTPOINTS` và `sudo blkid`. Trên T3, tên thiết bị có thể là NVMe dù template khai báo `/dev/sdf`.
- Chỉ tạo filesystem ext4 trên EBS mới hoàn toàn sau khi xác nhận đúng volume ID. Với EBS đã chứa dữ liệu hoặc tạo từ snapshot, dùng filesystem có sẵn. Thêm mục theo UUID vào `/etc/fstab`, ví dụ `UUID=<uuid> /srv/stopra-data ext4 defaults,nofail 0 2` với ổ ext4. Chạy `sudo mount /srv/stopra-data`, rồi dùng `findmnt -no SOURCE,UUID --mountpoint /srv/stopra-data` để xác nhận đúng UUID trước khi tạo thư mục PostgreSQL và OSRM. [Mount ổ EBS trên Linux](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-using-volumes.html)
- Trên EC2 dành riêng cho Stopra, tạo drop-in bằng `sudo systemctl edit docker.service` để Docker chờ data mount. Áp dụng trên host mới bằng `sudo systemctl daemon-reload` và `sudo systemctl restart docker`. Kiểm tra mount và Docker trước khi tiếp tục. [Tham chiếu systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.unit.html#RequiresMountsFor=)

```ini
[Unit]
RequiresMountsFor=/srv/stopra-data
ConditionPathIsMountPoint=/srv/stopra-data
```

Sau khi xác nhận mount, tạo `/srv/stopra-data/postgres` và thư mục theo phiên bản graph, ví dụ `/srv/stopra-data/osrm/hcmc-pilot`. Trên EC2, đưa hai artifact và `SHA256SUMS` vào cùng thư mục rồi chạy `sha256sum -c SHA256SUMS`. Giải nén `hcmc-osrm.tar.gz` vào thư mục graph sao cho các file `hcmc.osrm.*` nằm trực tiếp bên trong. Giữ dump ở thư mục artifact để nạp sau khi PostgreSQL sẵn sàng.

## Cấu hình Compose và Cloudflare

Tạo `/etc/stopra/stopra.env` ngoài repo, owner `root` và mode `0600`. Đặt `APP_ENV=production`, `POSTGRES_DB`, `POSTGRES_USER` và mật khẩu mới. Dùng mật khẩu ngẫu nhiên dạng hex để tránh ký tự cần encode trong URL kết nối của Compose hiện tại. Đặt `STOPRA_RELEASE` theo commit SHA đầy đủ, `STOPRA_ECR_REGISTRY` từ output `EcrRegistry` và `STOPRA_ECR_REPOSITORY_PREFIX` từ `EcrRepositoryPrefix`. Đặt `OSRM_GRAPH_DIR` theo đường dẫn graph và `OSRM_IMAGE` theo digest image tương thích. Thêm biến LLM, ElevenLabs và admin theo tính năng bật. PWA dùng đường dẫn API cùng origin. [Mẫu biến môi trường](../.env.example) · [Triển khai voice](./VOICE_INPUT.md)

Tạo một Cloudflare Tunnel quản lý từ dashboard và route subdomain, ví dụ `stopra.example.com`, đến `http://frontend:80`. Đây là địa chỉ Nginx trong mạng Compose mà cloudflared dùng chung. Điền tunnel token vào `CLOUDFLARE_TUNNEL_TOKEN` trong file môi trường. [Cấu hình Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/)

Dùng cả Compose gốc và [override production](../infra/docker/docker-compose.prod.yml) trong cùng artifact. Override bỏ cấu hình build và publish port trên EC2, gắn dữ liệu trên EBS và trỏ hai service ứng dụng tới image ECR. Docker Compose cần hỗ trợ cú pháp `!reset`. [Quy tắc merge của Compose](https://docs.docker.com/reference/compose-file/merge/#reset-value)

## Khởi tạo database và đưa ứng dụng lên HTTPS

Chạy các lệnh Bash dưới đây từ thư mục gốc của bản phát hành trên EC2. Dùng cùng project name `stopra` khi cập nhật. Dùng `config --quiet` để tránh in giá trị môi trường. Xử lý lỗi của mỗi bước trước khi tiếp tục.

```bash
compose() {
  if ! mountpoint -q /srv/stopra-data; then
    printf '%s\n' 'Stopra EBS is not mounted' >&2
    return 1
  fi
  sudo docker compose \
    --project-name stopra \
    --env-file /etc/stopra/stopra.env \
    --file "$PWD/infra/docker/docker-compose.yml" \
    --file "$PWD/infra/docker/docker-compose.prod.yml" \
    --profile tunnel "$@"
}

stopra_ecr_region=ap-southeast-1
stopra_ecr_registry=REPLACE_WITH_EcrRegistry

compose config --quiet &&
  (set -o pipefail; aws ecr get-login-password --region "$stopra_ecr_region" |
    sudo docker login --username AWS --password-stdin "$stopra_ecr_registry") &&
  compose pull backend frontend
```

EC2 dùng instance role để lấy ECR token. Dùng region và hostname đúng của stack đã tạo, cùng tài khoản Docker `sudo` khi login và pull. Chạy lại login khi token hết hạn. Với lần đầu, tiếp tục khởi động ba service dữ liệu. [Xác thực ECR](https://docs.aws.amazon.com/AmazonECR/latest/userguide/registry_auth.html)

```bash
compose up -d --wait postgres redis osrm
```

**Chỉ cho lần nạp seed đầu tiên.** Xác nhận `places` và `place_sources` trống trước khi restore. Compose chạy SQL khởi tạo schema, gồm migration tag, khi tạo data directory PostgreSQL mới. Dùng đường dẫn tới thư mục đã kiểm checksum để restore và backfill. [Tài liệu pg_restore](https://www.postgresql.org/docs/15/app-pgrestore.html)

```bash
stopra_artifact_dir=/opt/stopra/artifacts/hcmc-pilot

compose exec -T postgres sh -c \
  'exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --data-only --single-transaction --no-owner --no-privileges' \
  < "$stopra_artifact_dir/hcmc-places.dump" &&
compose exec -T postgres sh -c \
  'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < script/backfill_place_search_tags.sql
```

Đối chiếu kết quả với số liệu của bản phát hành trước khi bật API. Bộ local đã thử có 91.993 địa điểm OSM, 86.821 địa điểm Overture, 88.172 bản ghi nguồn, 262.597 dòng tag và 161 địa điểm có tag `sushi_restaurant`.

```bash
compose exec -T postgres sh -c \
  'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
ANALYZE public.places, public.place_sources;
SELECT data_source, count(*) FROM public.places GROUP BY data_source;
SELECT source, source_release, count(*) FROM public.place_sources GROUP BY source, source_release;
SELECT count(*) AS tag_rows,
       count(*) FILTER (WHERE tag = 'sushi_restaurant') AS sushi_restaurants
FROM public.place_search_tags;
SQL
```

```bash
compose up -d --no-build --wait backend frontend cloudflared
compose ps

stopra_url=https://stopra.example.com
curl -fsS "$stopra_url/" >/dev/null
curl -fsS "$stopra_url/api/v1/health"
curl -fsS --get "$stopra_url/api/v1/geocode" \
  --data-urlencode 'q=120 Nguyễn Huệ' --data-urlencode 'limit=5'
```

Health phải báo `status=ok` và cả ba dependency đều `ok`. Kiểm tra thêm response geocode vì health có thể báo `ok` khi schema ứng dụng thiếu migration. Qua PWA trên HTTPS, thử lập tuyến bằng các điểm đã chọn và xác nhận `routing_mode=osrm`. Trên thiết bị thật, thử GPS và mic nếu bật voice. Reboot trong cửa sổ thử nghiệm rồi lặp lại smoke test để xác nhận data mount, containers và Tunnel tự phục hồi. [Quy trình voice](./VOICE_INPUT.md)

## Cập nhật, sao lưu và khôi phục

- **Release ứng dụng.** Giữ EBS và database. Giải nén artifact của SHA mới, chuyển vào thư mục release đó và cập nhật `STOPRA_RELEASE`. Đăng nhập ECR và chạy `compose pull backend frontend` theo ví dụ trên. Chạy migration cần thiết trên DB hiện tại trước khi bật API mới. Các SQL trong `docker-entrypoint-initdb.d` chỉ chạy khi khởi tạo PostgreSQL lần đầu. Với DB cũ thiếu bảng tag, chạy `migrate_place_search_tags.sql` rồi `backfill_place_search_tags.sql`. Sau đó chạy `compose up -d --no-build --wait --no-deps backend frontend` và lặp lại smoke test. [Migration trên database hiện hữu](../script/README.md#overture-places-import)
- **Bản dữ liệu mới.** Chạy importer OSM hoặc Overture theo batch có phiên bản, ngoài quá trình startup. Duy trì `place_id` mà dữ liệu sản phẩm đang tham chiếu. Khi cập nhật OSRM, kiểm thử cặp graph và image mới, đổi `OSRM_GRAPH_DIR` và `OSRM_IMAGE` rồi chạy lại service OSRM. Giữ bản graph trước để rollback. [Quy trình import](../script/README.md)
- **Backup production.** Đặt lịch sao lưu toàn bộ DB production ra kho riêng, gồm dữ liệu người dùng, và đặt lịch snapshot EBS. Bản seed bản đồ chỉ phục vụ bootstrap. Thử restore định kỳ vào database riêng và đo thời gian khôi phục. Snapshot policy của CloudFormation áp dụng theo vòng đời resource. [AWS về snapshot EBS](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-snapshots.html) · [CloudFormation DeletionPolicy](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)
- **Rollback và thay host.** Giữ thư mục cấu hình, image và graph của release trước. Khi schema còn tương thích, dùng lại thư mục release trước và đặt `STOPRA_RELEASE` về SHA tương ứng để chạy trên cùng DB. Khi cần phục hồi DB, restore vào một database riêng và xác nhận dữ liệu trước khi chuyển ứng dụng sang đó. Khi thay EC2, gắn lại EBS trong cùng AZ hoặc tạo EBS từ snapshot trong AZ đích, mount đúng UUID, nạp lại cấu hình và secret rồi thử qua Tunnel. [Ràng buộc AZ của EBS](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-attaching-volume.html)

Theo dõi CPU credits, RAM còn khả dụng, I/O, dung lượng ổ, p95 geocode/routing, lỗi 5xx và tỷ lệ Haversine. Thử ở đỉnh tải dự kiến để chốt kích thước máy. Cân nhắc RDS khi cần khả năng phục hồi DB tốt hơn, hoặc tách OSRM khi số đo cho thấy routing đang làm chậm các dịch vụ cùng host. [Chỉ số CloudWatch Agent](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/metrics-collected-by-CloudWatch-agent.html)

