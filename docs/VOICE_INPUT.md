# Nhập giọng nói trong MVP và bản Android

**Quyết định ngày 28/11/2026.** Stopra dùng ElevenLabs Scribe v2 để nhận dạng tiếng Việt. PWA ưu tiên trả gợi ý lộ trình và có thể đọc xác nhận câu vừa nhận dạng tối đa một lần bằng giọng Việt trên thiết bị. Giao diện luôn hiển thị câu đã nhận dạng khi STT thành công.

## Luồng khi triển khai trên EC2

- **Nhận dạng (STT).** PWA gửi bản ghi qua `POST /api/v1/voice/transcribe` đến FastAPI. FastAPI gửi bản ghi cho Scribe v2 trên ElevenLabs rồi trả transcript về PWA.
- **Gợi ý lộ trình.** Ngay khi nhận transcript, PWA hiển thị văn bản và gửi câu cho luồng lập lộ trình. Kết quả xuất hiện ngay khi sẵn sàng, kể cả khi câu xác nhận đang phát.
- **Đọc xác nhận (TTS).** Với transcript “Chỉ đường đến Chợ Bến Thành.”, PWA gọi `speechSynthesis.speak()` tối đa một lần nếu giọng Việt trên thiết bị đã sẵn sàng. Bộ máy đọc tổng hợp và phát tiếng ngay trên máy. Bước này không gọi API TTS và không nhận file audio từ EC2.

## Kiểm tra giọng đọc mà không làm gián đoạn gợi ý

- Kiểm tra giọng từ lúc giao diện sẵn sàng bằng `speechSynthesis.getVoices()` và cập nhật khi có `voiceschanged`. Chỉ chọn giọng `vi` hoặc `vi-VN` có `localService: true`. Yêu cầu gợi ý lộ trình không chờ danh sách giọng hay kết quả phát. [Đặc tả Web Speech API](https://webaudio.github.io/web-speech-api/#speechsynthesis)
- Nếu chưa có giọng phù hợp lúc transcript về, bỏ qua đọc xác nhận cho lượt đó. Giọng xuất hiện muộn chỉ được dùng cho lượt sau. Khi trình duyệt chặn phát hoặc tổng hợp lỗi, tiếp tục hiển thị transcript và gợi ý. MVP phát tối đa một lần, không có nút phát lại hay yêu cầu người dùng chọn hoặc cài giọng.
- Kiểm tra PWA trên HTTPS với Safari trên iOS và Chrome trên Android. Thử lúc có giọng Việt, lúc danh sách giọng tải muộn và lúc không phát được. Xác nhận gợi ý vẫn xuất hiện độc lập với phần đọc.

## Định hướng bản Android trên CH Play

- **React Native app shell.** Chứa giao diện Stopra hiện có, tiếp nhận GPS và dữ liệu ghi âm từ thiết bị, đồng thời xin và quản lý quyền vị trí, micro ở cấp hệ điều hành.
- **Frontend React hiện tại.** Hooks nhận dữ liệu và trạng thái quyền qua cầu nối với app shell. Hooks đưa tọa độ và dữ liệu giọng nói vào các luồng nhận dạng, gợi ý và bản đồ hiện có. Khi mở Stopra trực tiếp trong trình duyệt, frontend tiếp tục lấy dữ liệu qua Web API.
- Hợp đồng dữ liệu qua cầu nối và cách nhúng frontend sẽ được xác định khi triển khai bản Android.

## Trạng thái triển khai

PWA đã chuyển phần đọc xác nhận sang Web Speech API theo [TASK-15](../tasks/TASK-15-browser-local-vietnamese-tts.md): kiểm tra sẵn giọng tiếng Việt trên thiết bị (`vi` hoặc `vi-VN` có `localService: true`) qua `speechSynthesis.getVoices()` và `voiceschanged`, đọc tối đa một lần độc lập với yêu cầu gợi ý lộ trình, và đã gỡ luồng gọi `/api/v1/voice/tts` cùng cơ chế phát MP3 khỏi frontend. Bộ kiểm thử tự động (`typecheck`, `vitest`, `build`) đã bao phủ chọn giọng, tải giọng muộn, lỗi phát, hủy lượt và không gọi endpoint TTS. Kiểm tra thủ công trên thiết bị thật qua HTTPS (Safari trên iOS và Chrome trên Android) chưa được thực hiện trong môi trường phát triển cục bộ và cần ghi nhận khi triển khai lên môi trường HTTPS. Endpoint `/api/v1/voice/tts` phía backend và cấu hình ElevenLabs giữ nguyên ngoài phạm vi TASK-15.
