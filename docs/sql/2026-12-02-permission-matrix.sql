-- Ma trận phân quyền theo Phòng ban -> Chức vụ -> Phân hệ -> Xem/Sửa/Xóa.
-- Tương thích ngược: bảng rỗng = không đổi quyền của bất kỳ tài khoản nào.
-- Có thể áp dụng trước hoặc sau bản phát hành ứng dụng (ứng dụng bỏ qua khi bảng chưa tồn tại).
-- Rollback: docs/sql/2026-12-02-permission-matrix.rollback.sql
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS himoto.permission_matrix_rules (
  position text NOT NULL CHECK (length(position) BETWEEN 1 AND 60),
  permission text NOT NULL CHECK (permission ~ '^[a-z_]+\.[a-z_]+$'),
  effect text NOT NULL CHECK (effect IN ('allow','deny')),
  updated_by bigint REFERENCES himoto.users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (position, permission),
  -- Quyền toàn hệ thống/nhạy cảm không bao giờ đi qua ma trận.
  CHECK (permission NOT IN ('accounts.manage','contracts.settle','shift_registration.manage_all'))
);
CREATE TABLE IF NOT EXISTS himoto.permission_matrix_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id bigint NOT NULL REFERENCES himoto.users(id),
  position text NOT NULL,
  permission text NOT NULL,
  before_effect text,
  after_effect text,
  changed_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON himoto.permission_matrix_rules,himoto.permission_matrix_audit FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='himoto_scoped') THEN
    REVOKE ALL ON himoto.permission_matrix_rules,himoto.permission_matrix_audit FROM himoto_scoped;
  END IF;
END $$;
COMMIT;
