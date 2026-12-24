CREATE TABLE df_attachment (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES df_project,
  principal_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 180),
  mime text NOT NULL CHECK (length(mime) BETWEEN 1 AND 128),
  size bigint NOT NULL CHECK (size > 0),
  sha256 text NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(project_id, principal_id) REFERENCES df_member(project_id, principal_id)
);
CREATE INDEX df_attachment_project_time ON df_attachment(project_id, created_at DESC);
