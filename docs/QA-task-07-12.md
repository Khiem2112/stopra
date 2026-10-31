# Quyết định cần chốt cho TASK-07 đến TASK-12

Ngày lập: 2026-11-27.

Trạng thái: Người dùng đã chọn các quy tắc A còn lại cho TASK-07 đến TASK-10, với điều chỉnh bên dưới. Nội dung Q11 là thiết kế kỹ thuật được giao cho agent nghiên cứu; Q12 hoãn, không được coi là đã duyệt.

## Quyết định người dùng ngày 2026-11-27

- “chưa cần làm luồng gán địa danh trên bản đồ”: không xây công cụ nội dung gán/tạo địa danh trên map. Tái sử dụng địa điểm đã có trong PostGIS; metadata du lịch quản lý qua API admin, không thêm UI gán địa danh. Luồng chọn điểm chuyến hiện hữu giữ nguyên.
- “không cần check số lần đăng nhập sai”: không thêm bộ đếm đăng nhập sai, khóa tài khoản hoặc quota đăng nhập mới. Không thay rate limit admin hiện có.
- “chưa cần làm cấu hình AI trên giao diện”: hoãn TASK-12 và không thêm cơ chế lưu/quản trị secret mới. Provider/key tiếp tục theo env hiện có.
- “giải pháp track GPS thì cần bạn tự research thêm”: nghiên cứu W3C/MDN/Chrome rồi triển khai foreground tracking trong hook GPS hiện có.
- Câu trả lời tiếp theo: “Dùng các quy tắc A còn lại” cho TASK-07 đến TASK-10. Những đề xuất trái với các điều chỉnh trên bị thay thế.
- Chỉ kiểm tra giao diện/HTTP tại `localhost:5173` hoặc URL đang deploy; không mở frontend/backend HTTP ở cổng thử riêng. Các test ASGI/database cô lập tiếp tục dùng harness, không seed nội dung tổng hợp vào database đang phục vụ.
- Người dùng yêu cầu thử local lại bằng `webapp-testing`, không dùng Computer Use. Dùng Python Playwright headless với server hiện có tại `http://localhost:5173`.

Đã đọc sáu task, `BUSINESS_LOGIC.md`, `FEATURE_ROADMAP.md`, `PLACE_DATA.md` và các module xác thực admin, provider, persistence chuyến, GPS hiện có. Repo hiện có admin session riêng, chưa có tài khoản người dùng; chuyến hiện tại chưa có owner; nguồn địa điểm chưa có metadata du lịch đã duyệt. Bbox import không phải ranh giới TP.HCM.

## Cách trả lời

- A: Dùng toàn bộ phương án A bên dưới cho phiên bản đầu, gồm các giới hạn được công bố.
- B: Dùng A nhưng bổ sung chuyên viên và người duyệt riêng ngay trong TASK-07; người nhập không tự duyệt phiên bản mình sửa. Các quyết định khác giữ như A.
- C: Nêu những mục cần thay đổi theo nhãn Q7 đến Q12; các mục còn lại chỉ được xem là chấp thuận nếu người dùng nói rõ.

## Q7: Lịch một ngày và nội dung du lịch

Phương án A:

- Chỉ hỗ trợ ô tô với graph OSRM `driving` hiện tại; không gắn nhãn xe máy, đi bộ hoặc xe đạp cho graph đó.
- Chỉ gợi ý địa điểm được admin xác nhận thuộc TP.HCM. Xác nhận phạm vi là thuộc tính nội dung được duyệt; không dùng bbox import hoặc trường city mặc định làm bằng chứng ranh giới. Địa điểm tỉnh khác bị loại khỏi lịch du lịch. Điểm đầu/cuối người dùng chọn ngoài phạm vi được yêu cầu đổi trước khi lập lịch.
- Admin hiện có được nhập, sửa, duyệt và ngừng xuất bản. Chưa tạo vai trò chuyên viên/người duyệt riêng trong bản đầu. Trạng thái nháp, đã xuất bản, ngừng hoạt động; chỉnh sửa thông tin đã xuất bản tạo nháp mới, bản đã duyệt chỉ đổi khi xuất bản. Lưu người sửa, người duyệt, thời điểm và nguồn của phiên bản.
- Ngân sách là tổng VND cho cả nhóm, chỉ gồm vé/hoạt động và ăn uống được khai báo; không gồm xăng, taxi, đỗ xe, lưu trú hoặc mua sắm. Công bố rõ phạm vi này trong form và kết quả. Giá theo người nhân số người; giá theo nhóm tính một lần. Chỉ nhận VND, khoảng giá không âm, nguồn và ngày xác minh; giá 0 vẫn cần xác minh.
- Ngân sách là ràng buộc trên cận trên của các khoản đã biết. Nếu có khoản chưa có giá, cho trả lịch với trạng thái chi phí chưa đầy đủ, không khẳng định trong ngân sách. Không có lịch thỏa ràng buộc thì trả lý do và cách nới ngân sách/thời gian, không tự nới.
- Thời lượng ghé do admin nhập; giờ mở cửa theo các khoảng trong tuần và ngoại lệ theo ngày, múi giờ Asia/Ho_Chi_Minh. Thiếu giờ, thiếu thời lượng hoặc dữ liệu giờ quá 90 ngày không được tự đưa vào lịch khả thi; điểm ghim gặp tình huống này trả yêu cầu xác minh. Giá quá 90 ngày được coi là chưa có giá hợp lệ.
- Toàn bộ lịch phải nằm trong ngày địa phương đã chọn; tính cả di chuyển, chờ mở cửa và ghé thăm. Ăn uống là điểm ghé có thời lượng, không cộng một bữa ăn không có địa điểm/giá nguồn.
- Dùng bộ lập lịch xác định với tìm kiếm giới hạn, tái sử dụng PostGIS và OSRM; chưa thêm solver. Tối đa 30 ứng viên và 8 điểm hoạt động, đồng thời tuân thủ giới hạn 15 điểm hiện có. Điểm đầu/cuối/ghim là bắt buộc; điểm bị loại không được tự thêm lại. OSRM fallback được trả kèm cảnh báo thời gian chỉ là ước lượng.

