DO $$
BEGIN
    LOCK TABLE stage_log_streams, stage_log_entries IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM stage_log_streams)
       OR EXISTS (SELECT 1 FROM stage_log_entries) THEN
        RAISE EXCEPTION 'stage log history must be preserved before rollback';
    END IF;
END $$;
DROP TABLE IF EXISTS stage_log_entries;
DROP TABLE IF EXISTS stage_log_streams;
