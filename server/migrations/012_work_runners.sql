-- Replay only the queue watermark. Visibility of the referenced work is
-- always evaluated on a fresh queue read, never from historical recipients.
CREATE TABLE df_work_outbox (
  project_id uuid NOT NULL REFERENCES df_project(id),
  revision bigint NOT NULL,
  command text NOT NULL,
  subject text,
  object_revision bigint,
  cause uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id,revision)
);
CREATE INDEX df_work_outbox_time ON df_work_outbox(project_id,created_at);

-- Instances, their declared readiness and the last successfully inspected
-- revision are deliberately outside the project JSON and its business lock.
CREATE TABLE df_agent_runner (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  instance uuid NOT NULL,
  worker text NOT NULL,
  profile jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('ready','busy','blocked','stopped')),
  sequence bigint NOT NULL CHECK (sequence>0),
  offered bigint NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id,principal_id,instance),
  FOREIGN KEY (project_id,principal_id) REFERENCES df_member(project_id,principal_id)
);
CREATE INDEX df_agent_runner_live ON df_agent_runner(project_id,checked_at DESC);
CREATE TABLE df_runner_cursor (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  worker text NOT NULL,
  revision bigint NOT NULL CHECK(revision>=0),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id,principal_id,worker),
  FOREIGN KEY (project_id,principal_id) REFERENCES df_member(project_id,principal_id)
);
