-- No business data, session identifiers or project names in the payload.
-- PostgreSQL coalesces identical notifications and delivers them at COMMIT.
CREATE FUNCTION df_signal_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('df_change_' || quote_ident(TG_TABLE_SCHEMA)::regnamespace::oid, '');
  RETURN NULL;
END;
$$;

CREATE TRIGGER df_project_changed AFTER UPDATE OF revision ON df_project
  FOR EACH STATEMENT EXECUTE FUNCTION df_signal_change();
CREATE TRIGGER df_catalog_changed AFTER UPDATE OF revision ON df_skill_registry
  FOR EACH STATEMENT EXECUTE FUNCTION df_signal_change();
CREATE TRIGGER df_session_changed AFTER DELETE OR UPDATE OF expires_at,revoked_at ON df_session
  FOR EACH STATEMENT EXECUTE FUNCTION df_signal_change();
CREATE TRIGGER df_membership_changed AFTER DELETE OR UPDATE OF active ON df_member
  FOR EACH STATEMENT EXECUTE FUNCTION df_signal_change();
CREATE TRIGGER df_account_changed AFTER UPDATE OF disabled_at ON df_principal
  FOR EACH STATEMENT EXECUTE FUNCTION df_signal_change();
