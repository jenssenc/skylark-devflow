-- Reading a discussion does not change its requirement revision. Keep only
-- the outstanding read positions here, on the same locked row as the snapshot.
-- The next content write consolidates both fields in one UPDATE.
ALTER TABLE df_project ADD COLUMN read_marks jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(read_marks) = 'object'),
  ADD COLUMN state_token uuid;

-- Identify the snapshot independently of read-only revisions. The trigger
-- also covers imports that replace state without changing the revision.
-- Existing projects stay on the physical row stamp until their first write.
CREATE FUNCTION df_stamp_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.state_token := gen_random_uuid();
  RETURN NEW;
END;
$$;
CREATE TRIGGER df_state_changed BEFORE INSERT OR UPDATE OF state ON df_project
  FOR EACH ROW EXECUTE FUNCTION df_stamp_state();
