-- ═══════════════════════════════════════════════════════════════════════════
-- YNK · 001 · CORE SCHEMA
-- PostgreSQL 16 + pgvector + ltree + pg_trgm
-- Hierarchy: Workspace → Space → Folder(+nested) → List → Task(+nested) → Checklist
-- ═══════════════════════════════════════════════════════════════════════════

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS ltree;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- ── Enums ──────────────────────────────────────────────────────────────────
CREATE TYPE workspace_role      AS ENUM ('owner','admin','member','guest','manager');
CREATE TYPE permission_level    AS ENUM ('view','comment','edit','full');
CREATE TYPE privacy_level       AS ENUM ('public','private');
CREATE TYPE status_bucket       AS ENUM ('not_started','active','done','closed');
CREATE TYPE entity_scope        AS ENUM ('workspace','space','folder','list');
CREATE TYPE task_priority       AS ENUM ('urgent','high','normal','low','none');
CREATE TYPE task_kind           AS ENUM ('task','milestone','bug','feature','client','initiative');
CREATE TYPE dependency_kind     AS ENUM ('blocking','waiting_on','linked');
CREATE TYPE view_kind           AS ENUM ('list','board','table','calendar','gantt','timeline','workload','box','mindmap','map','activity','embed','doc','whiteboard','form','chat');
CREATE TYPE field_type          AS ENUM (
  -- text family
  'text','long_text','email','url','phone','rich_text',
  -- numeric family
  'number','currency','percent','rating','progress','time_estimate',
  -- date family
  'date','date_range','created_at','updated_at','due_date',
  -- choice family
  'dropdown','labels','checkbox','people','status','priority','task_type',
  -- structural
  'location','relationship','rollup','formula','subtasks','files','checklist',
  -- ai family
  'ai_summary','ai_sentiment','ai_translation','ai_tags','ai_action_items',
  -- misc catalog
  'color','signature','emoji','vote','formula_ref','custom_id','sprint','goal'
);
CREATE TYPE template_kind        AS ENUM ('space','folder','list','task','doc','checklist','whiteboard','dashboard');
CREATE TYPE channel_kind        AS ENUM ('channel','dm','group_dm','post');
CREATE TYPE message_kind        AS ENUM ('message','post','system');
CREATE TYPE notification_kind   AS ENUM (
  'assignment','mention','comment','status_change','due_soon','overdue',
  'automation','reminder','goal','invite','system','email','call'
);
CREATE TYPE automation_status   AS ENUM ('pending','running','success','failed','skipped');
CREATE TYPE sprint_status       AS ENUM ('planned','active','completed');
CREATE TYPE goal_target_type    AS ENUM ('number','currency','boolean','task_progress','formula');
CREATE TYPE integration_provider AS ENUM ('github','gitlab','bitbucket','gitea');
CREATE TYPE ai_provider         AS ENUM ('ollama','openai','anthropic','gemini');
CREATE TYPE email_direction     AS ENUM ('inbound','outbound');
CREATE TYPE backup_kind         AS ENUM ('db','minio','full');
CREATE TYPE job_status          AS ENUM ('queued','running','success','failed');

-- ── Identity ───────────────────────────────────────────────────────────────
CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            citext NOT NULL UNIQUE,
  password_hash    text NOT NULL,
  name             text NOT NULL,
  title            text,
  avatar_url       text,
  timezone         text NOT NULL DEFAULT 'UTC',
  locale           text NOT NULL DEFAULT 'en',
  theme            text NOT NULL DEFAULT 'system',
  totp_secret      text,
  totp_enabled     boolean NOT NULL DEFAULT false,
  is_server_admin  boolean NOT NULL DEFAULT false,
  onboarding_done  boolean NOT NULL DEFAULT false,
  last_seen_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
CREATE INDEX users_live_idx ON users (email) WHERE deleted_at IS NULL;

