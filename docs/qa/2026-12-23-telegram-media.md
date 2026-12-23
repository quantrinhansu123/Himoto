# Bản gửi Telegram của hợp đồng trên web và app

Máy chủ xử lý bản gửi. Không cần cập nhật ứng dụng hay thay đổi bảng dữ liệu. Tệp gốc vẫn dùng để xem lại hồ sơ.

## Phạm vi

- Ảnh xe ở các ô thuê, bàn giao, trả và đổi xe trên 70 KiB được thử nén JPEG chất lượng 63, cạnh dài tối đa 960 px. Giữ JPEG cũ nếu bản mới lớn hơn. Ảnh biển số, giấy tờ, hợp đồng ký, bill và các ô chưa nhận diện giữ cách xử lý trước đây. Tách khóa lưu `file_id` của ảnh xe để không dùng bản giảm nét cho giấy tờ.
- Sau khi lưu xong video hợp đồng trên CloudFly, máy chủ có thể tạo bản MP4 H.264 tối đa 854 × 480 hoặc 480 × 854, tối đa 30 khung hình/giây, mục tiêu 720 kb/s. Nếu có tiếng, bản gửi dùng AAC mono 64 kb/s. Chỉ xử lý video trên 1 MiB và từ 950 kb/s. Kiểm tra độ lệch thời lượng tối đa 0,15 giây và giữ trạng thái có hoặc không có âm thanh.
- Chỉ dùng bản nhỏ hơn ít nhất 15% và tối đa 12 MiB. Ưu tiên `file_id` đã xác nhận. Nếu không có bản phù hợp lúc gửi, hệ thống gửi theo đường cũ. Video cũ không được chuyển đổi hàng loạt.
- Bản tạm nằm riêng ở `himoto/telegram-video/480-v1/`, gắn với phiên bản gốc, chỉ cấp URL ký trong 5 phút. Ngừng cấp URL trước khi tệp đủ 24 giờ. Tác vụ nền tiếp theo dọn tối đa 20 bản quá hạn mỗi lượt. Nếu không có lượt mới hoặc kho từ chối liệt kê, tệp có thể tồn tại lâu hơn 24 giờ.

## Kiểm tra và vận hành

- Chạy `node scripts/check-telegram-photo-preparation.cjs`, `node scripts/check-telegram-media-cache.cjs` và `node scripts/check-telegram-video-copy.cjs` với FFmpeg và FFprobe có trong PATH. Trên Linux x64 chạy `npm run prebuild` trước để chuẩn bị bộ nén. Trên Windows và macOS dùng FFmpeg cục bộ.
- Hai JPEG giả lập giảm lần lượt từ 539.238 xuống 188.235 byte và từ 203.224 xuống 182.841 byte so với cách gửi cũ. Hai video mẫu 10 giây giảm khoảng 58–60%. Đây là số đo dung lượng trên tệp giả lập. Chưa đo mức tăng tốc thực tế.
- Theo dõi các mục `media_received` trong `delivery_review`. Với video qua URL, so sánh `url_bytes` với `source_bytes` và kiểm tra `compact_video`. Với ảnh tải lên, dùng `upload_bytes`. Tách trường hợp dùng lại `file_id`, Telegram giới hạn 429 và thời gian chờ gửi lại khi so sánh tốc độ.
- Đặt `HIMOTO_TELEGRAM_VIDEO_COPY=0` và triển khai lại để tắt tạo và tra cứu bản video tạm. Các tin đã gửi và các `file_id` đã được Telegram xác nhận vẫn giữ nguyên.
