# Lộ trình phát triển tính năng Stopra

- Ngày cập nhật: 2026-11-28.
- Trạng thái: yêu cầu và thứ tự ưu tiên đã được người dùng xác nhận. Đã bổ sung nền dữ liệu Overture Places trong PostGIS; các tính năng sản phẩm dưới đây chưa được triển khai.
- Mục đích: lưu phạm vi phát triển để tư vấn và lập kế hoạch; phân biệt phần dữ liệu đã có với tính năng tương lai.

## Các quyết định đã chốt

- Hỗ trợ nhiều người dùng; lịch sử và hồ sơ sở thích cần gắn với đúng người dùng.
- Admin quản lý cấu hình mô hình, nhà cung cấp và API key dùng chung của hệ thống.
- Phạm vi ban đầu là TP.HCM; mở rộng khu vực sau.
- Lập lịch du lịch trong một ngày, nhận giờ bắt đầu, tổng thời gian, sở thích và ngân sách.
- Giá tham khảo và giờ mở cửa do admin nhập hoặc kiểm tra, kèm nguồn và ngày cập nhật. Thiếu giá phải hiển thị chưa có giá.
- Ưu tiên tính năng du lịch và các phương án phù hợp sở thích trước.

## Thứ tự ưu tiên

### Ưu tiên 1: Lập lịch du lịch và ước tính chi phí

- Đề xuất điểm tham quan, quán ăn và địa điểm vui chơi cụ thể tại TP.HCM.
- Nhận điểm xuất phát, giờ bắt đầu, thời gian có thể dành cho chuyến đi, sở thích, ngân sách và số người.
- Kết hợp thời gian di chuyển, thời gian tham quan, giờ mở cửa và thời gian ăn uống để tạo lịch trong một ngày.
- Cho phép thay địa điểm hoặc bỏ điểm ghé và cập nhật lịch trình tương ứng.
- Hiển thị khoảng chi phí tham khảo, đơn vị tính theo người hoặc nhóm, nguồn và ngày cập nhật.
- Phân biệt các khoản đã biết và chưa có giá; không coi khoản chưa biết là miễn phí hoặc khẳng định tổng chi phí nằm trong ngân sách khi dữ liệu chưa đủ.
- Tận dụng tìm kiếm địa điểm hiện có để người dùng chọn và thay điểm ghé.

Điều kiện nền: có tập địa điểm đủ tin cậy, dữ liệu tham quan và công cụ để admin cập nhật nội dung. Đã có batch import OSM và Overture Places vào PostGIS. Hướng tiếp theo là chuyên viên ghi nhận/chỉnh sửa địa điểm trên map, kèm nguồn, ngày xác minh và quy trình duyệt; quyền cụ thể chưa chốt và công cụ chưa triển khai. Xem [dữ liệu địa điểm](./PLACE_DATA.md). Quản lý dữ liệu địa điểm phục vụ giai đoạn này khác với cấu hình mô hình AI ở ưu tiên 6.

### Ưu tiên 2: Đề xuất các lộ trình phù hợp hơn

- Tạo các phương án có sự khác biệt về điểm ghé hoặc lịch trình, chẳng hạn ưu tiên sở thích, tiết kiệm chi phí hoặc ít di chuyển.
- Cho người dùng so sánh thời gian, chi phí tham khảo, điểm ghé và lý do đề xuất.
- Giữ các điểm người dùng đã cố định và các ràng buộc bắt buộc khi tạo phương án khác.
- Bắt đầu với sở thích do người dùng khai báo và cách chấm điểm có thể giải thích; việc học từ lịch sử hành vi là hướng mở rộng sau.
- Phân biệt phương án lịch trình khác với đường đi khác giữa cùng các điểm.

### Ưu tiên 3: Lưu lịch sử và tìm kiếm chuyến đi

