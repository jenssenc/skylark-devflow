-- Decision and escalation retries bind to the first authorized projection.
-- NULL on older rows means the original payload cannot be verified.
ALTER TABLE df_work_delivery
  ADD COLUMN payload_sha256 text,
  ADD COLUMN payload_details boolean;
