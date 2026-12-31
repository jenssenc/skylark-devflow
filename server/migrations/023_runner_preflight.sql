-- Health belongs to the current instance, not to the project revision.
-- Older clients only report presence and leave both columns null.
ALTER TABLE df_agent_runner
  ADD COLUMN preflight_until timestamptz,
  ADD COLUMN block_reason text CHECK (block_reason IN ('config','interactive','expired','startup','reconcile'));
