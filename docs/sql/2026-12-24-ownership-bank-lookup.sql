-- Run as a single statement outside BEGIN. Keeps normal writes available.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_transactions_approved_bank_created
  ON himoto.transactions (bank_id, created_at)
  WHERE bank_id IS NOT NULL AND status='approved' AND type IN ('in','addon','out');
