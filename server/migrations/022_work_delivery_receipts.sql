-- Record which decision revisions were included in a combined delivery.
-- No message body, destination URL, or secret is stored in this ledger.
ALTER TABLE df_work_delivery
  ADD COLUMN covered text[] NOT NULL DEFAULT '{}',
  ADD COLUMN registry text,
  ADD COLUMN retry_after timestamptz;
CREATE INDEX df_work_delivery_pending_registry ON df_work_delivery(registry)
  WHERE state IN ('retry','sending');
CREATE INDEX df_work_delivery_covered ON df_work_delivery USING gin(covered)
  WHERE state='received' AND cardinality(covered)>0;
