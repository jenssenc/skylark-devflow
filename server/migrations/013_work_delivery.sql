-- Delivery acknowledgement is independent of the user's decision or read state.
CREATE TABLE df_work_delivery (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  channel text NOT NULL,
  delivery_id text NOT NULL,
  topic text NOT NULL CHECK(topic IN ('ready','decision','escalation')),
  revision bigint NOT NULL,
  state text NOT NULL CHECK(state IN ('sending','retry','received','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(project_id,principal_id,channel,delivery_id),
  FOREIGN KEY(project_id,principal_id) REFERENCES df_member(project_id,principal_id)
);
CREATE INDEX df_work_delivery_recent ON df_work_delivery(project_id,updated_at DESC);
CREATE INDEX df_work_delivery_latest ON df_work_delivery(project_id,principal_id,channel,topic,revision DESC);
