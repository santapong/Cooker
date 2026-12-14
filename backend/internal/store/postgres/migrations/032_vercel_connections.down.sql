DO $$
BEGIN
    LOCK TABLE vercel_connections IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM vercel_connections) THEN
        RAISE EXCEPTION 'Vercel connections must be preserved before rollback';
    END IF;
END $$;
DROP TABLE IF EXISTS vercel_connections;
