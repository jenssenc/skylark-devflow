CREATE TABLE df_principal (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 32),
  kind text NOT NULL CHECK (kind IN ('human','agent')),
  username text UNIQUE,
  password_hash text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'agent' AND username IS NULL AND password_hash IS NULL) OR (kind = 'human' AND username IS NOT NULL AND password_hash IS NOT NULL))
);
CREATE TABLE df_project (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 40),
  prefix text NOT NULL CHECK(prefix ~ '^[A-Z][A-Z0-9]{1,9}$'),
  revision bigint NOT NULL DEFAULT 1,
  state jsonb NOT NULL CHECK(jsonb_typeof(state) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE df_member (
  project_id uuid NOT NULL REFERENCES df_project,
  principal_id uuid NOT NULL REFERENCES df_principal,
  role text NOT NULL CHECK (role IN ('admin','pm','qa','dev','member','release','agent')),
  name text NOT NULL,
  PRIMARY KEY (project_id, principal_id), UNIQUE(project_id, name)
);
CREATE TABLE df_session (
  digest text PRIMARY KEY,
  principal_id uuid NOT NULL REFERENCES df_principal,
  project_id uuid,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY(project_id,principal_id) REFERENCES df_member(project_id,principal_id)
);
CREATE INDEX df_session_expiry ON df_session(expires_at);
CREATE INDEX df_principal_projects ON df_member(principal_id);
CREATE TABLE df_operation (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  operation_id text NOT NULL,
  fingerprint text NOT NULL,
  command text NOT NULL,
  revision bigint NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,principal_id,operation_id),
  FOREIGN KEY(project_id,principal_id) REFERENCES df_member(project_id,principal_id)
);
CREATE INDEX df_operation_time ON df_operation(created_at);
CREATE TABLE df_event (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  revision bigint NOT NULL,
  command text NOT NULL,
  subject text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(project_id,revision),
  FOREIGN KEY(project_id,principal_id) REFERENCES df_member(project_id,principal_id)
);
