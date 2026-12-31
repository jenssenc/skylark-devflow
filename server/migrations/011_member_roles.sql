CREATE TABLE df_member_role (
  project_id uuid NOT NULL,
  principal_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  role text NOT NULL CHECK (role IN ('member','dev','pm','qa','release')),
  profile_id uuid,
  PRIMARY KEY(project_id,principal_id,position),
  UNIQUE NULLS NOT DISTINCT (project_id,principal_id,role,profile_id),
  FOREIGN KEY(project_id,principal_id) REFERENCES df_member(project_id,principal_id) ON DELETE CASCADE,
  FOREIGN KEY(profile_id,role) REFERENCES df_access_role(id,base)
);
CREATE INDEX df_member_role_profile ON df_member_role(profile_id) WHERE profile_id IS NOT NULL;
