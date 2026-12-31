ALTER TABLE df_work_hour DROP CONSTRAINT df_work_hour_work_kind_check;
ALTER TABLE df_work_hour ADD CONSTRAINT df_work_hour_work_kind_check
  CHECK (work_kind IN ('需求分析','需求开发','联调测试','需求变更','缺陷修复','验收返工','技术维护','人工复核','其他'));