Lựa chọn thay thế: B dùng quy trình chuyên viên/người duyệt ở phần cách trả lời. C có thể yêu cầu thêm phương tiện hoặc ranh giới hành chính chuẩn, nhưng cần bổ sung dữ liệu và graph phù hợp trước khi cam kết.

## Q8: Phương án thay thế

Phương án A:

- Tối đa ba phương án: ưu tiên sở thích, tiết kiệm và ít di chuyển. Xếp hạng xác định; ID địa điểm là khóa phân xử cuối khi bằng điểm.
- Bắt buộc giữ điểm đầu, cuối, điểm ghim, ngày, thời gian, quy tắc giờ mở cửa và ngân sách Q7. Người dùng ghim/bỏ ghim điểm và loại điểm ngay trên danh sách, sau đó chủ động tính lại.
- Ưu tiên sở thích theo số điểm phù hợp tag đã duyệt; tiết kiệm theo cận trên chi phí khi toàn bộ giá đủ; ít di chuyển theo thời gian di chuyển. Không dùng confidence nguồn làm độ hấp dẫn. Thông tin thiếu thì không gắn nhãn rẻ nhất hoặc so sánh chi phí chắc chắn.
- Hai phương án phải khác ít nhất một địa điểm hoạt động; chỉ đổi nhãn hoặc đảo thứ tự cùng tập điểm không đủ. Nếu chỉ có một lịch thì trả một lịch và lý do không có lịch khác; không có lịch thì trả trạng thái không khả thi.
- Giới hạn toàn request 15 giây, tối đa 12 lời gọi OSRM bao gồm retry. Hết giới hạn chỉ trả các phương án đã hoàn thành kèm trạng thái chưa đầy đủ; không trả lịch đang tính dở. Không giữ transaction DB trong lúc gọi routing.

Lựa chọn thay thế: C có thể yêu cầu khác lịch ghé nhưng cùng tập điểm cũng được coi là phương án khác, hoặc đổi trọng số/tổng thời gian tính.

## Q9: Tài khoản và lịch sử

Phương án A:

