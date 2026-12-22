ALTER TABLE df_principal ADD COLUMN local_demo boolean NOT NULL DEFAULT false;
ALTER TABLE df_member ADD COLUMN active boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX df_one_demo ON df_principal(local_demo) WHERE local_demo;
