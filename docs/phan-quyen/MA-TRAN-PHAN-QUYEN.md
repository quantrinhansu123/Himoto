# Ma trận phân quyền Himoto (Phòng ban → Chức vụ → Phân hệ → Xem | Sửa | Xóa)

> Tệp này được sinh bằng `node scripts/generate-permission-matrix-doc.cjs`. Không sửa tay.

## 1. Cách hoạt động

- **Mặc định = quyền hiện hành.** Mỗi tài khoản vẫn giữ quyền cấp tại *Tài khoản & Phân quyền*. Ma trận rỗng không đổi quyền của ai.
- **Ma trận theo chức vụ** (màn hình *Tài khoản & Phân quyền* → *Ma trận phân quyền theo chức vụ*, chỉ Admin toàn hệ thống): mỗi ô Xem/Sửa/Xóa có 3 trạng thái: *Mặc định hiện hành*, *Cho phép* (bổ sung), *Chặn* (thu hồi). **Chặn luôn thắng Cho phép.**
- Quyền hiệu lực = quyền hiện hành ∪ Cho phép(chức vụ) − Chặn(chức vụ). Tính lại ở **mỗi yêu cầu** web và mobile (cùng một hàm), nên đổi có hiệu lực ngay yêu cầu kế tiếp.
- Chức vụ lấy từ hồ sơ nhân sự đang làm việc (`staff_profiles.position`, nhiều chức vụ thì áp tất cả).
- **Phạm vi cơ sở không đổi qua ma trận**: do tài khoản (cơ sở / toàn hệ thống) và RLS cơ sở dữ liệu quyết định. Ma trận chỉ bật/tắt thao tác.
- **Chống leo thang quyền**: không bao giờ cấp qua ma trận `accounts.manage`, `contracts.settle`, `shift_registration.manage_all` (chặn ở UI, API, CSDL và lúc tính quyền); `contracts.delete` chỉ có hiệu lực với vai trò Kế toán. Admin và Quản lý thuê sở hữu không bị ma trận ảnh hưởng. Chỉ Admin toàn hệ thống đọc/ghi ma trận; mỗi thay đổi ghi vào `permission_matrix_audit`.

## 2. Phòng ban và chức vụ

| Phòng ban | Chức vụ (mã) |
|---|---|
| Hành chính nhân sự | HCNS (`HCNS`) |
| Quản lý công nợ | QLCN (`QLCN`) |
| Kế toán | Kế toán (`KT`) |
| BPSC | BPSC (`BPSC`) |
| Telesales | TLS (`TLS`) |
| Kinh doanh trụ sở | Trưởng phòng KD (`TPKD`), Quản lý PTKD (`QL PTKD`), Nhân viên KD (`NVKD`) |
| Điều hành | QTPGD (`QTPGD`) |
| Cơ sở | Quản lý cơ sở (`Quản lý cơ sở`), Leader (`Leader`), Thu ngân (`Thu ngân`), Kỹ thuật viên (`Kỹ thuật viên`), Part-time (`PT`) |

## 3. Phân hệ × thao tác (kiểm kê quyền)

Cột *Phạm vi*: Theo cơ sở = chỉ dữ liệu cơ sở của tài khoản; Toàn hệ thống = mọi cơ sở. 🔒 = khóa, không cấu hình qua ma trận. ⚠ = nhạy cảm.