- Lưu và mở lại các lịch trình của từng người dùng.
- Tìm kiếm chuyến đã lưu theo tên chuyến, địa điểm hoặc khoảng ngày; bộ lọc cụ thể sẽ được chốt khi thiết kế tính năng.
- Cho phép đặt tên và lập lại từ một chuyến cũ.
- Lưu bản chụp lịch trình và giá tham khảo tại thời điểm tạo; tính lại dữ liệu khi người dùng chủ động yêu cầu lập lại.
- Phân biệt lịch sử lập kế hoạch với lịch sử di chuyển GPS thực tế.

Điều kiện nền: có tài khoản và kiểm tra quyền sở hữu dữ liệu trước khi cung cấp lịch sử cho nhiều người dùng. Tìm kiếm chuyến đi ở giai đoạn này là tìm trong lịch sử, khác với tìm kiếm địa điểm trên bản đồ.

### Ưu tiên 4: Chia sẻ tuyến đường

- Chia sẻ bằng link Stopra để giữ lịch trình, điểm ghé, ghi chú và chi phí tham khảo.
- Hỗ trợ mở các điểm ghé theo thứ tự trên Google Maps; tuyến dài có thể cần chia thành nhiều chặng theo giới hạn nền tảng.
- Cân nhắc định dạng JSON có phiên bản để xuất và nhập lại trong Stopra.
- Thiết kế quyền xem, thu hồi link và dữ liệu được chia sẻ; không mặc định công khai toàn bộ lịch sử hoặc vị trí GPS.
- Chốt riêng việc link chia sẻ giữ một bản chụp hay cập nhật theo chỉnh sửa của chủ chuyến.

### Ưu tiên 5: Theo dõi GPS vị trí hiện tại

- Cập nhật vị trí hiện tại trên bản đồ khi người dùng bật theo dõi và đang mở ứng dụng.
- Cho phép bật, tắt và đưa bản đồ về vị trí hiện tại.
- Hiển thị trạng thái mất quyền, mất tín hiệu hoặc vị trí đã cũ để người dùng biết mức độ tin cậy.
- Chốt riêng nhu cầu lưu vệt di chuyển, nhận biết đến điểm ghé và tính lại tuyến khi lệch đường.
- Theo dõi khi khóa màn hình hoặc ứng dụng chạy nền là phạm vi riêng, cần đánh giá giới hạn PWA và nhu cầu ứng dụng native.

### Ưu tiên 6: Cấu hình mô hình và API key

- Chỉ admin được quản lý provider, mô hình mặc định, phương án dự phòng và API key dùng chung.
- Có chức năng kiểm tra kết nối và hiển thị trạng thái cấu hình.
- Bổ sung giới hạn sử dụng để quản lý chi phí khi nhiều người dùng dùng chung tài khoản provider.
- Không trả API key đầy đủ về giao diện sau khi lưu hoặc ghi key vào log.
- Lựa chọn nơi lưu secret và cơ chế áp dụng thay đổi cấu hình cần được chốt trong thiết kế kỹ thuật.

Các giai đoạn trước tiếp tục dùng cấu hình AI phía server hiện có. Việc đưa cấu hình AI xuống cuối danh sách không trì hoãn công cụ quản lý nội dung du lịch ở ưu tiên 1.

## Bản Android sau MVP

