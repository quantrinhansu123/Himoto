-- Hoàn tác ma trận phân quyền. Quyền trở về đúng quyền hiện hành của từng tài khoản
-- (management_account_access.permissions không bị migration này sửa).
-- Lưu ý: xóa luôn nhật ký ma trận; sao lưu permission_matrix_audit trước nếu cần giữ.
BEGIN;
SET LOCAL lock_timeout='5s';
DROP TABLE IF EXISTS himoto.permission_matrix_audit;
DROP TABLE IF EXISTS himoto.permission_matrix_rules;
COMMIT;
