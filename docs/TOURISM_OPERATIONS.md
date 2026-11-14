# Vận hành du lịch, tài khoản và chia sẻ

Phạm vi được chốt tại `QA-task-07-12.md`. TASK-12 và công cụ gán địa danh lên map được hoãn; provider và API key vẫn theo env hiện có.

## Nâng cấp database

Áp dụng `script/migrate_tourism_and_accounts.sql` bằng tài khoản migration sau khi sao lưu database. Đây là migration bổ sung, chạy lại được, không seed lại địa điểm hoặc chuẩn bị lại graph OSRM. `init_db.sql` cũng có schema cho database mới; database đã có volume cần chạy migration chủ động trước khi chạy backend mới.

PowerShell với Compose local và user/database mặc định:

```powershell
Get-Content -Raw script/migrate_tourism_and_accounts.sql | docker compose --env-file .env -f infra/docker/docker-compose.yml exec -T postgres psql -v ON_ERROR_STOP=1 -U stopra -d stopra
```

Nếu operator đã thay user/database, dùng giá trị cấu hình tương ứng. Không in `docker compose config` chứa env đã resolve vào log công khai. Không thêm migration/ingestion nặng vào startup ứng dụng.

Chuyến cũ giữ nguyên `owner_id = NULL`; tài khoản mới không nhận lại chúng tự động. Endpoint `/trips/{id}` nay cần user session và kiểm tra owner. Khách vẫn lập tuyến được và nhận kết quả của request, nhưng UUID không phải link công khai.

## Nội dung du lịch

Nguồn OSM/Overture không tự trở thành nội dung du lịch đã xác minh. Không tạo giá, giờ mở cửa hoặc địa điểm mẫu giả trên database sử dụng thật. Khi chưa có nội dung đủ điều kiện, `/day` hiển thị trạng thái chưa có địa điểm đã duyệt.

Admin đăng nhập bằng `/api/v1/admin/login` với cấu hình hiện có. Dùng tìm kiếm `/api/v1/geocode` để lấy ID địa điểm chuẩn, rồi:

- `GET /api/v1/admin/tourism/{place_id}`: đọc nháp/bản xuất bản và revision. Chưa có metadata trả 404.
- `PUT /api/v1/admin/tourism/{place_id}`: gửi `expected_revision` và `metadata`; revision 0 chỉ tạo mới. Metadata không nhận tọa độ mới hoặc ID nguồn giả.
- `POST /api/v1/admin/tourism/{place_id}/publish`: duyệt đúng revision, xác nhận thuộc TP.HCM và nguồn giờ mở cửa còn hiệu lực.
- `POST /api/v1/admin/tourism/{place_id}/suspend`: ngừng sử dụng trong lịch mới. Bản chụp đã lưu không thay đổi.

Lấy schema request chính xác tại `/openapi.json`. `opening_hours` dùng weekday 0 là thứ hai, phút trong ngày từ 0 đến 1440, khoảng mở phải kết thúc sau giờ bắt đầu. Giờ qua đêm cần tách theo ngày. `exceptions` ghi theo ngày địa phương; danh sách rỗng nghĩa là đóng cửa. Khoảng giá VND theo person/group; miễn phí phải là giá 0 có nguồn. Dữ liệu quá 90 ngày không còn được coi là xác minh cho lịch mới. Giá thiếu/hết hạn không chặn địa điểm có giờ hợp lệ nhưng làm chi phí chưa đầy đủ.

Sửa bản đã xuất bản chỉ thay nháp. Bản đang phục vụ chỉ đổi khi publish. Mỗi thao tác được lưu ở `tourism_revisions`; import batch không ghi vào các bảng nội dung này. Bbox và trường city mặc định không dùng để xác nhận ranh giới TP.HCM. Bản đầu chọn điểm đầu/cuối trong danh mục POI đã duyệt, không gán vùng hợp lệ bằng khoảng cách tới một POI.

## Tài khoản, lưu và chia sẻ

User session riêng với admin, cookie HttpOnly/SameSite strict, Secure trên HTTPS; token chỉ lưu băm phía server và thu hồi khi đăng xuất. Không có bộ đếm đăng nhập sai/khóa tài khoản. Giới hạn đăng ký còn lại của phương án A là 5 lượt/IP/giờ; Redis lỗi thì đăng ký báo thử lại, đăng nhập không phụ thuộc bộ đếm này. Chưa có xác minh/khôi phục email.

Kết quả lập lịch được giữ một giờ bằng capability riêng. Lưu lịch sử cần user session và capability của kết quả; server lưu phương án đã tính, không nhận snapshot giá/tuyến do client tự tạo. Tìm lịch sử theo tên chuyến/tên điểm không phân biệt dấu/hoa thường, ngày tạo theo TP.HCM, cursor theo `(created_at, id)` giảm dần. Lập lại dùng ngày/giờ mới với các điểm của bản lưu làm điểm bắt buộc; điểm đã ngừng hoạt động cần người dùng xử lý. Bản nguồn giữ nguyên.

