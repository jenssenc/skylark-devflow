CREATE TABLE df_agent_presence (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  client_mode text NOT NULL CHECK (client_mode IN ('interactive','scheduled','daemon')),
  last_seen timestamptz NOT NULL,
  PRIMARY KEY (project_id, principal_id),
  FOREIGN KEY (project_id, principal_id) REFERENCES df_member(project_id, principal_id)
);
