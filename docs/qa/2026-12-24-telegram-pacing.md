# Gửi Telegram và chốt ca ngày 24/12/2026

Web và app dùng chung máy chủ. Bản này không đổi quyền thao tác, cách tính số dư, ảnh gốc hoặc định dạng tin tổng kết.

## Cài đặt và quay lại

1. Chạy riêng `docs/sql/2026-12-24-ownership-bank-lookup.sql` ngoài giao dịch. Kiểm tra chỉ mục `idx_transactions_approved_bank_created` đã sẵn sàng và hợp lệ. Câu truy vấn trong `ownership-report.ts` vẫn giữ nguyên.
2. Chạy `docs/sql/2026-12-24-telegram-pacing.sql` bằng tài khoản sở hữu bảng. Chỉ tiến trình gửi phía máy chủ dùng hàm giữ chỗ. Các tài khoản chi nhánh không có quyền gọi hàm.
3. Phát hành máy chủ sau khi đã có cả hai thay đổi SQL. Nếu cần, quay lại bản ứng dụng trước và giữ các cột mới. Không xoá hàng đợi hoặc mã tin đã nhận. Đợi hết hạn chờ đã ghi nhận trước khi xử lý lại bất kỳ lượt gửi nào.

Đặt `HIMOTO_ADAPTIVE_ALBUMS=0` để dùng cách chia cũ hoặc `HIMOTO_TELEGRAM_PACING=0` để tắt giữ chỗ theo nhóm rồi triển khai lại máy chủ. Việc chờ lệnh 429 từ Telegram vẫn hoạt động độc lập.

## Cách gửi

- Bắt đầu với tối đa 5 ảnh. Nếu lần trước mất tối đa 8 giây và tải lên tối đa 1,5 MiB, thử tối đa 7 ảnh nhẹ. Nếu mất từ 12 giây, giảm còn tối đa 4. Các đợt đã có đủ mã tệp Telegram vẫn dùng tối đa 10 ảnh. Giới hạn cứng là 8 MiB mỗi album tải lên. Video đi riêng.
- Chuẩn bị trước một nhóm ảnh, gửi tuần tự và lưu từng lần xác nhận. Ảnh kiểm kê giữ kích thước gốc. Ảnh toàn cảnh xe và cửa dùng bản nhỏ hơn khi có lợi. Giữ cách xử lý cũ cho chứng từ, tiền mặt và các loại ảnh chưa nhận diện.
- Trước mỗi yêu cầu, tính từng ảnh, video hoặc tin chữ vào hạn mức 20 tin trong 60 giây theo nhóm, kể cả khi gửi vào các chủ đề khác nhau. Giữ chỗ trước khi gửi nên một yêu cầu thất bại có thể chiếm chỗ tối đa 60 giây. Khi Telegram yêu cầu chờ lâu hơn thì giữ đúng thời gian đó. Lượt không rõ kết quả vẫn phải đối chiếu thủ công.

## Kiểm tra sau phát hành

- Hợp đồng dùng `management_contract_notifications.delivery_review`. Xem từng lượt cuối theo giao dịch và nơi nhận, bỏ các bản đã thu hồi. Số mã tin phải bằng số tệp cộng một tin tổng kết.
- Báo cáo dùng `management_report_deliveries.delivery_review`. So sánh `media_ids` với `attachments`, đối chiếu thêm `text_sent` và `message_id`. Các bước mới chỉ ghi chỉ số vận hành, không ghi nội dung tin, ảnh hay URL.
- Phân biệt `GROUP_PACING` (chủ động chờ) với `TELEGRAM_429` (Telegram yêu cầu chờ). So sánh trung vị và phân vị 90 theo số tệp, riêng nhóm dưới 20 và từ 20 tệp. Tính cả thời gian chờ khi đánh giá trải nghiệm.
- Tách thời gian chốt ca Thuê sở hữu trước `delivery_target.started_at` và thời gian thực gửi sau mốc này. Thời gian tạo hàng đợi dùng đồng hồ bắt đầu giao dịch PostgreSQL. Không dùng kết quả giả lập để kết luận mức tăng tốc thực tế.

## Kiểm thử độc lập

Chạy từng lệnh trong thư mục dự án. Thay `<pglite>` bằng đường dẫn tới gói PGlite cục bộ.

```text
node scripts/check-ownership-bank-lookup.cjs --pglite-path <pglite>
node scripts/check-contract-telegram-queue.cjs --pglite-path <pglite>
node scripts/check-report-telegram-media.cjs --pglite-path <pglite>
node scripts/check-mobile-shift-reports.cjs --pglite-path <pglite>
node scripts/check-telegram-photo-preparation.cjs
node scripts/check-telegram-delivery.cjs
node scripts/check-telegram-media-cache.cjs
node scripts/check-telegram-video-copy.cjs
node scripts/check-mobile-telegram-api.cjs
node scripts/check-contract-telegram-timeouts.cjs
node scripts/check-telegram-retraction-api.cjs
```
