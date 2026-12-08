export type ViewType =
  | 'list' | 'board' | 'table' | 'calendar' | 'gantt' | 'timeline'
  | 'workload' | 'box' | 'mindmap' | 'map' | 'activity' | 'embed';

export interface User {
  id: string;
  name: string;
  email: string;
  avatar_url?: string | null;
  title?: string | null;
  color?: string;
  capacity_hours_day?: number;
  role?: string;
  assigned_role_id?: string | null;
  status?: 'active' | 'invited' | 'suspended';
}

export interface Status {
  id: string;
  name: string;
  color: string;
  bucket: 'not_started' | 'active' | 'done' | 'closed';
  position: number;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
}

export interface ChecklistItem {
  id: string;
  content: string;
  resolved: boolean;
  assignee_id?: string | null;
  position?: number;
}

export interface Checklist {
  id: string;
  title: string;
  items: ChecklistItem[];
}

export interface CustomFieldDef {
  id: string;
  name: string;
  field_type: string;
  config: Record<string, any>;
  position: number;
  required?: boolean;
  ai_prompt?: string | null;
  scope_type?: string;
  scope_id?: string | null;
}

export interface CustomFieldValue {
  field_id: string;
  name: string;
  field_type: string;
  config: Record<string, any>;
  position: number;
  value: any;
}

export interface Task {
  canManage?: boolean;
  review_state?: 'approved' | 'changes_requested' | null;
  review_note?: string | null;
  canEdit?: boolean;
  id: number;
  custom_id?: string | null;
  title: string;
  description?: any;
  description_text?: string;
  status_id?: string | null;
  status_name?: string | null;
  status_color?: string | null;
  status_bucket?: string | null;
  priority: string;
  task_type: string;
  start_date?: string | null;
  due_date?: string | null;
  date_all_day?: boolean;
  time_estimate?: number | null;
  time_spent?: number;
  sprint_points?: number | null;
  sprint_id?: string | null;
  parent_task_id?: number | null;
  primary_list_id: string;
  list_name?: string | null;
  space_id?: string | null;
  space_name?: string | null;
  folder_id?: string | null;
  position?: number;
  cover_image?: string | null;
  location?: { lat: number; lng: number; address?: string } | null;
  completed_at?: string | null;
  archived?: boolean;
  created_at?: string;
  updated_at?: string;
  assignees: Array<{ user_id: string; name?: string; email?: string; avatar_url?: string | null }>;
  tags: Tag[];
  customValues?: Record<string, any>;
  customFields?: CustomFieldValue[];
  checklists?: Checklist[];
  subtasks?: Array<Partial<Task> & { id: number; title: string; child_count?: number }>;
  placements?: Array<{ list_id: string; name: string; is_primary: boolean; space_id?: string }>;
  dependencies?: Array<{ id: string; related_task_id: number; dep_type: string; related_title?: string; related_due?: string | null }>;
  attachments?: Attachment[];
  checklist?: { total: number; resolved: number } | null;
  timeTracked?: number;
  time_tracked?: number;
  commentCount?: number;
  subtask_count?: number;
  assignee_count?: number;
  fieldDefs?: CustomFieldDef[];
  comments?: Comment[];
  activity?: ActivityEvent[];
}

export interface Comment {
  id: string;
  entity_type: string;
  entity_id: string;
  author_id?: string;
  author_name?: string;
  author_avatar?: string | null;
  body_text: string;
  resolved: boolean;
  assigned_to?: string | null;
  created_at: string;
  reactions?: Array<{ emoji: string; userId: string }>;
  anchor?: { x?: number; y?: number; timecode?: number; page?: number } | null;
}

export interface Attachment {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  url?: string;
  storage_key?: string;
  duration_seconds?: number | null;
  created_at?: string;
}

export interface ActivityEvent {
  id: number | string;
  entity_type: string;
  entity_id: string;
  actor_id?: string | null;
  actor_name?: string;
  verb: string;
  field?: string;
  old_value?: any;
  new_value?: any;
  created_at: string;
}

export interface ViewConfig {
  filters?: Array<{ field: string; op: string; value?: any }>;
  sorts?: Array<{ field: string; dir: 'asc' | 'desc' }>;
  group_by?: string;
  columns?: string[];
  show_subtasks?: boolean;
  show_closed?: boolean;
  wip_limits?: Record<string, number>;
  calendar_mode?: 'day' | '4day' | 'week' | 'month';
  workload?: { metric?: 'hours' | 'points' | 'count' };
  map?: { lat: number; lng: number; zoom: number };
  subview?: ViewType;
}

export interface SavedView {
  id: string;
  name: string;
  view_type: ViewType;
  config: ViewConfig;
  is_default?: boolean;
  scope_type?: string;
  scope_id?: string;
}

export interface List {
  id: string;
  space_id: string;
  folder_id?: string | null;
  name: string;
  icon?: string;
  color?: string | null;
  statuses: Status[];
  open_tasks?: number;
  total_tasks?: number;
}

