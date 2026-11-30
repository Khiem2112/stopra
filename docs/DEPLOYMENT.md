# Triển khai Stopra trên EC2

Stopra chạy trên một EC2 Amazon Linux 2023 x86_64. Cloudflare Tunnel cung cấp HTTPS trên một tên miền phụ. Gateway Nginx phục vụ PWA và chuyển tiếp `/api/` trên cùng origin. PostgreSQL, Redis và OSRM chỉ kết nối trong Docker. Security Group mặc định đóng toàn bộ cổng inbound. Quản trị EC2 bằng AWS Systems Manager Session Manager.

## Đưa gói cài host và dữ liệu bản đồ lên S3

Cần PowerShell 7, Python 3.12 trở lên, `tar`, Docker, AWS CLI đã đăng nhập, PostgreSQL local đã nạp địa điểm TP.HCM và graph OSRM MLD đã biên dịch offline bằng [script chuẩn bị graph](../infra/osrm/prepare_osrm.sh). Bộ dữ liệu CI chỉ dành cho kiểm thử.

Chạy publisher từ thư mục gốc của repo trên máy vận hành.

```powershell
.\script\local\publish_map_artifacts.ps1 `
  -BucketName 'stopra-prod-maps-123456789012' `
  -Region 'ap-southeast-1' `
  -Prefix 'bootstrap/hcmc-current' `
  -StackName 'stopra-prod' `
  -EnvironmentName 'prod' `
  -GitHubRepository 'OWNER/REPO' `
  -DryRun
```

Thay `stopra-prod-maps-123456789012` bằng tên bucket riêng của Stopra trong region triển khai. `-DryRun` chuẩn bị và kiểm tra artifact local. Sau đó chạy lại bỏ cờ này để tạo hoặc cấu hình bucket và upload.

- `host-bundles/<sha256>.tar.gz` chứa script `infra/ec2`, unit systemd và cấu hình Compose/Nginx production. Tên object là SHA256 của gói.
- `bootstrap/hcmc-current/` chứa `hcmc-places.dump`, `hcmc-osrm.tar.gz`, `manifest.json` và `SHA256SUMS`. Dump xuất `places`, `place_sources` và sequence `places_id_seq`. Dùng `-PlacesDumpPath` nếu đã có dump PostgreSQL 15 theo đúng danh sách này. Dùng `-OsrmDirectory` nếu graph nằm ngoài `data/osrm`.
- `backups/postgres/` nhận backup dữ liệu người dùng từ timer trên EC2 sau khi ứng dụng chạy. Quy trình restore nằm ở phần cuối.

## Cấp hạ tầng và kiểm tra VPS

Nếu dùng CD, tạo GitHub OIDC provider `token.actions.githubusercontent.com` với audience `sts.amazonaws.com` một lần trong tài khoản AWS. Sau khi upload, chạy lệnh `aws cloudformation deploy` mà publisher in. Lệnh truyền cả `MapArtifactBucketName`, `MapArtifactPrefix` và `HostBundleSha256`. Giữ `ExposeHttpIngress=false` cho Tunnel. Xem mã instance trong stack và vào Session Manager bằng các lệnh sau.

```powershell
aws cloudformation describe-stacks --region ap-southeast-1 --stack-name stopra-prod --query 'Stacks[0].Outputs'
aws ssm start-session --region ap-southeast-1 --target i-REPLACE_ME
```

Dùng giá trị `InstanceId` của stack. Trên VPS, `UserData` gọi `cfn-init` để tải gói host bằng IAM role của EC2, kiểm tra SHA256 rồi giải nén. `stopra-bootstrap.sh` sau đó cài Compose, gắn EBS vào `/srv/stopra-data` và đồng bộ bộ dữ liệu bản đồ vào EBS. Xác nhận bootstrap trước khi bật deploy.

```bash
sudo cloud-init status --wait --long
sudo test -f /var/lib/stopra/bootstrap-ready
sudo cat /var/lib/stopra/host-bundle.sha256
findmnt /srv/stopra-data
sudo systemctl status stopra-backup-db.timer
```

Khi bootstrap lỗi, xem `/var/log/cloud-init-output.log` và `/var/log/cfn-init-cmd.log`. Nếu chuyển một stack đang chạy từ template nhúng bundle sang template này, lên lịch bảo trì. Lần chuyển đổi đổi `UserData`, khiến CloudFormation khởi động lại EC2 dùng root EBS. Sao lưu trước và kiểm tra change set. [Hành vi cập nhật EC2 của CloudFormation](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-ec2-instance.html#cfn-ec2-instance-userdata)

## Cập nhật script hoặc cấu hình host

Chạy publisher với `-Artifacts Host` và bucket, region, tên stack hiện tại. Áp dụng lệnh CloudFormation in ra để đổi `HostBundleSha256`. Sau đó chạy `sudo /usr/local/sbin/stopra-refresh-host.sh` qua Session Manager và đối chiếu `/var/lib/stopra/host-bundle.sha256` với hash đã publish. Nếu cấu hình gateway thay đổi, tạo lại container gateway trong cửa sổ bảo trì. Giữ các gói host còn được stack sử dụng trên S3 để EC2 thay thế có thể bootstrap.

## Cấu hình runtime và GitHub Actions

Tạo Cloudflare Tunnel chạy từ xa và khai báo public hostname HTTPS trỏ tới `http://gateway:80`. Lưu token vào `CLOUDFLARE_TUNNEL_TOKEN` trong cấu hình runtime. Thêm hostname HTTPS vào `CORS_ORIGINS` và kiểm tra DNS ở Cloudflare. `ExposeHttpIngress=true` chỉ mở HTTP port 80 và host không tự kết thúc TLS.

