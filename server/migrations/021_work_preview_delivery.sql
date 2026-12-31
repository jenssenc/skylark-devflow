-- Optional personal delivery reminders use the existing delivery ledger.
ALTER TABLE df_work_delivery DROP CONSTRAINT df_work_delivery_topic_check;
ALTER TABLE df_work_delivery ADD CONSTRAINT df_work_delivery_topic_check
  CHECK (topic IN ('ready','decision','escalation','preview'));