export interface Folder {
  id: string;
  space_id: string;
  parent_folder_id?: string | null;
  name: string;
  icon?: string | null;
  color?: string | null;
  lists?: List[];
}

export interface Space {
  space_perm?: 'view' | 'comment' | 'edit' | 'full' | null;
  id: string;
  name: string;
  key: string;
  icon: string;
  color: string;
  privacy: string;
  description?: string | null;
  folders: Folder[];
  lists: List[];
  list_count?: number;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  accent_color?: string;
  role?: string;
  settings?: Record<string, any>;
  storage_used_bytes?: number;
  storage_quota_bytes?: number;
}

export interface TreeResponse {
  spaces: Space[];
  docs: Array<{ id: string; parent_doc_id?: string | null; title: string; icon?: string | null; verified?: boolean; is_wiki?: boolean; updated_at?: string }>;
  channels: Array<{ id: string; name: string; kind: string; is_private: boolean }>;
}

export interface Doc {
  id: string;
  parent_doc_id?: string | null;
  title: string;
  icon?: string | null;
  cover_url?: string | null;
  is_wiki?: boolean;
  verified?: boolean;
  verify_expires_at?: string | null;
  content_text?: string;
  content_state?: string | null;
  updated_at?: string;
  space_id?: string | null;
  children?: Array<{ id: string; title: string; icon?: string | null }>;
  backlinks?: Array<{ id: string; title: string }>;
}

export interface Channel {
  id: string;
  name: string;
  kind: string;
  topic?: string | null;
  is_private?: boolean;
  unread?: number;
  member_count?: number;
  last_message?: { body_text: string; created_at: string; author: string } | null;
}

export interface Message {
  id: string;
  channel_id: string;
  parent_message_id?: string | null;
  author_id?: string;
  author_name?: string;
  body_text: string;
  task_id?: number | null;
  task_title?: string | null;
  task_custom_id?: string | null;
  reactions?: Array<{ emoji: string; userId: string }>;
  reply_count?: number;
  created_at: string;
  edited_at?: string | null;
}

export interface Goal {
  id: string;
  name: string;
  description?: string | null;
  owner_name?: string;
  due_date?: string | null;
  color: string;
  progress: number;
  targets: Array<{
    id: string; name: string; target_type: string;
    start_value: number; target_value: number; current_value: number; unit?: string | null;
  }>;
}

export interface Sprint {
  id: string;
  name: string;
  goal?: string;
  start_date: string;
  end_date: string;
  status: 'planned' | 'active' | 'completed';
  points_committed: number;
  points_completed: number;
  task_count?: number;
}

export interface WorkloadMember {
  userId: string;
  name: string;
  avatarUrl?: string | null;
  role: string;
  taskCount: number;
  points: number;
  estimateMinutes: number;
  capacityMinutes: number;
  utilization: number;
  tasks: Task[];
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body?: string | null;
  important: boolean;
  read_at?: string | null;
  snoozed_until?: string | null;
  entity_type?: string | null;
  entity_id?: string | null;
  actor_name?: string;
  created_at: string;
}

export interface DashboardWidget {
  id: string;
  type: 'bar' | 'line' | 'pie' | 'donut' | 'area' | 'kpi' | 'table' | 'ai' | 'text' | 'chart-list';
  title: string;
  span: 1 | 2 | 3 | 4;
  metric?: string;
  groupBy?: string;
  dataset?: string;
}

export interface SearchResults {
  tasks: Array<Partial<Task> & { id: number; title: string }>;
  docs: Array<{ id: string; title: string; icon?: string | null; verified?: boolean }>;
  people: User[];
  channels: Array<{ id: string; name: string; kind: string }>;
}

export interface TimeEntry {
  id: string;
  task_id: number;
  task_title?: string | null;
  task_custom_id?: string | null;
  user_id: string;
  user_name?: string | null;
  duration_seconds: number;
  billable: boolean;
  started_at: string;
  ended_at?: string | null;
  notes?: string | null;
  source?: string;
}

export interface Whiteboard {
  id: string;
  title: string;
  space_id?: string | null;
  scene?: any;
  updated_at?: string;
}

export interface Automation {
  id: string;
  name: string;
  trigger: { event?: string; [key: string]: any };
  conditions?: Array<{ field: string; op: string; value?: any }>;
  actions: Array<{ type: string; [key: string]: any }>;
  enabled: boolean;
  created_at?: string;
  created_by_name?: string;
  total_runs?: number;
}

export interface AiAgent {
  id: string;
  name: string;
  kind: string;
  instructions: string;
  model?: string | null;
  tools?: string[];
  enabled?: boolean;
  created_at?: string;
}

export interface CallSession {
  id: string;
  workspace_id?: string;
  channel_id?: string | null;
  started_by?: string | null;
  started_at: string;
  ended_at?: string | null;
  recording_key?: string | null;
  participants?: Array<{ userId: string; joinedAt: string }>;
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface AiSource {
  entityType: string;
  entityId: string;
  title: string;
  excerpt: string;
  score: number;
}