CREATE TABLE sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL UNIQUE,
  user_agent         text,
  ip                 inet,
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE user_push_subscriptions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   text NOT NULL UNIQUE,
  keys       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Workspace (tier 1) ─────────────────────────────────────────────────────
CREATE TABLE workspaces (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name               text NOT NULL,
  slug               citext NOT NULL UNIQUE,
  logo_url           text,
  accent_color       text NOT NULL DEFAULT '#0a6a65',
  owner_id           uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  settings           jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- settings: { modules:{goals:true,...}, ai:{provider:'ollama',chat_model,embed_model},
  --            brand:{name,email_footer}, notifications:{digest:'daily'}, security:{require2fa:false} }
  storage_quota_bytes bigint NOT NULL DEFAULT 107374182400,
  storage_used_bytes  bigint NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz
);

CREATE TABLE workspace_members (
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                workspace_role NOT NULL DEFAULT 'member',
  custom_role_id      uuid,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','invited','suspended')),
  title               text,
  capacity_hours_day  numeric(5,2) NOT NULL DEFAULT 8,
  points_per_sprint   integer NOT NULL DEFAULT 20,
  weekly_schedule     jsonb NOT NULL DEFAULT '{"mon":8,"tue":8,"wed":8,"thu":8,"fri":8,"sat":0,"sun":0}'::jsonb,
  joined_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX wm_user_idx ON workspace_members (user_id);

CREATE TABLE custom_roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  description  text,
  permissions  jsonb NOT NULL DEFAULT '{"space":{},"workspace":[]}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, name)
);
ALTER TABLE workspace_members
  ADD CONSTRAINT wm_custom_role_fk FOREIGN KEY (custom_role_id) REFERENCES custom_roles(id) ON DELETE SET NULL;

CREATE TABLE server_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ── Spaces (tier 2) ────────────────────────────────────────────────────────
CREATE TABLE spaces (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  key          text NOT NULL,
  description  text,
  icon         text NOT NULL DEFAULT 'layers',
  color        text NOT NULL DEFAULT '#0a6a65',
  privacy      privacy_level NOT NULL DEFAULT 'public',
  settings     jsonb NOT NULL DEFAULT '{"modules":{},"statuses":[]}'::jsonb,
  position     integer NOT NULL DEFAULT 0,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  archived_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  UNIQUE (workspace_id, key)
);
CREATE INDEX spaces_ws_idx ON spaces (workspace_id) WHERE deleted_at IS NULL;

CREATE TABLE space_members (
  space_id  uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  perm      permission_level NOT NULL DEFAULT 'edit',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, user_id)
);

-- ── Folders (tier 3, arbitrarily nested) ───────────────────────────────────
CREATE TABLE folders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id         uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  parent_folder_id uuid REFERENCES folders(id) ON DELETE CASCADE,
  name             text NOT NULL,
  path             ltree NOT NULL,
  icon             text,
  color            text,
  privacy          privacy_level,
  settings         jsonb NOT NULL DEFAULT '{}'::jsonb,
  position         integer NOT NULL DEFAULT 0,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
CREATE INDEX folders_space_idx ON folders (space_id) WHERE deleted_at IS NULL;
CREATE INDEX folders_path_gist ON folders USING gist (path);
CREATE INDEX folders_parent_idx ON folders (parent_folder_id);