Chọn một nguồn cấu hình runtime. File `/etc/stopra/stopra.env` là file regular do `root` sở hữu, mode `0600`, cú pháp dotenv của Docker Compose. Nếu file không tồn tại, host đọc tham số trực tiếp như `/stopra/prod/POSTGRES_PASSWORD` từ SSM Parameter Store và ghi file mode `0600` dưới `/run/stopra/`. Đặt secret vào `SecureString`, và khi dùng KMS key riêng hãy cấu hình `RuntimeParameterKmsKeyArn` cùng quyền decrypt trong key policy. Đặt tên biến chữ hoa và mỗi giá trị trên một dòng.

Các biến cần cấu hình gồm `POSTGRES_PASSWORD` và `CLOUDFLARE_TUNNEL_TOKEN` khi dùng Tunnel. Nếu mật khẩu chứa ký tự dành riêng trong URL, thêm `POSTGRES_PASSWORD_URLENCODED` với giá trị đã percent-encode để Compose ghép vào `DATABASE_URL`. Dùng cùng thiết lập `POSTGRES_USER`, `POSTGRES_DB` và mật khẩu trên EBS PostgreSQL đã khởi tạo. Nếu bật admin hoặc voice, cấu hình `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` theo tính năng cần dùng. Đặt API key của các nhà cung cấp LLM đã bật theo [.env.example](../.env.example).

Tạo GitHub Environment `production` và giới hạn deployment branch ở `main`. Tạo repository variables với các giá trị sau.

- `STOPRA_AWS_REGION` dùng AWS region của stack.
- `STOPRA_ECR_REPOSITORY_PREFIX` lấy từ `EcrRepositoryPrefix`.
- `STOPRA_ECR_PUBLISH_ROLE_ARN` lấy từ `EcrPublishRoleArn`.
- `STOPRA_SSM_DEPLOY_ROLE_ARN` lấy từ `DeployRoleArn`.
- `STOPRA_SSM_DOCUMENT_NAME` lấy từ `DeployDocumentName`.
- `STOPRA_INSTANCE_ID` lấy từ `InstanceId`.
- `STOPRA_SSM_DEPLOY_ENABLED` đặt `true` sau khi bootstrap và cấu hình runtime xong.

## Release và rollback

Pull request và push `main` chạy Ruff, toàn bộ pytest với PostgreSQL/PostGIS, Redis và OSRM tạm, cùng `npm ci`, TypeScript typecheck và frontend build. Khi push `main` có role ECR, Buildx build hai image theo full commit SHA, kiểm tra chính cặp image qua Nginx tại `/`, `/api/v1/live` và `/api/v1/health`, rồi đẩy các tag còn thiếu lên ECR. Khi bật deploy, workflow dùng role của Environment `production` gọi SSM Document cố định với `ReleaseSha`. Workflow kiểm tra commit vẫn ở đầu `main` trước khi gửi lệnh, tuần tự hóa các deploy và ghi kết quả SSM vào job summary.

