# Luồng đề xuất địa điểm đi chơi

**Quyết định đã chốt ngày 27/11/2026 — Option 3.** Một model Claude Haiku diễn giải nhu cầu người dùng. Stopra chọn địa điểm từ kho dữ liệu hiện có và ghi nhận những nhu cầu chưa được đáp ứng để bổ sung sau.

## Khi người dùng hỏi

1. **Hiểu nhu cầu.** Người dùng có thể nói chung chung như “Tìm một nơi thú vị để đi chơi” hoặc yêu cầu nhiều hoạt động như “Ngắm bờ hồ rồi đi ăn gần đó”. Haiku nhận diện hoạt động, sở thích và các điều kiện đã nêu. Trong ví dụ thứ hai, quán ăn cần ở gần điểm ngắm hồ.
2. **Tìm và xếp hạng.** Stopra tìm trong kho địa điểm của mình. Mức độ phù hợp dựa trên trải nghiệm người dùng muốn, thông tin về chất lượng địa điểm, chi phí và thời gian di chuyển, tùy dữ liệu hiện có.
3. **Trả kết quả.** Nếu có địa điểm phù hợp, Stopra hiển thị gợi ý và lý do chọn. Thông tin chưa xác minh, như giá hoặc giờ mở cửa, được ghi rõ. Nếu chưa có kết quả phù hợp, Stopra báo ngay và ghi nhận nhu cầu ở dạng tóm tắt, chỉ giữ các tiêu chí cần để bổ sung dữ liệu.

## Bổ sung dữ liệu sau

Theo định kỳ, Stopra xem lại các nhu cầu chưa được đáp ứng, tìm địa điểm hoặc thông tin còn thiếu từ nguồn phù hợp và đưa vào danh sách chờ duyệt. Sau khi được xác minh và duyệt, dữ liệu được bổ sung vào kho địa điểm để phục vụ các yêu cầu sau.

## Tìm kiếm theo tên và tag trong PostGIS

Giai đoạn đầu dùng taxonomy trong `place_sources.properties` để gắn tag phân loại cho địa điểm chuẩn. Stopra có thể tìm được quán theo tag `sushi` khi tên quán không chứa từ đó. Kết quả tìm kiếm được xếp theo độ khớp tên và tag. Với truy vấn đích danh, kết quả khớp tên hoặc địa chỉ chính xác được ưu tiên. Tag phân loại chỉ cung cấp thông tin về loại địa điểm. Giá, giờ mở cửa, đánh giá và trải nghiệm cụ thể cần dữ liệu riêng có nguồn kiểm chứng. [TASK-13](../tasks/TASK-13-place-taxonomy-tags-and-search-ranking.md)