-- ── Lists (tier 4) ─────────────────────────────────────────────────────────
CREATE TABLE lists (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id       uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  folder_id      uuid REFERENCES folders(id) ON DELETE CASCADE,
  name           text NOT NULL,
  description    text,
  icon           text NOT NULL DEFAULT 'list',
  color          text,
  privacy        privacy_level,
  settings       jsonb NOT NULL DEFAULT '{}'::jsonb,
  status_scope   entity_scope NOT NULL DEFAULT 'space',
  position       integer NOT NULL DEFAULT 0,
  created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  archived_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
CREATE INDEX lists_space_idx ON lists (space_id) WHERE deleted_at IS NULL;
CREATE INDEX lists_folder_idx ON lists (folder_id) WHERE deleted_at IS NULL;

-- ── Custom statuses (per space / folder / list) ────────────────────────────
CREATE TABLE statuses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_type   entity_scope NOT NULL DEFAULT 'space',
  scope_id     uuid NOT NULL,
  name         text NOT NULL,
  color        text NOT NULL DEFAULT '#94a3b8',
  bucket       status_bucket NOT NULL DEFAULT 'not_started',
  position     integer NOT NULL DEFAULT 0,
  is_default   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope_type, scope_id, name)
);
CREATE INDEX statuses_scope_idx ON statuses (scope_type, scope_id, position);

-- ── Sprints ────────────────────────────────────────────────────────────────
CREATE TABLE sprints (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id         uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  folder_id        uuid REFERENCES folders(id) ON DELETE SET NULL,
  name             text NOT NULL,
  goal             text,
  start_date       date NOT NULL,
  end_date         date NOT NULL,
  status           sprint_status NOT NULL DEFAULT 'planned',
  points_committed numeric(8,2) NOT NULL DEFAULT 0,
  points_completed numeric(8,2) NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX sprints_space_idx ON sprints (space_id, start_date DESC);

-- ── Tasks (tier 5, infinitely nested) ──────────────────────────────────────
CREATE TABLE tasks (
  review_state    text CHECK (review_state IN ('approved', 'changes_requested')),
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  primary_list_id   uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  parent_task_id    bigint REFERENCES tasks(id) ON DELETE CASCADE,
  title             text NOT NULL,
  description       jsonb NOT NULL DEFAULT '{"type":"doc","content":[]}'::jsonb,
  description_text  text NOT NULL DEFAULT '',
  status_id         uuid REFERENCES statuses(id) ON DELETE SET NULL,
  priority          task_priority NOT NULL DEFAULT 'none',
  task_type         task_kind NOT NULL DEFAULT 'task',
  start_date        timestamptz,
  due_date          timestamptz,
  date_all_day      boolean NOT NULL DEFAULT false,
  time_estimate     integer,
  time_spent        integer NOT NULL DEFAULT 0,
  sprint_points     numeric(6,2),
  sprint_id         uuid REFERENCES sprints(id) ON DELETE SET NULL,
  custom_id         text,
  position          numeric(20,6) NOT NULL DEFAULT 1000,
  cover_image       text,
  location          jsonb,
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  completed_at      timestamptz,
  closed_at         timestamptz,
  archived          boolean NOT NULL DEFAULT false,
  deleted_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  search            tsvector
);
CREATE INDEX tasks_list_idx       ON tasks (primary_list_id, position) WHERE deleted_at IS NULL AND archived = false;
CREATE INDEX tasks_ws_idx         ON tasks (workspace_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX tasks_parent_idx     ON tasks (parent_task_id) WHERE parent_task_id IS NOT NULL;
CREATE INDEX tasks_status_idx     ON tasks (status_id);
CREATE INDEX tasks_due_idx        ON tasks (due_date) WHERE deleted_at IS NULL AND due_date IS NOT NULL;
CREATE INDEX tasks_sprint_idx     ON tasks (sprint_id);
CREATE INDEX tasks_search_gin     ON tasks USING gin (search);
CREATE INDEX tasks_title_trgm     ON tasks USING gin (title gin_trgm_ops);
CREATE INDEX tasks_open_idx       ON tasks (workspace_id, due_date) WHERE deleted_at IS NULL AND completed_at IS NULL;

-- Tasks in Multiple Lists (TIML): one task record, many homes.
CREATE TABLE task_list_placements (
  task_id    bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  list_id    uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  is_primary boolean NOT NULL DEFAULT false,
  position   numeric(20,6) NOT NULL DEFAULT 1000,
  added_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, list_id)
);
CREATE INDEX tlp_list_idx ON task_list_placements (list_id, position);
CREATE UNIQUE INDEX tlp_one_primary ON task_list_placements (task_id) WHERE is_primary;

CREATE TABLE task_assignees (
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, user_id)
);
CREATE INDEX task_assignees_user_idx ON task_assignees (user_id);

