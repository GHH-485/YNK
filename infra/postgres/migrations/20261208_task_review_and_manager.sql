ALTER TYPE workspace_role ADD VALUE IF NOT EXISTS 'manager';

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS review_state text
  CHECK (review_state IN ('approved', 'changes_requested'));
