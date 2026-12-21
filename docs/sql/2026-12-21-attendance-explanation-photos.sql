BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE himoto.staff_attendance_explanations
  DROP CONSTRAINT IF EXISTS staff_attendance_explanations_kind_check,
  ADD CONSTRAINT staff_attendance_explanations_kind_check
    CHECK (kind IN ('missing_log','forgot_clock','other_store','other'));

CREATE TABLE IF NOT EXISTS himoto.staff_attendance_explanation_photos (
  explanation_id bigint NOT NULL REFERENCES himoto.staff_attendance_explanations(id) ON DELETE CASCADE,
  slot smallint NOT NULL CHECK (slot BETWEEN 2 AND 4),
  photo bytea NOT NULL CHECK (octet_length(photo) BETWEEN 1 AND 2097152),
  photo_mime text NOT NULL CHECK (photo_mime IN ('image/jpeg','image/png','image/webp')),
  PRIMARY KEY (explanation_id, slot)
);
ALTER TABLE himoto.staff_attendance_explanation_photos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON himoto.staff_attendance_explanation_photos FROM PUBLIC,anon,authenticated,himoto_scoped;

COMMIT;
