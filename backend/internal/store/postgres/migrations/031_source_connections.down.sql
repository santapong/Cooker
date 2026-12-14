DO $$
BEGIN
    LOCK TABLE source_connections IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM source_connections) THEN
        RAISE EXCEPTION 'source connections must be preserved before rollback';
    END IF;
END $$;
DROP TABLE source_connections;