CREATE TABLE task_watchers (
  task_id bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, user_id)
);

CREATE TABLE task_dependencies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id         bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  related_task_id bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  dep_type        dependency_kind NOT NULL DEFAULT 'blocking',
  lag_days        integer NOT NULL DEFAULT 0,
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, related_task_id, dep_type),
  CHECK (task_id <> related_task_id)
);
CREATE INDEX task_deps_related_idx ON task_dependencies (related_task_id);

CREATE TABLE tags (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  color        text NOT NULL DEFAULT '#64748b',
  UNIQUE (workspace_id, name)
);
CREATE TABLE task_tags (
  task_id bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tag_id  uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, tag_id)
);

-- Checklists (tier 6)
CREATE TABLE checklists (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id    bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT 'Checklist',
  position   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE checklist_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checklist_id uuid NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
  content     text NOT NULL,
  resolved    boolean NOT NULL DEFAULT false,
  assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
  position    integer NOT NULL DEFAULT 0,
  resolved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX checklist_items_cl_idx ON checklist_items (checklist_id, position);

-- ── Custom fields ──────────────────────────────────────────────────────────
CREATE TABLE custom_field_defs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_type   entity_scope NOT NULL DEFAULT 'workspace',
  scope_id     uuid,
  name         text NOT NULL,
  field_type   field_type NOT NULL,
  config       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- config: {options:[{id,label,color}], currency:'USD', precision:2, formula:'{a}+{b}',
  --          rollup:{relation:'subtasks',field:'points',agg:'sum'}, ai_prompt, ai_model}
  position     integer NOT NULL DEFAULT 0,
  required     boolean NOT NULL DEFAULT false,
  ai_prompt    text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX cfd_scope_idx ON custom_field_defs (workspace_id, scope_type, scope_id);

CREATE TABLE custom_field_values (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id       bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  field_id      uuid NOT NULL REFERENCES custom_field_defs(id) ON DELETE CASCADE,
  value         jsonb NOT NULL DEFAULT 'null'::jsonb,
  num_value     numeric,
  text_value    text,
  date_value    timestamptz,
  ref_task_ids  bigint[],
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, field_id)
);
CREATE INDEX cfv_task_idx   ON custom_field_values (task_id);
CREATE INDEX cfv_field_idx  ON custom_field_values (field_id);
CREATE INDEX cfv_json_gin   ON custom_field_values USING gin (value jsonb_path_ops);
CREATE INDEX cfv_num_idx    ON custom_field_values (field_id, num_value);
CREATE INDEX cfv_refs_gin   ON custom_field_values USING gin (ref_task_ids);