| Phân hệ | Thao tác | Mã quyền | Phạm vi | Thao tác cụ thể | Ghi chú |
|---|---|---|---|---|---|
| Hợp đồng thuê xe/pin | Xem | `contracts.read` | Theo cơ sở | Xem danh sách, chi tiết, lịch sử, in, QR, xuất danh mục hợp đồng |  |
| Hợp đồng thuê xe/pin | Sửa | `contracts.draft`, `contracts.finalize`, `contracts.renew`, `contracts.return` | Theo cơ sở | Lập/sửa nháp, duyệt & phát hành, gia hạn, trả/đổi xe, hoàn cọc, sửa hồ sơ trả xe, báo cáo cuối ca cần quyền lập hợp đồng |  |
| Hợp đồng thuê xe/pin | Xóa | `contracts.delete` | Theo cơ sở | Xóa/ẩn hợp đồng, xóa hàng loạt | ⚠ nhạy cảm |
| Thanh toán và đóng hợp đồng | Sửa | `contracts.settle` | Theo cơ sở | Thanh toán và đóng hợp đồng | ⚠ nhạy cảm<br>🔒 Chỉ cấp theo danh tính được xác minh trong máy chủ, không cấu hình qua ma trận. |
| Khách hàng | Xem | `customers.read` | Toàn hệ thống | Xem/tìm danh bạ khách hàng dùng chung | 🔒 Mọi tài khoản đăng nhập luôn có (danh bạ khách hàng/điều chuyển xe dùng chung). Đổi cần quyết định nghiệp vụ. |
| Khách hàng | Sửa | `customers.write` | Theo cơ sở | Thêm/sửa khách hàng, ảnh giấy tờ, OCR |  |
| Xe và kho | Xem | `vehicles.read` | Toàn hệ thống | Xem xe, lịch sử, GPS, tồn kho | 🔒 Mọi tài khoản đăng nhập luôn có (danh bạ khách hàng/điều chuyển xe dùng chung). Đổi cần quyết định nghiệp vụ. |
| Xe và kho | Sửa | `vehicles.write` | Theo cơ sở | Thêm/sửa thông tin và trạng thái xe |  |
| Điều chuyển và nhận xe | Sửa | `vehicles.transfer`, `vehicles.receive` | Toàn hệ thống | Chuyển xe, nhận xe giữa cơ sở | 🔒 Mọi tài khoản đăng nhập luôn có (danh bạ khách hàng/điều chuyển xe dùng chung). Đổi cần quyết định nghiệp vụ. |
| Nhân sự và lịch trực | Xem | `hr.read` | Theo cơ sở | Xem danh sách nhân sự, sơ đồ tổ chức, lịch trực, xuất danh mục |  |
| Nhân sự và lịch trực | Sửa | `hr.write` | Theo cơ sở | Thêm/sửa nhân sự, lịch trực, ghi chú chấm công, xóa hàng loạt nhân sự | ⚠ nhạy cảm |
| Chấm công | Xem | `attendance.review` | Theo cơ sở | Xem chấm công của nhân viên theo cơ sở |  |
| Chấm công | Sửa | `attendance.note`, `attendance.settings` | Theo cơ sở | Ghi chú nhân sự trên lượt chấm công, cài đặt vị trí chấm công |  |
| Chấm công | Xóa | `attendance.export` | Theo cơ sở | Xuất Excel chấm công (dữ liệu nhạy cảm; xếp ở cột này vì không có thao tác xóa riêng) | ⚠ nhạy cảm<br>**Cần bạn quyết định:** Xác nhận xuất Excel nên thuộc cột Xem hay một cột riêng. |
| Đăng ký ca | Sửa | `shift_registration.manage` | Theo cơ sở | Quản lý bảng đăng ký ca của cơ sở mình |  |
| Đăng ký ca mọi cơ sở và mở/khóa tuần | Sửa | `shift_registration.manage_all` | Toàn hệ thống | Quản lý đăng ký ca mọi cơ sở, mở/khóa tuần | ⚠ nhạy cảm<br>🔒 Chỉ Admin cấp trực tiếp tại tài khoản (không qua chức vụ) để tránh leo thang quyền toàn hệ thống. |
| Sổ quỹ và tài chính | Xem | `finance.read` | Theo cơ sở | Xem sổ quỹ, giao dịch, tài khoản ngân hàng/két |  |
| Sổ quỹ và tài chính | Sửa | `finance.write` | Theo cơ sở | Thu/chi, sửa phiếu thu, quản lý TK ngân hàng/két, báo cáo cuối ca, thu tiền gia hạn/trả xe | ⚠ nhạy cảm |
| Đối soát báo cáo cuối ca (KTNB) | Sửa | `shift.review` | Theo cơ sở | Đối soát và xác nhận báo cáo cuối ca, gửi Telegram đối soát | ⚠ nhạy cảm |
| Cấu hình và nhập dữ liệu | Sửa | `settings.write` | Toàn hệ thống | Nhập Excel khách/xe, loại hợp đồng, đặt lại dữ liệu xe, ảnh tải lên, danh mục | ⚠ nhạy cảm |
| Tài khoản và phân quyền | Sửa | `accounts.manage` | Toàn hệ thống | Tạo/sửa/xóa tài khoản, phân quyền, ma trận này | ⚠ nhạy cảm<br>🔒 Chỉ cấp theo danh tính được xác minh trong máy chủ, không cấu hình qua ma trận. |

