-- 实际工时改为按事项总投入登记（如提测时一次填报 5 人天），放开单笔 24 小时 / 3.43 人天检查限制。
ALTER TABLE df_work_hour DROP CONSTRAINT IF EXISTS df_work_hour_minutes_check;
ALTER TABLE df_work_hour ADD CONSTRAINT df_work_hour_minutes_check CHECK (minutes >= 0 AND minutes <= 600000);
ALTER TABLE df_work_hour DROP CONSTRAINT IF EXISTS df_work_hour_centidays_check;
ALTER TABLE df_work_hour ADD CONSTRAINT df_work_hour_centidays_check CHECK (centidays BETWEEN 0 AND 125000);
