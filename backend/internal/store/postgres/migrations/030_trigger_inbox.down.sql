DO $$
BEGIN
    LOCK TABLE trigger_rules, webhook_deliveries, trigger_intents, trigger_tag_observations IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM trigger_rules)
       OR EXISTS (SELECT 1 FROM webhook_deliveries)
       OR EXISTS (SELECT 1 FROM trigger_intents)
       OR EXISTS (SELECT 1 FROM trigger_tag_observations) THEN
        RAISE EXCEPTION 'trigger inbox state must be preserved before rollback';
    END IF;
END $$;
DROP TABLE trigger_tag_observations;
DROP TABLE trigger_intents;
DROP TABLE webhook_deliveries;
DROP TABLE trigger_rules;
