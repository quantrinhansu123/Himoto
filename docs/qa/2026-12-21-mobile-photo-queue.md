# Bàn giao tải ảnh hồ sơ và gửi Telegram

Bản cập nhật trong ứng dụng dành cho iOS và Android chạy runtime 1.0.13. Vào **Tài khoản → Kiểm tra bản cập nhật mới → Cập nhật**. Chờ app mở lại rồi kiểm tra mã cập nhật. Không gỡ app hay xóa dữ liệu trên máy còn bản nháp.

## Hành vi cần kiểm tra

- Ảnh mới trong bản nháp đã lưu trên máy được tải theo nhóm. App bắt đầu với 2 ảnh, tự điều chỉnh từ 1 đến 3 ảnh. Kho riêng nhận ảnh qua URL ký trong 10 phút nếu máy chủ bật CloudFly. Máy chủ kiểm tra nội dung, mã ảnh, người lưu và phiên bản trước khi xác nhận từng nhóm. Đường API cũ vẫn hoạt động khi kho không hỗ trợ tải trực tiếp và khi người dùng đồng ý thay ảnh.
- Một ảnh lỗi có thể chờ tải lại trong khi app tiếp tục lưu các ảnh khác. Khi kết quả ghi chưa rõ, app đối chiếu phiếu trước khi tiếp tục. Trong màn hình tải, app thử lại sau 2, 5, 12 giây và khi kết nối trở lại. Nếu đóng app, mở lại bản nháp trên cùng máy và cùng tài khoản. Không tạo hợp đồng mới để thay thế.
- Sau khi phát hành hợp đồng và bấm gửi Telegram, thông báo đã xếp gửi xác nhận máy chủ đã nhận yêu cầu. Trạng thái đã gửi xác nhận Telegram trả kết quả. Tin tổng kết được tính riêng. Danh sách chờ hiển thị các lượt gửi không tiến triển quá 2 phút, trừ lượt đang chờ lịch thử lại. Lỗi đọc nguồn được thử lại tối đa 2 lần ở cùng vị trí. Nếu mất phản hồi sau khi chuyển tin đi, kiểm tra nhóm theo mã hợp đồng trước khi quyết định gửi tiếp.
- Không cần thay đổi lược đồ Supabase. Để tạm dừng tải trực tiếp, đặt `HIMOTO_DIRECT_PHOTOS=0` trong môi trường máy chủ và triển khai lại. App vẫn tải qua API. Bản OTA trước có nhóm `fbfa948e-d609-44e0-8916-3a4346891406`.

## Nghiệm thu sau khi đăng nhập

Dùng tài khoản và nhóm Telegram dành cho kiểm thử, ảnh mẫu không chứa giấy tờ thật. Ghi mã cập nhật, thiết bị, mạng, số ảnh, dung lượng và thời gian từng bước. Không ghi token hoặc URL đã ký.

| Tình huống | Điều kiện đạt |
| --- | --- |
| 1, 10, 17 và 30 ảnh trên iPhone và Android, Wi-Fi và 4G | Đếm đủ ảnh, đúng vị trí, đọc rõ chi tiết, app và web hiển thị giống nhau. Đo riêng thời gian chuẩn bị và thời gian từ lưu tới xác nhận đủ ảnh. |
| Ngắt mạng sau vài ảnh, mở lại mạng | Tiếp tục khi có kết nối. Mỗi vị trí chỉ có một ảnh, không tạo thêm hợp đồng. |
| Thoát app giữa lần lưu rồi mở bản nháp cũ | Khôi phục bản nháp, đối chiếu các phiếu đã lưu và tiếp tục phần thiếu. |
| Sửa cùng ô trên web trong lúc đang tải | App yêu cầu rà soát, không tự thay ảnh. |
| Gửi 17 ảnh sang nhóm thử nghiệm | Đủ 17 tệp và một tin tổng kết đúng nhóm. Kiểm tra tiến độ, số tin, thời điểm nhận và danh sách chờ. |

## Kiểm thử tự động

`node scripts/check-mobile-photo-queue.cjs` mô phỏng 10 tình huống. Với 17 ảnh thành công, mô phỏng đếm 6 lần xác nhận nhóm và 318 thao tác lưu trữ nhật ký. Đường dự phòng dùng 1.326 thao tác. Bản trước dùng 47.192 thao tác ở bước đặt chỗ và xác nhận từng ảnh. Các số liệu này không đo thời gian mạng, xử lý ảnh gốc hay tốc độ thiết bị.

`node scripts/check-mobile-telegram-api.cjs` kiểm tra phản hồi xếp gửi và điều kiện gọi tiến trình nền. Các bài kiểm thử SQL dùng PGlite cô lập với đường dẫn gói đã cài.

```sh
node scripts/check-mobile-contract-photos.cjs --pglite-path <pglite>
node scripts/check-mobile-record-video.cjs --history --pglite-path <pglite>
node scripts/check-contract-telegram-queue.cjs --pglite-path <pglite>
```

Các bài kiểm thử này không xác nhận dữ liệu của hồ sơ thật, khả năng ghi kho production hoặc tốc độ gửi Telegram thật.
