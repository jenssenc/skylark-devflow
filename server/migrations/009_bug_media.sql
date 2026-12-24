CREATE TABLE df_media (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES df_project,
  principal_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 180),
  mime text NOT NULL CHECK (mime ~ '^(image|video)/[a-z0-9.+-]+$'),
  kind text NOT NULL CHECK (kind IN ('image','video')),
  size bigint NOT NULL CHECK (size > 0),
  sha256 text NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(project_id, principal_id) REFERENCES df_member(project_id, principal_id)
);
CREATE INDEX df_media_project_time ON df_media(project_id, created_at DESC);
