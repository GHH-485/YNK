CREATE TABLE IF NOT EXISTS daily_task_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  list_id uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  target_role text,
  run_time time NOT NULL,
  due_time time NOT NULL,
  timezone text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  last_day date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS daily_task_rules_active ON daily_task_rules (workspace_id) WHERE active;
