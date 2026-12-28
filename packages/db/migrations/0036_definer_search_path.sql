-- App review (Dec 2026): every SECURITY DEFINER function in public runs with a fixed search_path that
-- ends in pg_temp, so a temporary object can never stand in for a table or function it uses, and only
-- the app role (not PUBLIC) may call them.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', f.sig);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_rw', f.sig);
    END IF;
  END LOOP;
END $$;
