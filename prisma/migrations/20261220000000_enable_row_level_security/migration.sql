-- Turn on row-level security for every table in the public schema, as Supabase
-- recommends. The server connects as the owner role, which bypasses RLS.
-- Idempotent: enabling RLS on a table that already has it is a no-op.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;
