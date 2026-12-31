-- Clock-based observations have no authority to claim work or close a task.
-- Only durable references are stored, never the work body or runner state.
CREATE TABLE df_work_attention (
  project_id uuid NOT NULL REFERENCES df_project(id) ON DELETE CASCADE,
  issue_key text NOT NULL,
  requirement text NOT NULL,
  work_id text NOT NULL,
  step text NOT NULL,
  recipient text NOT NULL,
  due_at timestamptz NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  opened_revision bigint NOT NULL,
  acknowledged_at timestamptz,
  closed_at timestamptz,
  closed_revision bigint,
  resolution text,
  PRIMARY KEY(project_id,issue_key)
);
CREATE INDEX df_work_attention_open ON df_work_attention(project_id) WHERE closed_at IS NULL;
CREATE INDEX df_work_attention_history ON df_work_attention(project_id,closed_at DESC) WHERE closed_at IS NOT NULL;