-- ── Saved views ────────────────────────────────────────────────────────────
CREATE TABLE views (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_type   entity_scope NOT NULL,
  scope_id     uuid NOT NULL,
  name         text NOT NULL,
  view_type    view_kind NOT NULL DEFAULT 'list',
  config       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- config: {filters:[{field,op,value}], sorts:[{field,dir}], group_by, columns:[],
  --          show_subtasks, show_closed, wip_limits:{statusId:number}, calendar_mode,
  --          gantt:{critical_path:true}, workload:{metric:'hours'}, map:{lat,lng,zoom,radius} }
  is_default   boolean NOT NULL DEFAULT false,
  is_shared    boolean NOT NULL DEFAULT true,
  position     integer NOT NULL DEFAULT 0,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE INDEX views_scope_idx ON views (scope_type, scope_id, position);

CREATE TABLE view_user_state (
  view_id  uuid NOT NULL REFERENCES views(id) ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state    jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (view_id, user_id)
);

-- ── Docs / Wikis ───────────────────────────────────────────────────────────
CREATE TABLE docs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id          uuid REFERENCES spaces(id) ON DELETE SET NULL,
  parent_doc_id     uuid REFERENCES docs(id) ON DELETE SET NULL,
  title             text NOT NULL DEFAULT 'Untitled',
  icon              text,
  cover_url         text,
  path              ltree NOT NULL,
  content_state     bytea,
  content_text      text NOT NULL DEFAULT '',
  is_wiki           boolean NOT NULL DEFAULT false,
  verified          boolean NOT NULL DEFAULT false,
  verified_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  verify_expires_at timestamptz,
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz,
  search            tsvector
);
CREATE INDEX docs_ws_idx      ON docs (workspace_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX docs_path_gist   ON docs USING gist (path);
CREATE INDEX docs_search_gin  ON docs USING gin (search);
CREATE INDEX docs_title_trgm  ON docs USING gin (title gin_trgm_ops);

CREATE TABLE doc_versions (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id        uuid NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  label         text,
  content_state bytea,
  content_text  text,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX doc_versions_doc_idx ON doc_versions (doc_id, created_at DESC);

CREATE TABLE doc_links (
  source_doc_id uuid NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  target_doc_id uuid NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  PRIMARY KEY (source_doc_id, target_doc_id)
);

CREATE TABLE whiteboards (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id     uuid REFERENCES spaces(id) ON DELETE SET NULL,
  title        text NOT NULL DEFAULT 'Untitled board',
  scene        jsonb NOT NULL DEFAULT '{"elements":[]}'::jsonb,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);

-- ── Forms & templates ──────────────────────────────────────────────────────
CREATE TABLE forms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  list_id          uuid NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  name             text NOT NULL,
  description      text,
  schema           jsonb NOT NULL DEFAULT '{"fields":[],"logic":[]}'::jsonb,
  settings         jsonb NOT NULL DEFAULT '{}'::jsonb,
  slug             text NOT NULL UNIQUE,
  active           boolean NOT NULL DEFAULT true,
  submissions_count integer NOT NULL DEFAULT 0,
  created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE form_submissions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  form_id         uuid NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  payload         jsonb NOT NULL,
  task_id         bigint REFERENCES tasks(id) ON DELETE SET NULL,
  submitted_email text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE templates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  template_type template_kind NOT NULL,
  name          text NOT NULL,
  description   text,
  icon          text,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ── Chat / SyncUps ─────────────────────────────────────────────────────────
CREATE TABLE channels (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  space_id     uuid REFERENCES spaces(id) ON DELETE SET NULL,
  name         text NOT NULL,
  kind         channel_kind NOT NULL DEFAULT 'channel',
  topic        text,
  is_private   boolean NOT NULL DEFAULT false,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  archived_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX channels_ws_idx ON channels (workspace_id, kind);

CREATE TABLE channel_members (
  channel_id   uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         text NOT NULL DEFAULT 'member',
  last_read_at timestamptz NOT NULL DEFAULT now(),
  muted        boolean NOT NULL DEFAULT false,
  joined_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE messages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id        uuid NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  parent_message_id uuid REFERENCES messages(id) ON DELETE CASCADE,
  author_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  kind              message_kind NOT NULL DEFAULT 'message',
  body              jsonb NOT NULL DEFAULT '{"text":""}'::jsonb,
  body_text         text NOT NULL DEFAULT '',
  task_id           bigint REFERENCES tasks(id) ON DELETE SET NULL,
  edited_at         timestamptz,
  deleted_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_channel_idx ON messages (channel_id, created_at DESC);
CREATE INDEX messages_thread_idx  ON messages (parent_message_id) WHERE parent_message_id IS NOT NULL;
CREATE INDEX messages_body_trgm   ON messages USING gin (body_text gin_trgm_ops);

CREATE TABLE message_reactions (
  message_id uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE call_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id     uuid REFERENCES channels(id) ON DELETE SET NULL,
  started_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  recording_key  text,
  transcript_id  uuid,
  participants   jsonb NOT NULL DEFAULT '[]'::jsonb
);

-- ── Collaboration primitives ───────────────────────────────────────────────
CREATE TABLE comments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type      text NOT NULL,
  entity_id        text NOT NULL,
  parent_comment_id uuid REFERENCES comments(id) ON DELETE CASCADE,
  author_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  body             jsonb NOT NULL DEFAULT '{"type":"doc","content":[]}'::jsonb,
  body_text        text NOT NULL DEFAULT '',
  resolved         boolean NOT NULL DEFAULT false,
  resolved_at      timestamptz,
  resolved_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  assigned_to      uuid REFERENCES users(id) ON DELETE SET NULL,
  anchor           jsonb, -- proofing: {x:0.42,y:0.31,timecode:12.5,page:2}
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
CREATE INDEX comments_entity_idx ON comments (entity_type, entity_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX comments_assigned_idx ON comments (assigned_to) WHERE assigned_to IS NOT NULL AND resolved = false;

CREATE TABLE comment_reactions (
  comment_id uuid NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      text NOT NULL,
  PRIMARY KEY (comment_id, user_id, emoji)
);

CREATE TABLE attachments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type      text NOT NULL,
  entity_id        text NOT NULL,
  uploader_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  storage_key      text NOT NULL,
  filename         text NOT NULL,
  mime_type        text NOT NULL DEFAULT 'application/octet-stream',
  size_bytes       bigint NOT NULL DEFAULT 0,
  width            integer,
  height           integer,
  duration_seconds numeric(10,2),
  thumbnail_key    text,
  meta             jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  deleted_at       timestamptz
);
CREATE INDEX attachments_entity_idx ON attachments (entity_type, entity_id);

CREATE TABLE annotations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attachment_id    uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  comment_id       uuid REFERENCES comments(id) ON DELETE CASCADE,
  number           integer NOT NULL,
  x                numeric(6,4),
  y                numeric(6,4),
  timecode_seconds numeric(10,2),
  page             integer,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE activity_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type  text NOT NULL,
  entity_id    text NOT NULL,
  actor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  verb         text NOT NULL,
  field        text,
  old_value    jsonb,
  new_value    jsonb,
  meta         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activity_entity_idx ON activity_events (entity_type, entity_id, created_at DESC);
CREATE INDEX activity_ws_idx     ON activity_events (workspace_id, created_at DESC);

CREATE TABLE entity_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  source_type  text NOT NULL,
  source_id    text NOT NULL,
  target_type  text NOT NULL,
  target_id    text NOT NULL,
  label        text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id, target_type, target_id)
);

-- ── Notifications / inbox ──────────────────────────────────────────────────
CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          notification_kind NOT NULL,
  title         text NOT NULL,
  body          text,
  entity_type   text,
  entity_id     text,
  actor_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  important     boolean NOT NULL DEFAULT false,
  read_at       timestamptz,
  snoozed_until timestamptz,
  cleared_at    timestamptz,
  emailed_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notif_user_idx ON notifications (user_id, created_at DESC) WHERE cleared_at IS NULL;

-- ── Automations / integrations / API ───────────────────────────────────────
CREATE TABLE automations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_type   entity_scope NOT NULL DEFAULT 'space',
  scope_id     uuid,
  name         text NOT NULL,
  description  text,
  trigger      jsonb NOT NULL,
  conditions   jsonb NOT NULL DEFAULT '[]'::jsonb,
  actions      jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled      boolean NOT NULL DEFAULT true,
  run_count    integer NOT NULL DEFAULT 0,
  last_run_at  timestamptz,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automations_scope_idx ON automations (workspace_id, scope_type, scope_id) WHERE enabled;

CREATE TABLE automation_runs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  automation_id   uuid NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  status          automation_status NOT NULL DEFAULT 'pending',
  trigger_payload jsonb,
  result          jsonb,
  error           text,
  duration_ms     integer,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_agents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  scope_type   entity_scope NOT NULL DEFAULT 'space',
  scope_id     uuid,
  name         text NOT NULL,
  kind         text NOT NULL DEFAULT 'autopilot',
  instructions text NOT NULL DEFAULT '',
  model        text,
  tools        jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled      boolean NOT NULL DEFAULT true,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_agent_runs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  agent_id   uuid NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
  status     job_status NOT NULL DEFAULT 'queued',
  input      jsonb,
  output     jsonb,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhooks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name          text NOT NULL,
  url           text NOT NULL,
  secret        text NOT NULL,
  events        text[] NOT NULL DEFAULT '{}',
  active        boolean NOT NULL DEFAULT true,
  last_status   integer,
  last_fired_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES users(id) ON DELETE CASCADE,
  name         text NOT NULL,
  prefix       text NOT NULL UNIQUE,
  key_hash     text NOT NULL,
  scopes       text[] NOT NULL DEFAULT '{read,write}',
  last_used_at timestamptz,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  action       text NOT NULL,
  entity_type  text,
  entity_id    text,
  before       jsonb,
  after        jsonb,
  ip           inet,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_ws_idx ON audit_logs (workspace_id, created_at DESC);

-- ── Goals & OKRs ───────────────────────────────────────────────────────────
CREATE TABLE goals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name         text NOT NULL,
  description  text,
  owner_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  due_date     date,
  color        text NOT NULL DEFAULT '#0a6a65',
  privacy      privacy_level NOT NULL DEFAULT 'public',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz
);
CREATE TABLE goal_targets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  goal_id       uuid NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  name          text NOT NULL,
  target_type   goal_target_type NOT NULL DEFAULT 'number',
  start_value   numeric(18,2) NOT NULL DEFAULT 0,
  target_value  numeric(18,2) NOT NULL DEFAULT 100,
  current_value numeric(18,2) NOT NULL DEFAULT 0,
  unit          text,
  source        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE goal_links (
  goal_target_id uuid NOT NULL REFERENCES goal_targets(id) ON DELETE CASCADE,
  entity_type    text NOT NULL,
  entity_id      text NOT NULL,
  PRIMARY KEY (goal_target_id, entity_type, entity_id)
);

-- ── Time tracking ──────────────────────────────────────────────────────────
CREATE TABLE time_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id          bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz,
  duration_seconds integer NOT NULL DEFAULT 0,
  billable         boolean NOT NULL DEFAULT true,
  notes            text,
  source           text NOT NULL DEFAULT 'timer',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX time_task_idx   ON time_entries (task_id);
CREATE INDEX time_user_idx   ON time_entries (user_id, started_at DESC);
CREATE UNIQUE INDEX time_one_running ON time_entries (user_id) WHERE ended_at IS NULL;

-- ── Recurring tasks ────────────────────────────────────────────────────────
CREATE TABLE recurring_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE UNIQUE,
  rrule       text NOT NULL,
  mode        text NOT NULL DEFAULT 'on_complete' CHECK (mode IN ('on_schedule','on_complete')),
  timezone    text NOT NULL DEFAULT 'UTC',
  next_run_at timestamptz,
  last_run_at timestamptz,
  run_count   integer NOT NULL DEFAULT 0,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recurring_due_idx ON recurring_rules (next_run_at) WHERE active;

-- ── AI: credentials, threads, embeddings, jobs ─────────────────────────────
CREATE TABLE ai_credentials (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider     ai_provider NOT NULL,
  api_key_enc  text,
  base_url     text,
  chat_model   text,
  embed_model  text,
  is_default   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider)
);