Trên EC2, deploy chạy migration one-shot trước khi khởi động slot mới. Với CSDL chưa có địa điểm, deploy restore dump bootstrap, tái tạo `place_search_tags` và xác nhận số bản ghi theo manifest. Slot ứng viên được kiểm tra trực tiếp qua Docker ở trang chủ, health của cả ba dịch vụ, geocode `120 Nguyễn Huệ` và lập tuyến giữa hai tọa độ với `routing_mode=osrm`. Khi kiểm tra đạt, gateway chuyển upstream qua `nginx -t` và reload, xác nhận lại qua gateway, chờ drain rồi dừng slot cũ. Nếu kiểm tra sau reload thất bại, script khôi phục upstream cũ và deploy báo lỗi. Giữ migration tương thích với cả hai release trong lúc chạy song song.

Nếu cần chọn lại release trước qua Session Manager, chạy lệnh rollback. Lệnh khởi động lại cặp image trước đó và kiểm tra qua cùng các cổng kiểm định. Migration đã áp dụng tiếp tục có hiệu lực.

```bash
sudo /usr/local/sbin/stopra-deploy.sh --rollback
```

Để chạy thủ công một SHA cụ thể, truyền full SHA thay cho `--rollback`. Theo dõi job summary của GitHub hoặc đọc kết quả trực tiếp trong Session Manager. Sau khi deploy, kiểm tra HTTPS trên hostname Cloudflare và thử GPS hoặc microphone trên thiết bị thật nếu dùng voice.

## Cập nhật bản đồ

Biên dịch graph mới offline và chạy `script/local/publish_map_artifacts.ps1` với `-Artifacts Map`, cùng bucket và prefix hiện tại. Qua Session Manager, chạy lệnh sync để xác thực checksum, tải dữ liệu mới và cập nhật con trỏ trên EBS. S3 bootstrap chỉ tự nạp dump vào database trống. Để cập nhật địa điểm trên database đang phục vụ, chạy quy trình nhập dữ liệu offline đã kiểm tra, giữ nguyên liên kết tới các ID địa điểm hiện hữu.

```bash
sudo /usr/local/sbin/stopra-sync-map-data.sh
sudo /usr/local/sbin/stopra-sync-map-data.sh --restart-osrm
```

Chỉ dùng `--restart-osrm` khi muốn chuyển graph của container đang chạy. Lệnh thử phục hồi graph cũ nếu graph mới không healthy. Trong khoảng OSRM khởi động lại, tuyến có thể tạm thời chuyển sang `fallback_haversine`.

## Sao lưu và khôi phục PostgreSQL

`stopra-backup-db.timer` chạy hằng đêm lúc 03:00 giờ Việt Nam (20:00 UTC hôm trước). Timer lưu dump dữ liệu động cùng checksum SHA256 dưới `backups/postgres/` trong bucket riêng. Giữ dump bootstrap tương ứng nếu cần tái dựng dữ liệu địa điểm và các ID được tham chiếu. Để sao lưu cả database theo yêu cầu, chạy lệnh sau trên VPS.

```bash
sudo /usr/local/sbin/stopra-backup-db.sh --full
sudo journalctl -u stopra-backup-db.service
```

Dùng tài khoản vận hành có quyền đọc nhánh backup để tải dump và file `<timestamp>.dump.sha256`. Kiểm tra checksum trong thư mục chứa cả hai file. Đặt `PGHOST`, `PGUSER` và thông tin xác thực của cụm PostGIS 15 biệt lập trước khi diễn tập phục hồi bản full vào một database mới.

```bash
dump='<timestamp>.dump'
sha256sum --check "$dump.sha256"
createdb --template=template0 stopra_restore
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname=stopra_restore "$dump"
```

Với bản dữ liệu động, chuẩn bị trước schema tương thích và nạp dump địa điểm giữ đúng ID cũ. Dùng `pg_restore --list` để tạo danh sách restore và đối chiếu `schema_migrations` của backup với database đích. Khi ledger đã tương ứng, bỏ mục `TABLE DATA public schema_migrations` khỏi danh sách và truyền danh sách đã kiểm tra bằng `--use-list`. Kiểm tra số dòng, ràng buộc tham chiếu và smoke test trên dữ liệu đã khôi phục trước khi chuyển lưu lượng. [Chi tiết hạ tầng CloudFormation](../infra/cloudformation/README.md)
