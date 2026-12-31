-- 新记录精确到百分之一人天。留空的历史工时继续按自己的项目及工作月份换算。
ALTER TABLE df_work_hour ADD COLUMN centidays integer CHECK (centidays BETWEEN 0 AND 343);
ALTER TABLE df_work_hour_estimate ADD COLUMN centidays integer CHECK (centidays BETWEEN 0 AND 125000);

-- 每个项目独立开关。关闭时不清除历史和报表设置。
CREATE TABLE df_wh_config (
  project_id uuid PRIMARY KEY REFERENCES df_project,
  enabled boolean NOT NULL DEFAULT true,
  planning boolean NOT NULL DEFAULT true,
  apply boolean NOT NULL DEFAULT true,
  target integer NOT NULL DEFAULT 2000 CHECK (target BETWEEN 1 AND 109500),
  targets jsonb NOT NULL DEFAULT '{}',
  calendar jsonb NOT NULL DEFAULT '{}',
  revision integer NOT NULL CHECK (revision > 0),
  updated_by uuid NOT NULL REFERENCES df_principal,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- 事项与需求弱关联。关联、估时、移除不写入需求本身。
CREATE TABLE df_wh_plan (
  project_id uuid NOT NULL REFERENCES df_project,
  id uuid NOT NULL,
  creator_id uuid NOT NULL REFERENCES df_principal,
  fields jsonb NOT NULL CHECK (jsonb_typeof(fields)='object'),
  contributions jsonb NOT NULL CHECK (jsonb_typeof(contributions)='array' AND jsonb_array_length(contributions)=5),
  revision integer NOT NULL CHECK (revision >= 1),
  applied jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  PRIMARY KEY(project_id,id)
);
CREATE UNIQUE INDEX df_wh_linked_req ON df_wh_plan(project_id,(fields->>'req'))
  WHERE removed_at IS NULL AND fields->>'req' <> '';
CREATE TABLE df_wh_plan_change (
  project_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL REFERENCES df_principal,
  writer text NOT NULL,
  description text NOT NULL,
  changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(project_id,plan_id,revision),
  FOREIGN KEY(project_id,plan_id) REFERENCES df_wh_plan(project_id,id)
);
