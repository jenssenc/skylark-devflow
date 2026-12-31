-- Delivery IDs are scoped to an approved source. Keep the original receipt
-- even after a newer observation replaces the effective review or deployment.
CREATE TABLE df_provider_evidence (
  project_id uuid NOT NULL REFERENCES df_project(id),
  provider text NOT NULL,
  event_id text NOT NULL,
  principal_id uuid NOT NULL,
  fingerprint text NOT NULL,
  revision bigint NOT NULL,
  observed jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(project_id,provider,event_id),
  FOREIGN KEY(project_id,principal_id) REFERENCES df_member(project_id,principal_id)
);
