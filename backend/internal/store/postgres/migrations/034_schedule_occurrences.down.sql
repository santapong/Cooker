DO $$
BEGIN
    LOCK TABLE schedules, schedule_occurrences IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM schedules WHERE version <> 1)
       OR EXISTS (SELECT 1 FROM schedule_occurrences) THEN
        RAISE EXCEPTION 'schedule versions or occurrences must be preserved before rollback';
    END IF;
END $$;
DROP TABLE IF EXISTS schedule_occurrences;
ALTER TABLE schedules DROP COLUMN IF EXISTS version;
