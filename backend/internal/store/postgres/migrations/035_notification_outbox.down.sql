DO $$
BEGIN
    LOCK TABLE jobs, notification_targets, notification_policy, notification_events,
        notification_job_receipts, notification_source_repairs, notification_deliveries IN ACCESS EXCLUSIVE MODE;
    -- Resetting the cutover would silently reclassify pending terminal-job captures.
    IF EXISTS (SELECT 1 FROM notification_events)
       OR EXISTS (SELECT 1 FROM notification_job_receipts)
       OR EXISTS (SELECT 1 FROM notification_source_repairs)
       OR EXISTS (SELECT 1 FROM notification_deliveries)
       OR EXISTS (SELECT 1 FROM jobs j CROSS JOIN notification_policy p
               WHERE j.kind IN ('pipeline-run','app-deploy')
                 AND j.status IN ('succeeded','failed','cancelled')
                 AND COALESCE(j.finished_at,j.updated_at) >= p.cutover_at) THEN
        RAISE EXCEPTION 'notification state or uncaptured terminal jobs must be preserved before rollback';
    END IF;
END $$;
DROP TABLE IF EXISTS notification_deliveries;
DROP TABLE IF EXISTS notification_job_receipts;
DROP TABLE IF EXISTS notification_source_repairs;
DROP TABLE IF EXISTS notification_events;
DROP TABLE IF EXISTS notification_policy;
DROP TRIGGER IF EXISTS notification_target_version ON notification_targets;
DROP FUNCTION IF EXISTS cooker_notification_target_version();
ALTER TABLE notification_targets DROP COLUMN IF EXISTS version;
-- Retain the high-water mark so reapplying cannot reuse target generations.
