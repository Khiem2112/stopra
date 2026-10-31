# Dữ liệu địa điểm của Stopra

Ngày cập nhật: 2026-11-27.

## Nguồn dữ liệu và nơi lưu trữ

Stopra gom địa điểm từ OpenStreetMap và Overture Maps Places vào PostgreSQL/PostGIS để tìm kiếm và lập tuyến. PostGIS là kho lưu trữ và xử lý không gian của Stopra, không phải nhà cung cấp dữ liệu địa điểm. Việc nhập Overture không sửa dữ liệu OSM công khai và không yêu cầu đổi bản đồ MapLibre đang hiển thị.

- OSM cung cấp địa điểm, địa chỉ, đường và các đối tượng địa lý. Bản trích xuất đường OSM tiếp tục được dùng riêng để chuẩn bị graph OSRM.
- Overture Places bổ sung địa điểm từ nhiều nhà cung cấp. Lớp này độc lập với tập địa điểm OSM; có thể trùng cùng một địa điểm thực tế. Nó không bổ sung đường vào graph OSRM. Xem [Places Guide](https://docs.overturemaps.org/guides/places/).
- Chưa nhập GeoNames và chưa thu thập dữ liệu Google Maps.

Ứng dụng tiếp tục tra cứu trong bảng `places` qua PostGIS. Dữ liệu nguồn bổ sung được lưu tại `place_sources`, gồm ID nguồn, bản phát hành, điểm tin cậy về sự tồn tại, thuộc tính gốc, cách liên kết và thời điểm nhập. Không gán ID OSM giả cho địa điểm Overture.

Do tập địa điểm lớn hơn làm tăng các khớp từ ngẫu nhiên, ngưỡng tự chọn kết quả geocoding mặc định được tăng từ `0.35` lên `0.50`. Các ứng viên yếu còn đủ điểm hiển thị vẫn được trả về để người dùng xem, không tự trở thành điểm ghé. Cache geocoding chuyển sang namespace `v2` để không dùng lại quyết định tự chọn của phiên bản cũ. Điểm khớp truy vấn này khác với confidence về sự tồn tại của Overture.

## Phạm vi nhập Overture hiện tại

- Bản phát hành: `2026-11-18.0`, được xác minh qua [STAC catalog chính thức](https://stac.overturemaps.org/catalog.json).
- Vùng lấy dữ liệu: bbox `[106.20, 10.20, 107.10, 11.25]`, thứ tự tây, nam, đông, bắc; dùng cùng vùng với script OSM hiện có. Đây là vùng chữ nhật phục vụ ứng dụng, có thể chứa địa điểm ở tỉnh lân cận; không phải ranh giới hành chính TP.HCM.
- Chỉ nhập địa điểm có tên, ID nguồn, tọa độ Point hợp lệ và confidence từ `0.8` đến `1`. Nếu có địa chỉ thì phải có địa chỉ quốc gia `VN`.
- Bỏ các bản ghi được đánh dấu đóng cửa tạm thời hoặc vĩnh viễn. Chưa biết trạng thái hoạt động vẫn được giữ và không được coi là đã xác minh đang mở cửa.
- Nhập các loại địa điểm đủ điều kiện, gồm ăn uống, mua sắm, giải trí, tham quan và các nhóm khác; đây chưa phải danh sách du lịch được chuyên viên tuyển chọn.
- Giữ taxonomy, tên khác, website, thông tin liên hệ, địa chỉ và nguồn/giấy phép gốc trong JSON của `place_sources`. Một số loại được ánh xạ về category hiện có để dùng ngay với tìm kiếm hiện tại; taxonomy chi tiết vẫn được giữ.

Kết quả nhập vào PostGIS local ngày 2026-11-27:

- Đọc 520.833 bản ghi; nhận 88.172 bản ghi, bỏ 432.656 bản ghi có confidence thấp/thiếu và 5 bản ghi đóng cửa.
- Tạo 86.821 địa điểm chuẩn mới. Liên kết 1.351 bản ghi nguồn vào địa điểm đã có, gồm 1.078 liên kết với OSM và 273 liên kết với địa điểm Overture đã nhập trước trong cùng lần chạy.
- Bảng `places` có tổng 178.814 địa điểm; 91.993 bản ghi OSM giữ nguyên nội dung, đã đối chiếu checksum trước/sau.
- Các địa điểm Overture mới có 13.303 nhóm `restaurant`, 11.010 `cafe`, 1.650 `landmark`, 710 `entertainment`, 228 `mall` và 143 `park`, ngoài những nhóm khác. Đây là phân loại dữ liệu, không phải xác nhận tất cả phù hợp làm điểm du lịch.

Đã kiểm tra tải qua STAC trên một vùng nhỏ và nhập lại 3.995 bản ghi đủ điều kiện từ vùng đó: chỉ cập nhật nguồn, không thêm hoặc liên kết địa điểm mới. Migration đã chạy lại thành công. Tìm kiếm theo tên và tìm kiếm gần điểm qua repository hiện có đều tìm thấy địa điểm Overture mới. Đã xóa 14 cache geocoding cũ của lần chạy local để truy vấn tiếp theo lấy dữ liệu mới. Báo cáo lần nhập đầy đủ nằm tại `data/overture/hcmc-2026-11-18.0.import.json`; SHA-256 snapshot là `d42cd029aaf0bec407ad6c91cb077bf2fdd86042adda25f17433dae52ed7236a`.

Confidence của Overture đo sự tồn tại của địa điểm, không phải rating, độ hấp dẫn, độ chính xác của giá vé hoặc bảo đảm tọa độ/cửa vào. Giá, giờ mở cửa, thời lượng tham quan và độ phù hợp với sở thích vẫn cần dữ liệu được kiểm tra. Không suy ra thiếu giá là miễn phí.

## Liên kết và cập nhật dữ liệu

ID Overture được giữ nguyên để chạy lại không tạo thêm địa điểm cho cùng bản ghi. Bản ghi mới chỉ tự liên kết khi tìm được đúng một địa điểm có tên khớp sau chuyển chữ thường/bỏ dấu, cùng category và nằm trong 50 mét. Địa điểm đó có thể đến từ OSM hoặc Overture. Nhiều ứng viên hoặc tên gần giống được giữ riêng để tránh gộp sai.

Khi liên kết với OSM, script chỉ ghi nhận nguồn Overture và giữ nguyên thông tin OSM. Chỉ bản ghi Overture đã tạo địa điểm chuẩn mới được cập nhật tên, category, địa chỉ và tọa độ của địa điểm đó khi nhập lại. ID nội bộ của địa điểm giữ ổn định.

Cách ghép hiện tại có thể bỏ sót trường hợp đổi tên, khác ngôn ngữ, category khác hoặc điểm đánh dấu cách xa nhau trong cùng một khu du lịch. Hai chi nhánh cùng tên gần nhau cũng cần được kiểm tra. Chưa có công cụ duyệt, tách hoặc gộp thủ công.

Import hiện là bổ sung/cập nhật theo ID, không tự xóa hoặc ẩn các địa điểm cũ biến mất hay không còn vượt bộ lọc trong snapshot sau. Trước khi tự động hóa refresh cần thêm quy trình đối soát đóng cửa, bản ghi biến mất, ID thay đổi và bảo vệ dữ liệu chuyên viên chỉnh sửa. Lần nhập hiện tại không cấu hình lịch chạy định kỳ.

Xem [hướng dẫn vận hành](../script/README.md) để chạy migration, tải snapshot, kiểm tra và nhập dữ liệu. Mọi công việc này chạy offline theo batch, không chạy khi FastAPI khởi động. Snapshot và báo cáo nhập nằm trong `data/overture/`; chúng không được đưa vào Git.

## Hướng phát triển: chuyên viên ghi nhận địa điểm trên map

Đây là hướng nên ưu tiên cho tính năng du lịch vì dữ liệu mở cung cấp độ phủ, còn chuyên viên bổ sung nội dung cần để lập lịch. Mới ghi nhận định hướng, chưa triển khai giao diện/API hoặc chốt quyền nghiệp vụ.

- Chuyên viên chọn điểm trên bản đồ hoặc dùng GPS khảo sát, tìm địa điểm có sẵn trước khi tạo mới.
- Nhập tên, loại hoạt động, mô tả, giờ mở cửa, giá tham khảo, đơn vị tính, thời lượng tham quan và đối tượng phù hợp.
- Ghi nguồn thông tin, ngày xác minh, người ghi nhận và lịch sử chỉnh sửa; có trạng thái nháp/chờ duyệt/đã duyệt/ngừng hoạt động.
- Dùng dữ liệu khảo sát, thông tin do cơ sở cung cấp hoặc nguồn cho phép tái sử dụng. Không chép nội dung Google Maps vào dữ liệu nội bộ chỉ vì thao tác bằng tay.
- Tách nội dung chuyên viên xác minh khỏi dữ liệu import để refresh không ghi đè; liên kết về một địa điểm chuẩn và giữ nguồn của từng thông tin.
- Chốt quyền chuyên viên/người duyệt/admin và quy tắc xuất bản trước khi triển khai; LLM không tự tạo tọa độ, giá vé hoặc thời gian di chuyển.

## Google Maps: kết quả kiểm tra điều kiện sử dụng

Đã kiểm tra tài liệu chính thức ngày 2026-11-27. Theo điều khoản tiêu chuẩn, không dùng Google Maps/Places làm nguồn để quét, sao chép hàng loạt rồi lưu tên, địa chỉ, nhận xét hoặc địa điểm vào CSDL riêng của Stopra. Trả phí API không tự cấp quyền xây kho dữ liệu như vậy. Xem [điều khoản 3.2.3](https://cloud.google.com/maps-platform/terms).

Places API cho phép lưu Place ID; tọa độ có ngoại lệ cache tối đa 30 ngày khi áp dụng. Các ngoại lệ này không cấp quyền nhập lâu dài toàn bộ nội dung. Hiển thị kết quả Places trên bản đồ chịu yêu cầu dùng Google Map; nội dung hiển thị riêng cần attribution tương ứng. Xem [Places API policies](https://developers.google.com/maps/documentation/places/web-service/policies).

Vì vậy, không triển khai gom Google vào PostGIS trong lần này. Nếu sau này cần rating, ảnh hoặc review, đánh giá tích hợp API theo nhu cầu, điều kiện hiển thị và lưu trữ riêng; hoặc xin Google cấp quyền bằng thỏa thuận cụ thể. Phải kiểm tra lại điều khoản lúc thiết kế.

## Giấy phép và ghi nguồn

- OSM dùng ODbL và yêu cầu ghi nguồn; việc kết hợp, sử dụng công khai hoặc phân phối CSDL dẫn xuất cần tuân thủ các nghĩa vụ tương ứng. Lưu riêng bảng nguồn không tự miễn nghĩa vụ ODbL. Xem [OSM copyright](https://www.openstreetmap.org/copyright).
- Overture Places có giấy phép theo nguồn; giữ `sources[].license` và metadata gốc, tham chiếu [Overture attribution](https://docs.overturemaps.org/attribution/). Snapshot nhập hiện có nguồn CDLA-Permissive-2.0 và CC0-1.0. Lưu bản [CDLA Permissive 2.0](./licenses/CDLA-Permissive-2.0.txt) cùng dữ liệu chia sẻ theo giấy phép đó.
- Bản phân phối khác có thể chứa Foursquare theo Apache 2.0 hoặc nhà cung cấp mới. Trước khi nhập/phân phối bản mới cần kiểm tra danh sách giấy phép, kèm license/NOTICE và attribution được yêu cầu; không mặc định mọi dữ liệu Overture dùng một giấy phép.

Stopra đã lọc theo phạm vi, confidence và trạng thái; ánh xạ category; liên kết bản ghi trùng và chuyển dữ liệu sang schema nội bộ. Đây là các thay đổi so với dữ liệu Overture gốc. Tọa độ luôn lấy từ dữ liệu nguồn hoặc pin/GPS đã xác thực; khoảng cách và thời gian đường đi vẫn do OSRM tính, Haversine là dự phòng có ghi nhãn.