CREATE TABLE ai_threads (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        text NOT NULL DEFAULT 'New chat',
  context      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ai_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id  uuid NOT NULL REFERENCES ai_threads(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('system','user','assistant','tool')),
  content    text NOT NULL,
  citations  jsonb NOT NULL DEFAULT '[]'::jsonb,
  tokens     integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_messages_thread_idx ON ai_messages (thread_id, created_at);

CREATE TABLE ai_embeddings (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type  text NOT NULL,
  entity_id    text NOT NULL,
  chunk_index  integer NOT NULL DEFAULT 0,
  content      text NOT NULL,
  embedding    vector(768),
  metadata     jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_type, entity_id, chunk_index)
);
CREATE INDEX ai_embed_hnsw ON ai_embeddings USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
CREATE INDEX ai_embed_ws_idx ON ai_embeddings (workspace_id, entity_type);

CREATE TABLE ai_field_jobs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  field_id   uuid NOT NULL REFERENCES custom_field_defs(id) ON DELETE CASCADE,
  task_id    bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  status     job_status NOT NULL DEFAULT 'queued',
  output     jsonb,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (field_id, task_id)
);

CREATE TABLE transcriptions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type      text NOT NULL,
  entity_id        text NOT NULL,
  language         text,
  duration_seconds numeric(10,2),
  text             text,
  segments         jsonb NOT NULL DEFAULT '[]'::jsonb,
  speaker_map      jsonb NOT NULL DEFAULT '{}'::jsonb,
  model            text,
  status           job_status NOT NULL DEFAULT 'queued',
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- ── Git / email / calendar integrations ────────────────────────────────────
CREATE TABLE git_integrations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider        integration_provider NOT NULL,
  repository      text NOT NULL,
  webhook_secret  text NOT NULL,
  access_token_enc text,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, repository)
);
CREATE TABLE git_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider     integration_provider NOT NULL,
  repository   text NOT NULL,
  task_id      bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('branch','commit','pr','issue')),
  external_id  text NOT NULL,
  title        text,
  url          text,
  state        text,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, repository, kind, external_id)
);