Phát hành Stopra trên CH Play với React Native app shell phụ trách GPS, micro và quyền thiết bị. Frontend React hiện tại nhận dữ liệu từ shell qua hooks và tái sử dụng luồng gợi ý lộ trình. [Định hướng tích hợp Android](./VOICE_INPUT.md#định-hướng-bản-android-trên-ch-play)

## Dữ liệu OSM và khả năng đề xuất địa điểm

OSM có thể chứa các quán ăn, quán cà phê và địa điểm vui chơi cụ thể, gồm tên, vị trí và các thuộc tính được người đóng góp bổ sung. Ví dụ:

- `amenity=restaurant`, `amenity=cafe`, `amenity=fast_food` cho cơ sở ăn uống.
- `amenity=cinema`, `amenity=theatre` cho một số hoạt động giải trí.
- `tourism=museum`, `tourism=attraction` cho điểm tham quan.
- `leisure=park` và các giá trị `leisure` khác cho địa điểm giải trí, thể thao.

Một địa điểm có trong OSM không có nghĩa mọi kiểu bản đồ đều tự động hiển thị tên hoặc đánh dấu địa điểm đó. Cần phân biệt dữ liệu OSM gốc, dữ liệu Stopra đã nhập và lớp hiển thị bản đồ.

Trong repo hiện tại, `script/seed_osm_places.py` đã nhập các nhóm ăn uống và vui chơi vào bảng `places`. Tuy nhiên, một số loại được gộp: `fast_food` và `food_court` thành `restaurant`; `museum`, `gallery` và `attraction` thành `landmark`. Schema hiện chưa lưu các thuộc tính như loại món ăn, giờ mở cửa hoặc dữ liệu giá tham khảo.

Giới hạn cần đánh giá là độ phủ, độ mới, mức chi tiết của dữ liệu và khả năng xếp hạng theo sở thích. Việc một địa điểm không xuất hiện trên bản đồ hiện tại chưa đủ để kết luận OSM không có địa điểm đó. Muốn xác định nguyên nhân cần kiểm tra lần lượt dữ liệu gốc, dữ liệu đã seed, truy vấn và lớp hiển thị.

Nguồn địa điểm hiện tại gồm OSM và Overture Places, được gom trong PostGIS; PostGIS là nơi lưu và tra cứu. Dữ liệu Overture được lọc và liên kết về địa điểm chuẩn, có lưu ID và metadata nguồn. Nội dung du lịch chuyên sâu vẫn cần được chuyên viên kiểm tra. Không thu thập hàng loạt Google Maps vào CSDL riêng theo điều khoản tiêu chuẩn đã kiểm tra ngày 2026-11-27; xem [chi tiết nguồn dữ liệu và Google Maps](./PLACE_DATA.md). Các lựa chọn như OR-Tools, công cụ tìm kiếm riêng hoặc dịch vụ POI thương mại khác vẫn là đề xuất kỹ thuật, chưa phải quyết định đã chốt.

## Các ràng buộc giữ nguyên

- LLM chỉ xử lý ngôn ngữ và ý định; tọa độ lấy từ GPS, pin do người dùng chọn hoặc dữ liệu địa điểm đã xác thực.
- Khoảng cách và thời gian di chuyển do OSRM tính; Haversine là chế độ dự phòng được ghi nhãn ước lượng.
- Chọn rõ phương tiện di chuyển trước khi cam kết chất lượng tuyến; graph `driving` hiện tại không tự trở thành graph đi bộ hoặc xe đạp khi đổi nhãn giao diện.
- Giữ triển khai gọn bằng Docker Compose, EC2, CloudFormation và Cloudflare/Nginx.
- OSM/Overture seeding và OSRM preprocessing tiếp tục là tác vụ batch offline.

## Nguồn tham khảo

- [OSM: nhà hàng](https://wiki.openstreetmap.org/wiki/Tag:amenity%3Drestaurant).
- [OSM: địa điểm du lịch](https://wiki.openstreetmap.org/wiki/Key:tourism).
- [OSM: địa điểm giải trí, thể thao](https://wiki.openstreetmap.org/wiki/Key:leisure).
- [OSM: giờ mở cửa](https://wiki.openstreetmap.org/wiki/Key:opening_hours).
- [Google Maps URLs và giới hạn điểm trung gian](https://developers.google.com/maps/documentation/urls/get-started).
- [W3C: Geolocation](https://www.w3.org/TR/geolocation/).

Các lựa chọn kỹ thuật và giới hạn dịch vụ bên ngoài cần được kiểm tra lại tại thời điểm thiết kế hoặc triển khai.