## 4. Quyền tự phục vụ (không qua ma trận)

- Chấm công của chính mình, đăng ký ca của chính mình, đổi mật khẩu của chính mình, xem hướng dẫn, ảnh hồ sơ (`/api/auth/attendance`, `/duty-roster/registrations`, `/password`, `/guide-faq`, `/record-photos`).
- Mọi tài khoản đăng nhập luôn xem danh bạ khách hàng, xem xe, chuyển và nhận xe (`customers.read`, `vehicles.read/transfer/receive`) — ô bị khóa.
- Danh tính đặc biệt do máy chủ xác minh, không phải quyền cấu hình: thanh toán/đóng hợp đồng (`contracts.settle`, tài khoản 202 và Quản lý thuê sở hữu), xem/khôi phục mật khẩu (145, 160, 202), báo cáo doanh thu đội xe sở hữu (145, 160), HCNS xem nhân sự (160, 202).

## 5. Mặc định hiện hành theo vai trò tài khoản (trước khi áp ma trận)

| Vai trò | Hợp đồng thuê xe/pin – Xem | Hợp đồng thuê xe/pin – Sửa | Hợp đồng thuê xe/pin – Xóa | Khách hàng – Sửa | Xe và kho – Sửa | Nhân sự và lịch trực – Xem | Nhân sự và lịch trực – Sửa | Chấm công – Xem | Chấm công – Sửa | Chấm công – Xóa | Đăng ký ca – Sửa | Sổ quỹ và tài chính – Xem | Sổ quỹ và tài chính – Sửa | Đối soát báo cáo cuối ca (KTNB) – Sửa | Cấu hình và nhập dữ liệu – Sửa |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Nhân viên cơ sở (`branch_staff`) | ✔ | ✔ | — | ✔ | — | — | — | — | — | — | — | — | — | — | — |
| Quản lý cơ sở (`branch_manager`) | ✔ | ✔ | — | ✔ | — | ✔ | ✔ | — | — | — | — | — | — | — | — |
| Nhân viên thuê sở hữu (`ownership_staff`) | ✔ | một phần | — | ✔ | — | — | — | — | — | — | — | — | — | — | — |
| Quản lý thuê sở hữu (`ownership_manager`) | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |
| HCNS (`hr`) | — | — | — | — | — | ✔ | ✔ | — | — | — | — | — | — | — | — |
| Kinh doanh / Telesale · Trụ sở (`headquarters_sales`) | ✔ | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| Quản lý công nợ · Trụ sở (`headquarters_debt`) | ✔ | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| Kế toán (`accounting`) | ✔ | — | — | — | — | — | — | — | — | — | — | ✔ | ✔ | — | — |
| Kiểm toán nội bộ (KTNB) (`internal_control`) | ✔ | — | — | — | — | — | — | — | — | — | — | ✔ | — | ✔ | — |
| Quản trị viên (`admin`) | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ | ✔ |

Ghi chú: Admin nhận toàn bộ quyền trừ `contracts.settle` (cấp theo danh tính); Quản lý thuê sở hữu có mọi quyền trong cơ sở của mình, không có quyền đăng ký ca mọi cơ sở.

