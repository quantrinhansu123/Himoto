BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE himoto.management_deposit_refund_requests
  DROP CONSTRAINT management_deposit_refund_requests_status_check,
  ADD CONSTRAINT management_deposit_refund_requests_status_check
    CHECK (status IN ('posted','approved','rejected','retired')) NOT VALID;

UPDATE himoto.management_deposit_refund_requests
SET status='retired', reviewed_at=now(), review_note='Đã đóng khi bỏ bước duyệt bổ sung hoàn cọc.'
WHERE status='pending';

ALTER TABLE himoto.management_deposit_refund_requests
  VALIDATE CONSTRAINT management_deposit_refund_requests_status_check;

COMMIT;