- Đăng ký bằng email và mật khẩu, đăng nhập/đăng xuất; chưa có OAuth, xác minh email hoặc khôi phục mật khẩu qua email trong bản đầu. UI công bố giới hạn khôi phục. Mật khẩu băm bằng thư viện chuẩn, không tự viết thuật toán.
- Phiên người dùng riêng với phiên admin, token ngẫu nhiên lưu dạng băm phía server, cookie HttpOnly/SameSite và Secure trên HTTPS; hết hạn tuyệt đối sau 7 ngày, đăng xuất thu hồi phía server. Bảo vệ thao tác ghi theo cùng origin/CSRF. Không đưa token vào localStorage hoặc chuyến.
- Giới hạn đăng nhập theo IP và tài khoản: tối đa 5 lần thất bại trong 15 phút; đăng ký tối đa 5 lần/IP/giờ. Bộ đếm dùng kho dùng chung, không chỉ bộ nhớ mỗi worker. Kho xác thực/giới hạn lỗi thì từ chối đăng nhập mới với thông báo thử lại.
- Chuyến cũ giữ nguyên owner NULL, không tự nhận về tài khoản nào. API lịch sử riêng tư chỉ trả chuyến của user đã đăng nhập; truy cập chi tiết chuyến cũ theo UUID không tiếp tục là đường công khai. Khách vẫn lập kế hoạch nhưng lưu vào lịch sử cần đăng nhập và thao tác lưu rõ ràng.
- Bản lưu có tên, input lập lịch và snapshot đầy đủ kết quả/nguồn/giá. Mở lại chỉ đọc snapshot; lập lại dùng dữ liệu hiện tại tạo kết quả mới, chưa ghi đè nguồn và chưa tự lưu. Điểm không còn hợp lệ được báo rõ để người dùng xử lý.
- Tìm tên chuyến và tên điểm không phân biệt hoa thường/dấu tiếng Việt; ngày lọc theo ngày tạo tại Asia/Ho_Chi_Minh, bao gồm hai đầu. Phân trang cursor 20 bản ghi, tối đa 50, thứ tự created_at giảm dần rồi ID giảm dần.
- Hỗ trợ đổi tên và lưu trữ/khôi phục, chưa xóa vĩnh viễn trong bản đầu. Lưu trữ thu hồi link chia sẻ; khôi phục không phục hồi token cũ. Không thể hiện lịch sử lập kế hoạch là chuyến đã đi.

Lựa chọn thay thế: C có thể yêu cầu đăng ký do admin cấp, hoặc xác minh/khôi phục email ngay; cần chốt dịch vụ email trước khi triển khai phần đó.

## Q10: Chia sẻ và Google Maps

Phương án A:

- Link là snapshot cố định tại lúc chia sẻ, token ngẫu nhiên không đoán được; ai có link đều xem được, không cần đăng nhập. Hết hạn sau 7 ngày. Chủ chuyến xem trạng thái và thu hồi; tạo lại sinh token mới, không khôi phục token đã thu hồi.
- Không công khai owner/email, raw prompt, input tự do, log, secret hoặc dữ liệu GPS. Mặc định bỏ điểm xuất phát riêng tư, đoạn tuyến và mốc thời gian suy ra vị trí đó; công bố bản xem trước trước khi tạo link. Chỉ công khai các điểm POI được phép cùng lịch/giá/nguồn đã lọc; nếu không đủ điểm để chia sẻ thì yêu cầu chỉnh lựa chọn.
- Lưu trữ chuyến làm link vô hiệu. Đổi tên hoặc lập lại chuyến không âm thầm cập nhật snapshot cũ. Chưa hỗ trợ sao chép vào tài khoản người nhận hoặc JSON import/export trong bản đầu.
- Google Maps nhận tọa độ đã xác thực theo thứ tự; dùng giới hạn chặng bảo thủ tương thích trình duyệt mobile và desktop, điểm cuối chặng trước là điểm đầu chặng sau. Giới hạn điểm trung gian và chiều dài URL sẽ kiểm tra lại bằng tài liệu chính thức khi triển khai. Chỉ xuất driving của bản đầu; ghi rõ Google tự tính lại tuyến và thời gian.
- Clipboard/Web Share thất bại hoặc không có thì hiển thị link có thể chọn/sao chép thủ công; chỉ báo thành công khi API thành công.

Lựa chọn thay thế: C có thể chọn chia sẻ cập nhật theo chuyến hoặc yêu cầu đăng nhập để xem; các lựa chọn này thay đổi chính sách quyền và snapshot.

## Q11: GPS ở foreground

Phương án A:

- Nút bật/tắt theo dõi tách khỏi lấy GPS một lần để chọn điểm đầu. Mặc định không tự theo tâm; nút về vị trí hiện tại thực hiện một lần, không giành lại tâm sau pan/zoom.
- Hiển thị timestamp/accuracy; vị trí quá 30 giây là cũ, accuracy lớn hơn 100 m là kém chính xác. Có thể hiển thị marker với cảnh báo nhưng không âm thầm dùng làm điểm đầu mới.
- Một watcher duy nhất, high accuracy chỉ khi bật và tab hiển thị, timeout 10 giây và maximumAge 5 giây. Tab ẩn dừng watcher và báo tạm dừng; hiện lại chỉ khởi động nếu chế độ vẫn bật. Từ chối quyền dừng theo dõi, cho thử lại chủ động. Timeout/mất tín hiệu giữ điểm cuối với nhãn cũ.
- Tắt/unmount hủy watcher và vô hiệu callback cũ. Không lưu vệt, gửi tọa độ live lên server, suy luận đến điểm hoặc tự lập lại tuyến.
- Bổ sung Vitest và React Testing Library cho hook/lifecycle; kiểm tra GPS thật trên HTTPS được ghi riêng, không coi stub là kiểm chứng thiết bị thật.

