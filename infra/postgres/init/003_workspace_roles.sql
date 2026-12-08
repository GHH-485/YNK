BEGIN;
ALTER TABLE custom_roles ADD COLUMN IF NOT EXISTS builtin_key text;
CREATE UNIQUE INDEX IF NOT EXISTS custom_roles_builtin_idx ON custom_roles(workspace_id, builtin_key);
CREATE OR REPLACE FUNCTION seed_workspace_roles() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO custom_roles (workspace_id,name,builtin_key,permissions)
  SELECT NEW.id, v.name, v.key, '{}'::jsonb FROM (VALUES
   ('Company Admin','admin'),('CEO','ceo'),('Manager','manager'),('Staff','member'),('Accountant','accountant'),('Guest','guest')
  ) v(name,key) ON CONFLICT (workspace_id,name) DO UPDATE SET builtin_key=EXCLUDED.builtin_key;
  RETURN NEW;
END $$;
DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='workspaces'::regclass AND tgname='seed_workspace_roles') THEN
    CREATE TRIGGER seed_workspace_roles AFTER INSERT ON workspaces FOR EACH ROW EXECUTE FUNCTION seed_workspace_roles();
    INSERT INTO custom_roles (workspace_id,name,builtin_key,permissions)
SELECT w.id,v.name,v.key,'{}'::jsonb FROM workspaces w CROSS JOIN (VALUES
 ('Company Admin','admin'),('CEO','ceo'),('Manager','manager'),('Staff','member'),('Accountant','accountant'),('Guest','guest')
) v(name,key) ON CONFLICT (workspace_id,name) DO UPDATE SET builtin_key=EXCLUDED.builtin_key;
  END IF;
END $migration$;
COMMIT;
