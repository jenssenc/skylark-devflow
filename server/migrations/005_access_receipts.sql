-- A retry may never return an operation result from an older project grant.
-- Keep the original rows so retries cannot apply the same command again.
ALTER TABLE df_member ADD COLUMN receipt_floor bigint NOT NULL DEFAULT 0;
UPDATE df_member m SET receipt_floor=prior.first_allowed
FROM (
  SELECT project_id,subject,max(revision)+1 AS first_allowed FROM df_event
  WHERE command IN ('member.role','member.remove','member.link')
  GROUP BY project_id,subject
) prior WHERE prior.project_id=m.project_id AND prior.subject=m.principal_id::text;
CREATE INDEX df_session_active_owner ON df_session(principal_id) WHERE revoked_at IS NULL;
