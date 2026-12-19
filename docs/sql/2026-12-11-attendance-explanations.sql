Kiểm trBEGIN;
SET LOCAL lock_timeout = '5s';
-- Giải trình chấm công: nhân viên gửi (thiếu log / quên chấm công / chấm công ở cơ sở khác),
-- trưởng phòng giao dịch của cơ sở liên quan hoặc HCNS duyệt.
CREATE TABLE IF NOT EXISTS himoto.staff_attendance_explanations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  staff_id bigint NOT NULL REFERENCES himoto.staff_profiles(id),
  home_store_id bigint NOT NULL REFERENCES himoto.stores(id),
  store_id bigint NOT NULL REFERENCES himoto.stores(id),
  work_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('missing_log','forgot_clock','other_store')),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
  photo bytea CHECK (photo IS NULL OR octet_length(photo) <= 2097152),
  photo_mime text CHECK (photo_mime IS NULL OR photo_mime IN ('image/jpeg','image/png','image/webp')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by bigint NOT NULL REFERENCES himoto.users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by bigint REFERENCES himoto.users(id),
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  CHECK (kind='other_store' OR store_id=home_store_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS attendance_explanations_one_pending
ON himoto.staff_attendance_explanations(staff_id, work_date, kind) WHERE status='pending';
CREATE INDEX IF NOT EXISTS attendance_explanations_store_status
ON himoto.staff_attendance_explanations(store_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS attendance_explanations_home_store_status
ON himoto.staff_attendance_explanations(home_store_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS attendance_explanations_staff
ON himoto.staff_attendance_explanations(staff_id, requested_at DESC);
ALTER TABLE himoto.staff_attendance_explanations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON himoto.staff_attendance_explanations FROM PUBLIC,anon,authenticated,himoto_scoped;
COMMIT;
