BEGIN;
SET LOCAL lock_timeout = '5s';
-- Yêu cầu đổi ca sau khi tuần đăng ký đã khóa: nhân viên gửi, quản lý cơ sở / HCNS duyệt.
CREATE TABLE IF NOT EXISTS himoto.staff_shift_change_requests (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id bigint NOT NULL REFERENCES himoto.staff_profiles(id),
  store_id bigint NOT NULL REFERENCES himoto.stores(id),
  week_start date NOT NULL CHECK (extract(isodow FROM week_start)=1),
  work_date date NOT NULL CHECK (work_date >= week_start AND work_date < week_start+7),
  from_code text,
  to_code text,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by bigint NOT NULL REFERENCES himoto.users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by bigint REFERENCES himoto.users(id),
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  applied_revision bigint,
  CHECK (from_code IS DISTINCT FROM to_code)
);
-- Mỗi ô ca chỉ có một yêu cầu đang chờ duyệt.
CREATE UNIQUE INDEX IF NOT EXISTS shift_change_requests_one_pending
ON himoto.staff_shift_change_requests(staff_id, work_date) WHERE status='pending';
CREATE INDEX IF NOT EXISTS shift_change_requests_store_status
ON himoto.staff_shift_change_requests(store_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS shift_change_requests_staff
ON himoto.staff_shift_change_requests(staff_id, requested_at DESC);
ALTER TABLE himoto.staff_shift_change_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON himoto.staff_shift_change_requests FROM PUBLIC,anon,authenticated,himoto_scoped;
COMMIT;