Lựa chọn thay thế: C có thể yêu cầu chế độ theo tâm liên tục riêng hoặc thay ngưỡng, nhưng không mở rộng sang GPS nền trong task này.

## Q12: Cấu hình AI, secret và quota

Phương án A:

- Giữ quy định key trong `.env`/host environment và `api_key_env`. UI admin ghi/thay/xóa key có chủ đích vào một file dotenv riêng trên volume bền vững, backend có quyền đọc/ghi, không nằm trong web root hoặc source tree. Không ghi đè `.env` gốc của dự án. Host env vẫn là đường khởi tạo/khôi phục; file quản lý chỉ override sau khi kích hoạt rõ ràng.
- Đây là secret dạng plaintext được bảo vệ bằng quyền filesystem và volume; không tuyên bố mã hóa ứng dụng. Backup chỉ do operator thực hiện vào kho mã hóa; rotation ghi file nguyên tử, khóa cập nhật và revision. File không được đưa vào Git, log, trace hoặc response. Ô trống giữ key, thay/xóa là thao tác riêng.
- Metadata provider/model/thứ tự/bật tắt lưu DB có revision; admin lưu nháp và kích hoạt nguyên tử. Phiên bản đang phục vụ tiếp tục dùng nếu nháp lỗi. Mỗi request giữ một snapshot provider/key nhất quán; cập nhật có hiệu lực cho request mới và đồng bộ giữa worker qua revision lưu bền vững.
- Chỉ cho phép endpoint HTTPS trong danh sách operator cấu hình sẵn của các provider có adapter đã hỗ trợ; UI không nhận URL tùy ý, không theo redirect sang host khác. Kiểm tra khả năng tương thích adapter thay vì coi mọi API là OpenAI-compatible.
- Toàn chuỗi tối đa 15 giây, tối đa 6 HTTP attempts, timeout mỗi attempt tối đa 8 giây và tối đa một retry/provider. Test kết nối gọi nhỏ qua cùng client/adapter, có nút báo có thể tính phí và thao tác chủ động, tối đa 3 lần/admin/phút.
- Quota bản đầu tính số request phân tích AI: mặc định 50/user/ngày và 1.000/toàn hệ thống/ngày theo Asia/Ho_Chi_Minh, operator cấu hình được. Mỗi request được giữ chỗ quota nguyên tử trước khi gọi provider, kể cả request sau đó thất bại. Retry/fallback nằm trong request đó và có bộ đếm attempt riêng. Khách chưa đăng nhập chỉ dùng luồng thủ công khi bật quota theo user.
- Quota bắt buộc lưu bền vững trong Postgres; Redis chỉ tối ưu, hỏng Redis không bỏ quota. Không kiểm tra/giữ quota được thì không gọi AI; luồng tìm điểm và routing thủ công vẫn hoạt động. Hiển thị số request/attempt và token khi provider có trả; không gọi đó là trần chi phí tiền hoặc giá chắc chắn.
- Compose/EC2/CloudFormation giữ nguyên mô hình triển khai, chỉ thêm mount/cấu hình cần thiết; không thêm gateway hoặc dịch vụ lưu secret bên ngoài.

Lựa chọn thay thế cho Q12: có thể chọn DB mã hóa bằng khóa chủ trong host env hoặc AWS Secrets Manager. Cần người dùng chọn rõ và sửa quy định `.env` tương ứng trước khi triển khai; không coi hai cơ chế đó là đã duyệt.

## Điều kiện tiếp tục

Sau khi người dùng trả lời, ghi lại nguyên văn lựa chọn và những thay đổi, cập nhật nghiệp vụ, rồi triển khai lần lượt TASK-07 đến TASK-12. Không đánh dấu Complete trước khi qua automated gates và review theo task-runner. Migration/test ghi dữ liệu phải dùng database kiểm thử, không dùng kho địa điểm local hiện tại làm database thử nghiệm.

## Kiểm tra nền đã thực hiện

- `app/backend/.venv/Scripts/python.exe -m ruff check app/backend`: đạt.
- Trong `app/backend`, `.venv/Scripts/python.exe -m pytest tests/test_prompt_parser.py tests/test_routing_fallback.py -q`: 31 test đạt; các lời gọi provider/routing được stub trong bộ test này.
- `npm --prefix app/frontend run typecheck`: đạt.
- `npm --prefix app/frontend run build`: đạt; có cảnh báo bundle lớn hơn 500 kB.
- Python hệ thống thiếu pytest và Ruff; đã dùng virtualenv sẵn có của backend, không cài thêm dependency.
- Chưa chạy toàn bộ integration test, migration, Bruno hoặc kiểm tra thiết bị thật. Các kết quả trên chỉ phản ánh nền trước triển khai, không phải nghiệm thu TASK-07 đến TASK-12.
