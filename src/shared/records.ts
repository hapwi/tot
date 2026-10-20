/** Rows owned by Tot. T3 execution identities stay in their source records. */
export interface WorkRow {
  id: string;
  project_id: string;
  coordinator_id: string;
  request: string;
  prompt: string;
  status: string;
  thread_id: string | null;
  run_id: string | null;
  message_id: string | null;
  credential_id: string | null;
  result: string | null;
  error: string | null;
  activity: string;
  created_at: string;
  updated_at: string;
}
export interface MessageRow {
  id: string;
  project_id: string;
  role: string;
  text: string;
  work_id: string | null;
  created_at: string;
}
export interface CoordinatorRow {
  id: string;
  project_id: string;
  selection: string;
  title: string;
  thread_id: string | null;
  launch_state: string;
}
export interface KnowledgeRow {
  project_id: string;
  text: string;
  updated_at: string;
  details: string;
}
export interface Tables {
  work: WorkRow;
  messages: MessageRow;
  coordinators: CoordinatorRow;
  knowledge: KnowledgeRow;
}
