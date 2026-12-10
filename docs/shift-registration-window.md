# Cửa sổ đăng ký ca và xác nhận điều chỉnh

## Quy tắc

- Tuần bắt đầu thứ Hai, kết thúc Chủ nhật, múi giờ `Asia/Ho_Chi_Minh`.
- Tuần W tự mở từ **thứ Sáu 00:00 tuần trước** (W − 3 ngày), tự khóa lúc **thứ Hai 00:00 đầu tuần W**, không bao gồm thời điểm đóng. Ví dụ tuần 07–13/12/2026 mở 04/12 00:00, khóa 07/12 00:00.
- Không cấu hình tuần = `auto`. Server tính từ đồng hồ PostgreSQL, không cần cron, không phụ thuộc đồng hồ điện thoại hoặc timezone session database.
- HCNS toàn hệ thống/admin chọn `open`, `locked` hoặc trở về `auto`; bắt buộc lý do. Trạng thái ghi vào bảng states và mỗi lần đổi được thêm vào audit, không DELETE.
- HCNS chi nhánh chỉ cấp/thu hồi xác nhận và sửa nhân viên trong cơ sở quản lý. Vì trạng thái tuần áp dụng toàn hệ thống, HCNS chi nhánh không được mở/khóa tuần toàn hệ thống.
- Nhân viên không được tự sửa khi khóa, kể cả đã có grant. Khi mở, vẫn không sửa ngày quá khứ, không chọn nhân viên/cơ sở khác.
- Khi khóa, thao tác HCNS phải có grant cùng nhân viên, cơ sở, tuần và ngày (nếu grant giới hạn ngày). API từ chối nếu thiếu, hết hạn, đã dùng hoặc đã thu hồi.
- Grant mặc định 24 giờ, dùng **một lần cho một ô ca**; grant không giới hạn ngày cũng chỉ dùng một lần. Muốn sửa nhiều ngày cần nhiều grant.
- HCNS nhập tên quản lý xác nhận, group/kênh vận hành và nội dung/ghi chú. Đây là ghi nhận thủ công, **không tích hợp đọc/xác minh tin nhắn**.
- Grant lưu người cấp, thời gian cấp/hạn dùng, người/ngày/revision sử dụng hoặc người/thời điểm thu hồi. Thông tin xác nhận bất biến sau cấp; nhập sai thì thu hồi và tạo mới.
- Thao tác sửa ca vẫn có revision chống ghi đè và lịch sử ca; sử dụng grant và lưu ca cùng transaction. Advisory lock chung cho mọi save và exclusive cho override tuần; row lock chống dùng trùng/thu hồi grant đồng thời.

## Cài đặt

Chạy có chủ đích trên database được cấu hình, trước khi deploy code mới:

```powershell
node scripts/apply-shift-registration-migration.cjs --apply
```

Script áp dụng tuần tự SQL ca, khóa tuần cũ, rồi `docs/sql/2026-12-01-shift-registration-window.sql`. Không có thao tác database nào được tự chạy khi khởi động ứng dụng.

Migration giữ khóa cũ, khóa rõ ràng toàn bộ tuần trước tuần hiện tại tại thời điểm migration, không mở lịch sử và không sửa ca đã đăng ký. Giữ bảng lock cũ làm dữ liệu nguồn lịch sử; runtime mới đọc bảng states. Migration có thể chạy lại; không ghi đè override đã có. Không rollback về runtime cũ vì runtime cũ không hiểu trạng thái/grant mới.

## API web và mobile

`PATCH /api/auth/duty-roster/registrations` hoặc `/api/mobile/v1/duty-roster/registrations`:

- Override: `{ week: "2026-12-07", mode: "auto" | "open" | "locked", reason: "..." }`.
- Ghi nhận: `{ action: "grant", staff_id: 123, week: "2026-12-07", work_date: "2026-12-08", confirmed_by: "...", channel: "...", note: "..." }`. Bỏ `work_date` để giới hạn tuần, không giới hạn ngày.
- Thu hồi: `{ action: "revoke", id: "123" }`.

GET bảng trả thêm `week_states`, `locked_weeks` là trạng thái **hiệu lực**, và `grants` cho người quản lý (không trả nội dung xác nhận cho nhân viên thường). Các payload PUT ca không thay đổi. Client cũ gửi `{ locked: boolean }` sẽ bị từ chối; cần cập nhật mobile cùng bản server.