## 6. Điểm cần người dùng quyết định (chưa đổi so với hiện hành)

1. Xuất Excel chấm công (`attendance.export`) đang xếp ở cột *Xóa* của Chấm công vì không có cột riêng; xác nhận nên tách thành cột riêng hay đặt ở *Xem*.
2. Danh bạ khách hàng, xem xe, chuyển/nhận xe đang mở cho mọi tài khoản; có muốn giới hạn theo chức vụ (cần đổi `hasPermission`) không.
3. Chức vụ nào được **Xóa** hợp đồng: hiện chỉ Admin, Kế toán, Quản lý thuê sở hữu (Quản lý cơ sở thường không được cấp).
4. Nhóm quyền "Sửa" hợp đồng gộp lập/duyệt/gia hạn/trả xe thành một ô. Nếu cần tách riêng từng thao tác trong ma trận, báo để tách ô.
5. Chính sách cho chức vụ chưa có trong danh mục (chức vụ nhập tay): hiện bỏ qua ma trận, giữ quyền hiện hành.

## 7. Lộ trình chuyển dữ liệu

1. Áp `docs/sql/2026-12-02-permission-matrix.sql` (tạo 2 bảng rỗng, idempotent, không sửa dữ liệu hiện có). Ứng dụng tự bỏ qua ma trận nếu bảng chưa có, nên triển khai mã trước/sau đều an toàn.
2. Phát hành mã. Lúc này quyền mọi người giữ nguyên (ma trận rỗng).
3. Admin xem *Quyền hiệu lực* của vài tài khoản mẫu trước khi chỉnh; bật dần từng chức vụ, mỗi lần lưu đều có nhật ký.
4. Hoàn tác từng ô bằng *Mặc định hiện hành*; hoàn tác toàn bộ bằng `docs/sql/2026-12-02-permission-matrix.rollback.sql` (quyền trở lại đúng quyền hiện hành, không mất quyền hợp lệ).

## 8. Đối chiếu quyền hiện hành với thao tác (nguồn: `src/lib/server/access-request.ts`)

| Mã quyền | Nhãn | Chặn ở máy chủ |
|---|---|---|
| `contracts.read` | Xem hợp đồng | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `contracts.draft` | Lập / sửa hợp đồng | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `contracts.finalize` | Duyệt và phát hành hợp đồng | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `contracts.renew` | Gia hạn hợp đồng | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `contracts.return` | Trả / đổi xe | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `contracts.delete` | Xóa / ẩn hợp đồng (Admin, kế toán) | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `contracts.settle` | Thanh toán và đóng hợp đồng | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `customers.read` | Xem khách hàng | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `customers.write` | Thêm / sửa khách hàng | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `vehicles.read` | Xem xe và lịch sử | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `vehicles.transfer` | Chuyển xe | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `vehicles.receive` | Nhận xe | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `vehicles.write` | Thêm / sửa thông tin xe | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `hr.read` | Xem nhân sự và lịch trực | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `hr.write` | Quản lý nhân sự và lịch trực | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `finance.read` | Xem sổ quỹ | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `finance.write` | Thu / chi và quản lý TK ngân hàng, két | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `shift.review` | KTNB đối soát và xác nhận báo cáo cuối ca | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `attendance.review` | Xem chấm công theo cơ sở | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `attendance.export` | Xuất Excel chấm công | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `attendance.note` | Ghi chú nhân sự trên lượt chấm công | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `attendance.settings` | Cài đặt vị trí chấm công | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `shift_registration.manage` | Quản lý đăng ký ca theo phạm vi cơ sở | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `shift_registration.manage_all` | Quản lý đăng ký ca mọi cơ sở và mở/khóa tuần | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `settings.write` | Quản lý cấu hình và nhập dữ liệu | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
| `accounts.manage` | Quản lý tài khoản và phân quyền | web: access-request + handler; mobile: cùng phiên `sessionUserById`; CSDL: RLS theo cơ sở |
