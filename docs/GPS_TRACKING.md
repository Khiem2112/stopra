# GPS khi Stopra đang hiển thị

Thiết kế được nghiên cứu và triển khai ngày 2026-11-27 theo yêu cầu người dùng.

## Cơ sở kỹ thuật

Geolocation cần secure context và quyền vị trí. Quyền ở trình duyệt không bảo đảm dịch vụ định vị của hệ điều hành đã bật. `watchPosition` báo thay đổi vị trí, không phải đồng hồ cập nhật cố định. `enableHighAccuracy` chỉ là gợi ý, có thể tốn pin hơn và không bảo đảm sai số nhỏ. `timeout` không bao gồm thời gian chờ người dùng cấp quyền. Xem [W3C Recommendation ngày 2026-03-24](https://www.w3.org/TR/2026/REC-geolocation-20260324/) và [MDN watchPosition](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition).

W3C quy định cập nhật cho document đang hoạt động và hiển thị. Trình duyệt còn có thể freeze hoặc discard trang nền, dừng cả timer và callback; không dùng service worker, setInterval hoặc PWA installation để hứa GPS khi khóa màn hình. Xem [Chrome Page Lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api).

## Giải pháp đã chọn

- Mở rộng `useGeolocation`, không dùng thêm MapLibre GeolocateControl vì control đó sẽ sở hữu watcher khác.
- Tách `position` một lần để chọn điểm đầu khỏi `trackedPosition` chỉ phục vụ marker. Việc di chuyển không sửa form, điểm ghim, kế hoạch hoặc phát sinh request mạng.
- Chỉ tạo watcher khi người dùng bật và document hiển thị. Cấu hình high accuracy, timeout 10 giây và cache tối đa 5 giây là lựa chọn kỹ thuật cho foreground, không phải SLA của thiết bị.
- Dừng watcher ngay khi visibility hidden, pagehide, freeze, tắt hoặc unmount. Dùng generation để callback của watcher cũ không cập nhật sau khi dừng. pageshow/resume chỉ khởi động lại khi người dùng vẫn bật chế độ.
- Giữ timestamp và accuracy của fix. Sai số trên 100 m được cảnh báo; quá 30 giây hoặc chưa có fix sau resume/lỗi được đánh dấu cũ. Hai ngưỡng này là quy tắc hiển thị của Stopra. Một người đứng yên có thể không nhận callback mới; nhãn cũ chỉ mô tả tuổi dữ liệu, không kết luận người đó đã di chuyển hoặc thiết bị mất GPS.
- Từ chối quyền dừng chế độ, cho bật lại chủ động. Timeout/mất tín hiệu giữ fix cuối và cảnh báo; bản đồ cùng kế hoạch vẫn dùng được. Không nhận tọa độ ngoài WGS84, NaN, accuracy âm hoặc timestamp sai.
- Nút về GPS chỉ dịch tâm một lần. Callback GPS không gọi flyTo/easeTo, nên pan/zoom không bị giành lại.
- `getCurrentPosition` không có API hủy. Khi clear/unmount/yêu cầu mới, vô hiệu callback và resolve promise cũ thành null để không thực hiện thao tác chọn điểm đến muộn.

## Kiểm chứng

Vitest dùng stub Geolocation để kiểm tra StrictMode, watcher duy nhất, dừng/bật lại, hidden/visible, pagehide/pageshow, callback cũ, permission, timeout, dữ liệu cũ/sai số lớn, tọa độ sai và GPS một lần. Kiểm tra stub không thay thế thử nghiệm GPS thật trên thiết bị.

Python Playwright headless tại `localhost:5173` cũng đã kiểm tra giao diện mobile, một watcher, cập nhật accuracy, nút về GPS, dừng watcher, prompt không đổi và không có POST từ live GPS. Không ghi nhận lỗi JavaScript/console. Panel điều khiển giới hạn chiều cao và cuộn riêng trên mobile để còn vùng bản đồ thao tác được. Chạy `script/qa/test_local_webapp.py --scenario gps` để kiểm tra lại. Kết quả nằm trong `data/testing/webapp/`.

Trên HTTPS bằng điện thoại, kiểm tra cấp/từ chối quyền, bật/tắt nhiều lần, đi bộ đổi vị trí, đổi tab, khóa màn hình và mở lại, bật/tắt dịch vụ vị trí hệ điều hành, pan/zoom rồi bấm về GPS. Khi tab bị discard hoặc trang tải lại, yêu cầu người dùng bật lại, không tự khôi phục theo dõi từ localStorage.

Phạm vi không gồm lưu vệt, chia sẻ vị trí trực tiếp, nhận biết đến điểm, tự tính lại tuyến hoặc ứng dụng native.
