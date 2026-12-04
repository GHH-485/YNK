-- ═══════════════════════════════════════════════════════════════════════════
-- YNK · 002 · FUNCTIONS, TRIGGERS, VIEWS
-- ═══════════════════════════════════════════════════════════════════════════

-- Generic updated_at maintenance ------------------------------------------------
CREATE OR REPLACE FUNCTION ynk_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users','workspaces','spaces','folders','lists','tasks','custom_field_defs',
    'views','docs','whiteboards','comments','automations','goals','goal_targets',
    'time_entries','git_links','workspaces'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_touch_%1$s ON %1$s', t);
    EXECUTE format(
      'CREATE TRIGGER trg_touch_%1$s BEFORE UPDATE ON %1$s
       FOR EACH ROW EXECUTE FUNCTION ynk_touch_updated_at()', t);
  END LOOP;
END $$;

-- Folder materialised path ------------------------------------------------------
CREATE OR REPLACE FUNCTION ynk_folder_path() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE parent_path ltree;
BEGIN
  IF NEW.parent_folder_id IS NULL THEN
    NEW.path := replace(NEW.id::text, '-', '_')::ltree;
  ELSE
    SELECT path INTO parent_path FROM folders WHERE id = NEW.parent_folder_id;
    IF parent_path IS NULL THEN
      RAISE EXCEPTION 'parent folder % not found', NEW.parent_folder_id;
    END IF;
    NEW.path := parent_path || replace(NEW.id::text, '-', '_')::ltree;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_folder_path BEFORE INSERT OR UPDATE OF parent_folder_id ON folders
FOR EACH ROW EXECUTE FUNCTION ynk_folder_path();

CREATE OR REPLACE FUNCTION ynk_doc_path() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE parent_path ltree;
BEGIN
  IF NEW.parent_doc_id IS NULL THEN
    NEW.path := replace(NEW.id::text, '-', '_')::ltree;
  ELSE
    SELECT path INTO parent_path FROM docs WHERE id = NEW.parent_doc_id;
    IF parent_path IS NULL THEN RAISE EXCEPTION 'parent doc % not found', NEW.parent_doc_id; END IF;
    NEW.path := parent_path || replace(NEW.id::text, '-', '_')::ltree;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_doc_path BEFORE INSERT OR UPDATE OF parent_doc_id ON docs
FOR EACH ROW EXECUTE FUNCTION ynk_doc_path();

-- Search vectors ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION ynk_task_search() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search :=
    setweight(to_tsvector('simple', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.description_text, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.custom_id, '')), 'A');
  RETURN NEW;
END $$;
CREATE TRIGGER trg_task_search BEFORE INSERT OR UPDATE OF title, description_text, custom_id
ON tasks FOR EACH ROW EXECUTE FUNCTION ynk_task_search();

CREATE OR REPLACE FUNCTION ynk_doc_search() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.search :=
    setweight(to_tsvector('simple', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.content_text, '')), 'B');
  RETURN NEW;
END $$;
CREATE TRIGGER trg_doc_search BEFORE INSERT OR UPDATE OF title, content_text
ON docs FOR EACH ROW EXECUTE FUNCTION ynk_doc_search();

-- Dependency cycle prevention ---------------------------------------------------
CREATE OR REPLACE FUNCTION ynk_prevent_dep_cycle() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE reaches boolean;
BEGIN
  IF NEW.dep_type NOT IN ('blocking','waiting_on') THEN RETURN NEW; END IF;
  -- Walk the existing blocking graph from related_task_id looking for task_id.
  WITH RECURSIVE walk AS (
    SELECT related_task_id AS node
    FROM task_dependencies
    WHERE task_id = NEW.related_task_id AND dep_type IN ('blocking','waiting_on')
    UNION
    SELECT d.related_task_id
    FROM task_dependencies d
    JOIN walk w ON d.task_id = w.node
    WHERE d.dep_type IN ('blocking','waiting_on')
  )
  SELECT EXISTS (SELECT 1 FROM walk WHERE node = NEW.task_id) INTO reaches;
  IF reaches OR NEW.task_id = NEW.related_task_id THEN
    RAISE EXCEPTION 'dependency cycle detected between tasks % and %',
      NEW.task_id, NEW.related_task_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_dep_cycle BEFORE INSERT OR UPDATE ON task_dependencies
FOR EACH ROW EXECUTE FUNCTION ynk_prevent_dep_cycle();

-- Exactly one primary placement -------------------------------------------------
CREATE OR REPLACE FUNCTION ynk_sync_primary_placement() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_primary THEN
    UPDATE tasks SET primary_list_id = NEW.list_id WHERE id = NEW.task_id AND primary_list_id <> NEW.list_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_primary_placement AFTER INSERT OR UPDATE OF is_primary ON task_list_placements
FOR EACH ROW WHEN (NEW.is_primary) EXECUTE FUNCTION ynk_sync_primary_placement();

