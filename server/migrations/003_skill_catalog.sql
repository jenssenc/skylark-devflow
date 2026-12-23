-- Only new publications enter the catalog. Older samples and private projects
-- may have used the scope label before sharing was supported.
CREATE TABLE df_skill_registry (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  publisher_id uuid REFERENCES df_principal,
  revision bigint NOT NULL DEFAULT 0
);
INSERT INTO df_skill_registry (publisher_id) VALUES ((
  SELECT e.principal_id FROM df_project p
  JOIN df_event e ON p.id=e.project_id AND e.command='project.create' AND e.revision=1
  ORDER BY p.created_at, p.id LIMIT 1
));
CREATE TABLE df_global_skill (
  skill_id uuid PRIMARY KEY,
  origin_id uuid NOT NULL REFERENCES df_project,
  slug text NOT NULL UNIQUE,
  definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object')
);