CREATE TABLE email_accounts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address      text NOT NULL,
  imap_host    text NOT NULL,
  imap_port    integer NOT NULL DEFAULT 993,
  imap_secure  boolean NOT NULL DEFAULT true,
  smtp_host    text NOT NULL,
  smtp_port    integer NOT NULL DEFAULT 587,
  smtp_secure  boolean NOT NULL DEFAULT false,
  username     text NOT NULL,
  password_enc text NOT NULL,
  routing      jsonb NOT NULL DEFAULT '{}'::jsonb,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE email_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  message_id   text,
  thread_key   text,
  direction    email_direction NOT NULL,
  from_addr    text NOT NULL,
  to_addrs     text[] NOT NULL DEFAULT '{}',
  subject      text,
  body_text    text,
  body_html    text,
  task_id      bigint REFERENCES tasks(id) ON DELETE SET NULL,
  channel_id   uuid REFERENCES channels(id) ON DELETE SET NULL,
  raw_key      text,
  received_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_thread_idx ON email_messages (thread_key, received_at DESC);

CREATE TABLE calendar_integrations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider     text NOT NULL,
  feed_url     text,
  ics_token    text UNIQUE,
  sync_cursor  text,
  external_calendar_id text,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE share_links (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  entity_type  text NOT NULL,
  entity_id    text NOT NULL,
  token        text NOT NULL UNIQUE,
  permission   permission_level NOT NULL DEFAULT 'view',
  expires_at   timestamptz,
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE backup_jobs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       backup_kind NOT NULL,
  status     job_status NOT NULL DEFAULT 'queued',
  path       text,
  size_bytes bigint,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error      text,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL
);

-- ── Convenience indexes for RBAC lookups ───────────────────────────────────
CREATE INDEX lists_ws_live_idx ON lists (workspace_id) WHERE deleted_at IS NULL;
CREATE INDEX statuses_ws_idx   ON statuses (workspace_id);