-- Status inheritance (list → folder → space) ------------------------------------
CREATE OR REPLACE FUNCTION ynk_resolve_statuses(p_type entity_scope, p_id uuid)
RETURNS TABLE (id uuid, name text, color text, bucket status_bucket, "position" integer, is_default boolean, scope_type entity_scope, scope_id uuid)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  v_space uuid; v_folder uuid; v_ws uuid;
BEGIN
  IF p_type = 'list' THEN
    SELECT l.space_id, l.folder_id, l.workspace_id INTO v_space, v_folder, v_ws FROM lists l WHERE l.id = p_id;
  ELSIF p_type = 'folder' THEN
    SELECT f.space_id, f.id, f.workspace_id INTO v_space, v_folder, v_ws FROM folders f WHERE f.id = p_id;
  ELSE
    SELECT s.workspace_id INTO v_ws FROM spaces s WHERE s.id = p_id;
    v_space := p_id;
  END IF;

  -- Prefer the most specific scope that actually defines statuses.
  IF EXISTS (SELECT 1 FROM statuses WHERE scope_type = 'list' AND scope_id = p_id) THEN
    RETURN QUERY SELECT s.id, s.name, s.color, s.bucket, s.position, s.is_default, s.scope_type, s.scope_id
      FROM statuses s WHERE s.scope_type = 'list' AND s.scope_id = p_id ORDER BY s.position;
    RETURN;
  END IF;
  IF v_folder IS NOT NULL AND EXISTS (SELECT 1 FROM statuses WHERE scope_type = 'folder' AND scope_id = v_folder) THEN
    RETURN QUERY SELECT s.id, s.name, s.color, s.bucket, s.position, s.is_default, s.scope_type, s.scope_id
      FROM statuses s WHERE s.scope_type = 'folder' AND s.scope_id = v_folder ORDER BY s.position;
    RETURN;
  END IF;
  RETURN QUERY SELECT s.id, s.name, s.color, s.bucket, s.position, s.is_default, s.scope_type, s.scope_id
    FROM statuses s WHERE s.workspace_id = v_ws
      AND ((s.scope_type = 'space' AND s.scope_id = v_space) OR s.scope_type = 'workspace')
    ORDER BY CASE s.scope_type WHEN 'space' THEN 0 ELSE 1 END, s.position;
END $$;

-- Task subtree ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ynk_task_tree(p_root bigint)
RETURNS TABLE (id bigint, parent_task_id bigint, depth integer)
LANGUAGE sql STABLE AS $$
  WITH RECURSIVE tree AS (
    SELECT t.id, t.parent_task_id, 0 AS depth FROM tasks t WHERE t.id = p_root
    UNION ALL
    SELECT c.id, c.parent_task_id, tree.depth + 1
    FROM tasks c JOIN tree ON c.parent_task_id = tree.id
  )
  SELECT * FROM tree;
$$;

-- Roll up checklist progress into custom progress fields is handled in app;
-- keep a fast derived view instead.
CREATE OR REPLACE VIEW v_task_checklist_stats AS
SELECT c.task_id,
       count(i.id) AS total,
       count(i.id) FILTER (WHERE i.resolved) AS resolved
FROM checklists c LEFT JOIN checklist_items i ON i.checklist_id = c.id
GROUP BY c.task_id;

CREATE OR REPLACE VIEW v_task_time_stats AS
SELECT t.id AS task_id,
       coalesce(sum(te.duration_seconds), 0)::int AS seconds_tracked
FROM tasks t LEFT JOIN time_entries te ON te.task_id = t.id
GROUP BY t.id;

-- Denormalised task view used by the unified view engine -------------------------
CREATE OR REPLACE VIEW v_tasks AS
SELECT
  t.id, t.workspace_id, t.primary_list_id, t.parent_task_id, t.title,
  t.description_text, t.status_id, s.name AS status_name, s.color AS status_color,
  s.bucket AS status_bucket, t.priority, t.task_type, t.start_date, t.due_date,
  t.time_estimate, t.sprint_points, t.sprint_id, t.custom_id, t.position,
  t.cover_image, t.location, t.created_by, t.completed_at, t.archived,
  t.created_at, t.updated_at,
  l.space_id, l.folder_id, l.name AS list_name,
  (SELECT count(*) FROM tasks c WHERE c.parent_task_id = t.id AND c.deleted_at IS NULL) AS subtask_count,
  (SELECT count(*) FROM task_assignees a WHERE a.task_id = t.id) AS assignee_count,
  (SELECT coalesce(json_agg(json_build_object('userId', a.user_id)), '[]'::json)
     FROM task_assignees a WHERE a.task_id = t.id) AS assignees,
  (SELECT coalesce(sum(te.duration_seconds),0)::int FROM time_entries te WHERE te.task_id = t.id) AS time_tracked
FROM tasks t
JOIN lists l ON l.id = t.primary_list_id
LEFT JOIN statuses s ON s.id = t.status_id
WHERE t.deleted_at IS NULL;
