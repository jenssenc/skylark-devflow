-- WH · 研发工时与投入分析：工时记录、修订历史、项目规则、月度封存、需求估时与幂等回执
CREATE TABLE df_work_hour (
  id text PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES df_project,
  principal_id uuid NOT NULL REFERENCES df_principal,
  person_name text NOT NULL CHECK (char_length(person_name) BETWEEN 1 AND 32),
  work_date date NOT NULL,
  target_kind text NOT NULL CHECK (target_kind IN ('requirement','task','bug','maintenance','other')),
  target_id text NOT NULL CHECK (char_length(target_id) BETWEEN 1 AND 64),
  target_title text NOT NULL CHECK (char_length(target_title) BETWEEN 1 AND 260),
  req_id text NOT NULL DEFAULT '' CHECK (char_length(req_id) <= 64),
  version_name text NOT NULL DEFAULT '' CHECK (char_length(version_name) <= 64),
  direction text NOT NULL DEFAULT '' CHECK (char_length(direction) <= 32),
  work_kind text NOT NULL CHECK (work_kind IN ('需求开发','联调测试','需求变更','缺陷修复','验收返工','技术维护','人工复核','其他')),
  minutes integer NOT NULL CHECK (minutes >= 0 AND minutes <= 1440),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  source_ref text NOT NULL DEFAULT '' CHECK (char_length(source_ref) <= 200),
  run_id text NOT NULL DEFAULT '' CHECK (char_length(run_id) <= 64),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  voided_at timestamptz,
  void_reason text CHECK (void_reason IS NULL OR char_length(void_reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE SEQUENCE df_work_hour_seq START 1001;

CREATE INDEX df_wh_project_date ON df_work_hour (project_id, work_date) WHERE voided_at IS NULL;
CREATE INDEX df_wh_person_date ON df_work_hour (principal_id, work_date) WHERE voided_at IS NULL;
CREATE INDEX df_wh_project_req ON df_work_hour (project_id, req_id) WHERE voided_at IS NULL AND req_id <> '';

CREATE TABLE df_work_hour_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entry_id text NOT NULL REFERENCES df_work_hour(id),
  project_id uuid NOT NULL REFERENCES df_project,
  revision integer NOT NULL CHECK (revision >= 1),
  action text NOT NULL CHECK (action IN ('create','update','void')),
  actor_id uuid NOT NULL REFERENCES df_principal,
  actor_name text NOT NULL CHECK (char_length(actor_name) BETWEEN 1 AND 32),
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 500),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX df_wh_history_entry ON df_work_hour_history (entry_id, revision DESC);

CREATE TABLE df_work_hour_rule (
  project_id uuid PRIMARY KEY REFERENCES df_project,
  minutes_per_day integer NOT NULL DEFAULT 480 CHECK (minutes_per_day IN (420, 450, 480)),
  step_minutes integer NOT NULL DEFAULT 15 CHECK (step_minutes IN (15, 30)),
  require_on_deliver boolean NOT NULL DEFAULT false,
  allow_non_req boolean NOT NULL DEFAULT true,
  timezone text NOT NULL DEFAULT 'Asia/Shanghai' CHECK (char_length(timezone) BETWEEN 1 AND 64),
  workdays integer[] NOT NULL DEFAULT '{1,2,3,4,5}',
  effective_month text NOT NULL DEFAULT '' CHECK (effective_month = '' OR effective_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by uuid REFERENCES df_principal,
  updated_by_name text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE df_work_hour_month (
  project_id uuid NOT NULL REFERENCES df_project,
  month text NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  locked boolean NOT NULL DEFAULT false,
  report_version integer NOT NULL DEFAULT 1 CHECK (report_version >= 1),
  frozen_minutes_per_day integer CHECK (frozen_minutes_per_day IS NULL OR frozen_minutes_per_day IN (420, 450, 480)),
  frozen_step_minutes integer CHECK (frozen_step_minutes IS NULL OR frozen_step_minutes IN (15, 30)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  locked_by uuid REFERENCES df_principal,
  locked_by_name text NOT NULL DEFAULT '',
  locked_at timestamptz,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 500),
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (project_id, month)
);

CREATE TABLE df_work_hour_estimate (
  project_id uuid NOT NULL REFERENCES df_project,
  req_id text NOT NULL CHECK (char_length(req_id) BETWEEN 1 AND 64),
  minutes integer NOT NULL CHECK (minutes >= 0 AND minutes <= 600000),
  basis text NOT NULL DEFAULT '' CHECK (char_length(basis) <= 1000),
  samples jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by uuid NOT NULL REFERENCES df_principal,
  updated_by_name text NOT NULL CHECK (char_length(updated_by_name) BETWEEN 1 AND 32),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  history jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (project_id, req_id)
);

CREATE TABLE df_work_hour_op (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  operation_id text NOT NULL,
  fingerprint text NOT NULL,
  command text NOT NULL,
  project_revision bigint NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, principal_id, operation_id),
  FOREIGN KEY (project_id, principal_id) REFERENCES df_member(project_id, principal_id)
);

CREATE INDEX df_wh_op_time ON df_work_hour_op (created_at);