Chia sẻ chỉ từ bản đã lưu chưa lưu trữ, cần ít nhất hai POI sau khi ẩn điểm riêng tư. Chủ chuyến xem trước chính xác dữ liệu công khai trước khi tạo link 7 ngày. Người nhận không cần tài khoản. Thay đổi tên/lập lại không sửa link cũ. Thu hồi hoặc lưu trữ làm link vô hiệu; khôi phục không làm token cũ sống lại. Token chỉ trả khi tạo, danh sách trạng thái không trả lại token. Nginx tắt access log cho đường shared và API; backend log đường redacted. Trang có no-referrer và API có no-store.

Google Maps URLs không cần API key. Xuất tối đa ba điểm trung gian mỗi chặng và URL tối đa 2.048 ký tự, có điểm nối chặng; Google tự tính lại tuyến và thời gian. Một số sản phẩm Google có thể bỏ qua waypoint nên UI cũng ghi giới hạn đó. Xem [tài liệu chính thức được kiểm tra ngày 2026-11-27](https://developers.google.com/maps/documentation/urls/get-started).

Chạy định kỳ bởi operator, ngoài startup: xóa `day_plans` và `user_sessions` đã hết hạn để giữ dung lượng. Không xóa lịch sử hoặc share audit cùng công việc dọn dữ liệu tạm. Sao lưu các bảng tài khoản, bản chụp và revision cùng PostGIS; không xuất cookie, capability hoặc secret vào báo cáo.

## Kiểm tra cô lập

```powershell
& app/backend/.venv/Scripts/python.exe script/qa/test_tasks_07_11.py -q --tb=short --show-capture=no
npm --prefix app/frontend run test
npm --prefix app/frontend run typecheck
npm --prefix app/frontend run build
```

Harness tạo database tên `stopra_test_<random>`, sao chép chỉ đọc một tập địa điểm/nguồn hiện có để dùng với integration test cũ, kiểm tra migration hai lần, và chạy Redis container riêng ở cổng ngẫu nhiên. Chỉ database thử có dữ liệu du lịch tổng hợp từ fixture. OSRM local được gọi ở chế độ đọc; LLM trong bộ test dùng stub, không gọi provider trả phí. Kết thúc tự dọn database và Redis thử, không xóa cache hoặc dữ liệu của ứng dụng local.

Theo chỉ dẫn mới của người dùng, UI và HTTP QA chỉ truy cập `http://localhost:5173` hoặc URL đang deploy. Harness không còn tạo backend/frontend HTTP ở cổng riêng; hai tùy chọn cũ `--serve`/`--bruno` bị từ chối ngay trước khi tạo tài nguyên. Harness chỉ chạy pytest qua ASGI cùng database/Redis cô lập. Bộ `testing/features` đã từng đạt 27/27 request trên môi trường thử ở lần trước; không tự chạy các request ghi metadata tổng hợp của bộ đó vào database đang phục vụ. Session Bruno chỉ dùng runtime variables, không ghi vào environment file.

MapLibre 6 dùng worker riêng. `MapCanvas.tsx` cấu hình `setWorkerUrl` bằng import `?worker&url` của Vite để worker được bundle và phục vụ cùng origin. Xem [hướng dẫn ESM/Vite](https://maplibre.org/maplibre-gl-js/docs/). Khi nâng MapLibre, kiểm tra cả asset worker; typecheck riêng không phát hiện worker URL sai.

## Kiểm tra webapp local bằng Playwright

Theo yêu cầu người dùng, không dùng Computer Use. Cài dev dependencies backend và Chromium một lần, rồi dùng server đang chạy ở `localhost:5173`:

```powershell
& app/backend/.venv/Scripts/python.exe -m playwright install chromium
& app/backend/.venv/Scripts/python.exe script/qa/test_local_webapp.py --help
& app/backend/.venv/Scripts/python.exe script/qa/test_local_webapp.py --recon
& app/backend/.venv/Scripts/python.exe script/qa/test_local_webapp.py
```

Runner mở Chromium headless, chờ `networkidle`, quan sát DOM/screenshot trước khi thao tác và luôn đóng trình duyệt. Không mở thêm HTTP server. Kết quả JSON và ảnh nằm trong `data/testing/webapp/`, được gitignore vì ảnh thử nghiệm có thể chứa dữ liệu hiển thị trong trình duyệt.

- `live`: đọc API thật để kiểm tra catalog rỗng, tìm kiếm, phục hồi khi mất mạng, link sai và viewport 360/430 px.
- `itinerary`: lấy tọa độ địa danh thật qua geocoding hiện có; metadata, giá, tài khoản và route là fixture có nhãn QA trong bộ chặn request của trình duyệt. Mọi request ghi bị chặn, không gửi vào database. Kiểm tra chuyển phương án, lưu, preview, chia sẻ/thu hồi, mở snapshot và logout trên desktop/mobile.
- `gps`: giả lập Geolocation ở viewport mobile, kiểm tra watcher duy nhất, accuracy, về GPS, dừng, giữ nguyên prompt và không phát sinh POST. Đây không phải kiểm tra GPS vật lý.

Có thể chạy riêng bằng `--scenario live`, `--scenario itinerary` hoặc `--scenario gps`. Database local hiện có schema mới nhưng chưa có nội dung du lịch đã xuất bản; không nhập giá/giờ giả để ép luồng lập lịch thật thành công. Operator cần bổ sung metadata có nguồn qua API admin để sử dụng lịch trình với dữ liệu thực tế.