## Kiểm chứng trước triển khai

Theo yêu cầu không chạy test hoặc migration thật trong lần triển khai mã này. Cần kiểm thử có chủ đích sau khi được phép:

- Trước thứ Sáu 00:00, đúng thứ Sáu 00:00, cuối ngày Chủ nhật và đúng thứ Hai 00:00; tuần giao năm/tháng, session timezone không phải Việt Nam.
- Mở/khóa/trở về auto có lý do và audit; khóa cũ/lịch sử còn nguyên sau migration chạy lại.
- PUT web/mobile/self từ chối khi khóa; grant đủ thông tin, hết hạn, đã dùng, thu hồi, sai ngày/tuần/cơ sở, nhân viên chuyển cơ sở.
- HCNS chi nhánh không cấp/thu hồi/sửa ngoài scope; nhân viên không được gọi PATCH hoặc tự dùng grant.
- Concurrent override/save, hai save dùng một grant, revoke/save; lỗi revision phải rollback và không tiêu hao grant.
- UI web/mobile hiển thị trạng thái, yêu cầu đủ xác nhận, xem trạng thái grant, thu hồi và tải lại khi ca thay đổi.

## Kiểm chứng tĩnh đã thực hiện

- Web và mobile: `npm run typecheck -- --incremental false` thành công.
- ESLint các file web/mobile thay đổi thành công; `git diff --check` không có lỗi whitespace.
- Lint toàn mobile còn 5 lỗi `import/no-unresolved` tại các file không thuộc thay đổi: `attendance-capture.ts` (`expo-location`), `biometric-lock.ts` (`expo-local-authentication`), `offline-background.ts` (`expo-task-manager`, `expo-background-task`), `offline-native.ts` (`expo-sqlite`).
- ESLint web không có cấu hình áp dụng cho `shared/*.ts`; các file shared đã được kiểm tra qua TypeScript web/mobile.
- Không chạy test, build, migration hoặc thao tác production.

## Điểm cần xác nhận khi phát hành

- Phát hành mobile mới đồng bộ server do payload override thay đổi; không duy trì fallback boolean thiếu lý do/audit.
- Đang chọn grant dùng một lần cho một ô; cần xác nhận nghiệp vụ nếu muốn một xác nhận được dùng cho nhiều ngày (hiện phải cấp riêng).
- Quyền mở/khóa là toàn hệ thống vì tuần không có scope cơ sở; nếu cần mở riêng một chi nhánh phải thiết kế state theo cơ sở, không nới quyền hiện tại.

## Cập nhật 2026-12-10: yêu cầu đổi ca thay cho xác nhận thủ công

- Cửa sổ mở/khóa tuần không đổi (mở thứ Sáu 00:00, khóa thứ Hai 00:00, HCNS có thể ghi đè).
- Tuần khóa: nhân viên **không** sửa trực tiếp mà gửi **yêu cầu đổi ca** (ngày, ca mới, lý do) qua web/mobile. Mỗi ô ca chỉ có một yêu cầu đang chờ.
- **Trưởng phòng giao dịch** (`branch_manager`, có `hr.write`, gắn cơ sở) duyệt/từ chối yêu cầu của nhân viên cơ sở mình. **HCNS** (và admin) duyệt mọi cơ sở trong phạm vi quyền hiện có; HCNS chi nhánh chỉ trong cơ sở mình.
- Không tự duyệt: người gửi hoặc chính nhân viên đó không duyệt được yêu cầu của mình. Từ chối bắt buộc có lý do.
- Duyệt = ghi ca trong cùng transaction, có revision và lịch sử ca (`staff_shift_registration_history`) với người duyệt; nếu ca hiện tại đã khác lúc gửi thì 409, cần từ chối và gửi lại. Nhân viên nhận thông báo ca như khi HCNS sửa.
- HCNS vẫn **sửa thẳng** ô ca khi tuần khóa, không cần grant. Cơ chế grant cũ còn ở API (tương thích) nhưng UI web/mobile không còn dùng.
- API: `/api/auth/attendance/shift-change-requests` và `/api/mobile/v1/attendance/shift-change-requests` (GET danh sách, POST tạo, PATCH `{id, decision: approve|reject|cancel, note}`).
- Migration mới: `docs/sql/2026-12-10-shift-change-requests.sql` (đã thêm vào `apply-shift-registration-migration.cjs`). Chưa chạy migration hay test trên database.
