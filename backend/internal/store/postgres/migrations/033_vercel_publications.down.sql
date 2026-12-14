DO $$
BEGIN
    LOCK TABLE vercel_publications IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM vercel_publications) THEN
        RAISE EXCEPTION 'Vercel publication history must be preserved before rollback';
    END IF;
END $$;
DROP TABLE vercel_publications;
