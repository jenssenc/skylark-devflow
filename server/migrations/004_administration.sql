-- Only the original platform owner is promoted. A project creator is not a platform administrator.
ALTER TABLE df_principal ADD COLUMN platform_admin boolean NOT NULL DEFAULT false,
  ADD COLUMN disabled_at timestamptz,
  ADD COLUMN account_revision integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT df_human_admin CHECK (NOT platform_admin OR kind='human');
UPDATE df_principal SET platform_admin=true WHERE kind='human' AND id=(SELECT publisher_id FROM df_skill_registry);
CREATE TABLE df_access_role (
  id uuid PRIMARY KEY,
  name text UNIQUE NOT NULL CHECK (char_length(name) BETWEEN 1 AND 32),
  base text NOT NULL CHECK (base IN ('pm','dev','qa','release','member')),
  permissions text[] NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  UNIQUE(id,base)
);
ALTER TABLE df_member ADD COLUMN profile_id uuid,
  ADD CONSTRAINT df_profile_matches_role FOREIGN KEY(profile_id,role) REFERENCES df_access_role (id,base);
CREATE INDEX df_profile_members ON df_member(profile_id) WHERE profile_id IS NOT NULL AND active;
CREATE TABLE df_admin_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES df_principal,
  action text NOT NULL,
  subject text NOT NULL,
  project_id uuid REFERENCES df_project,
  detail text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
