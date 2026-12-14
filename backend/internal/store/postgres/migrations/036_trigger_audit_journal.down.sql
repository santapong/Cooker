DO $$
BEGIN
    LOCK TABLE webhook_attempts, trigger_delivery_decisions, trigger_audit_checkpoint IN ACCESS EXCLUSIVE MODE;
    -- The singleton checkpoint is created at bootstrap, before any audit rows.
    IF EXISTS (SELECT 1 FROM webhook_attempts)
       OR EXISTS (SELECT 1 FROM trigger_delivery_decisions) THEN
        RAISE EXCEPTION 'trigger audit history must be preserved before rollback';
    END IF;
END $$;
DROP TABLE webhook_attempts;
DROP TABLE trigger_delivery_decisions;
DROP TABLE trigger_audit_checkpoint;
