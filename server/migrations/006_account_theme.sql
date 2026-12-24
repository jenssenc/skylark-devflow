-- Personal colours change independently of credentials and project roles.
ALTER TABLE df_principal
  ADD COLUMN theme_color text CHECK (theme_color IS NULL OR (kind='human' AND theme_color ~ '^#[0-9A-F]{6}$')),
  ADD COLUMN theme_revision integer NOT NULL DEFAULT 0 CHECK (theme_revision >= 0);
