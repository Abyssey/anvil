export type RunMode = "ask" | "approve" | "plan" | "auto";
export type PermissionMode = "approve" | "auto";
export type WorkspaceKind = "local" | "worktree";
export type WorktreeDeleteChoice = "keep" | "remove";
export type WorktreeMergeStrategy = "squash" | "merge";
export type SessionStatus = "idle" | "running" | "awaiting_approval" | "error";
export type SessionAttentionKind = "completed" | "awaiting_approval" | "error";
export type VerificationStamp = "passed" | "failed" | "none" | "not_needed";
export type ResumeDecision = "approve" | "approve_session" | "deny" | "revise" | "answer" | "skip";

export interface ToolCallRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  output: string;
  status: string;
  subagent?: string | null;
  parent_id?: string | null;
  duration_ms?: number | null;
}

export interface ModelStepMetric {
  step_index: number;
  duration_ms: number;
  input_tokens: number;
  output_tokens: number;
  has_thinking: boolean;
  thinking?: string;
  tool_names: string[];
  tool_call_ids?: string[];
  subagent?: string | null;
}

export interface TurnTrace {
  duration_ms: number;
  input_tokens: number;
  output_tokens: number;
  steps: ModelStepMetric[];
}

export interface CompactionMetadata {
  before_tokens: number;
  after_tokens: number;
  compacted_messages: number;
  focus?: string | null;
}

export interface MessageAttachment {
  id: string;
  kind?: "image" | "text";
  filename: string;
  mime_type: string;
  size_bytes: number;
  url: string;
}

export interface PendingAttachment {
  localId: string;
  kind: "image" | "text";
  filename: string;
  previewUrl: string | null;
  uploading: boolean;
  uploaded?: MessageAttachment;
  error?: string;
}

export interface SendMessageExtras {
  attachments?: MessageAttachment[];
  mentionedPaths?: string[];
  reviewSourceSessionId?: string | null;
  explicitMode?: RunMode;
}

export interface MentionCandidate {
  path: string;
  kind: "file" | "dir";
  size_bytes?: number | null;
}

export interface BtwState {
  sessionId: string;
  question: string;
  thinking: string;
  answer: string;
  isStreaming: boolean;
  error: string | null;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  thinking: string;
  tool_calls: ToolCallRecord[];
  checkpoint_id?: string | null;
  changed_files?: string[];
  verification_stamp?: VerificationStamp | null;
  trace?: TurnTrace | null;
  compaction?: CompactionMetadata | null;
  attachments?: MessageAttachment[];
  mentioned_paths?: string[];
  review_source_session_id?: string | null;
  created_at: string;
}

export interface CompactSessionResponse {
  session: Session;
  summary_message: ChatMessage;
  before_tokens: number;
  after_tokens: number;
  compacted_messages: number;
  focus?: string | null;
}

export interface QuestionOption {
  label: string;
  description?: string | null;
  recommended?: boolean;
}

export interface UserQuestionItem {
  question: string;
  options: QuestionOption[];
}

export interface QuestionAnswer {
  question: string;
  selected_option?: string | null;
  custom_text?: string | null;
  skipped?: boolean;
}

export interface PendingInterrupt {
  kind: "plan_review" | "file_approval" | "shell_approval" | "mcp_tool_approval" | "user_question";
  summary: string;
  artifact_kind?: string | null;
  command?: string | null;
  workspace?: string | null;
  reason?: string | null;
  questions?: UserQuestionItem[];
}

export interface Session {
  id: string;
  project_id?: string | null;
  title: string;
  workspace_path: string;
  workspace_kind?: WorkspaceKind;
  source_workspace_path?: string | null;
  worktree_branch?: string | null;
  worktree_base_commit?: string | null;
  mode: RunMode;
  status: SessionStatus;
  is_pinned?: boolean;
  pending_interrupt: PendingInterrupt | null;
  created_at: string;
  updated_at: string;
}

export interface SessionNotice {
  kind: "workspace_busy";
  blocking_session_id?: string;
  workspace_path?: string;
}

export interface PendingWorktreeDelete {
  sessionId: string;
  sessionTitle: string;
  branch: string;
  worktreePath: string;
  changedFiles: number;
  ahead: number;
}

export interface WorktreeMergePreview {
  branch: string;
  target_branch: string;
  target_path: string;
  uncommitted_files: string[];
  ahead_commits: number;
  behind_commits: number;
  target_dirty: boolean;
  has_conflicts: boolean;
  conflict_files: string[];
  diff_stat: string;
  can_merge: boolean;
  suggested_commit_message: string;
}

export interface WorktreeMergeResponse {
  session: Session;
  merged_commit: string;
  target_branch: string;
  strategy: WorktreeMergeStrategy;
  cleaned_up: boolean;
}

export interface SessionDetail {
  session: Session;
  messages: ChatMessage[];
  has_more_messages?: boolean;
}

export interface RevertSessionResponse {
  session: Session;
  messages: ChatMessage[];
  has_more_messages: boolean;
  reverted_files: string[];
  rewound_user_prompt: string | null;
}

export interface MessagePageResponse {
  messages: ChatMessage[];
  has_more: boolean;
}

export interface StreamEvent {
  event: string;
  data: Record<string, unknown>;
}

export interface QueuedPrompt {
  id: string;
  content: string;
  pinnedSkills: string[];
  createdAt: string;
}

export interface SteerSessionResponse {
  accepted: boolean;
  steer_id: string;
  session_id: string;
}

export interface StreamingAssistantDraft {
  content: string;
  thinking: string;
  toolCalls: ToolCallRecord[];
  steps?: ModelStepMetric[];
  stepThinkingCursor?: number;
  startedAtMs?: number;
  textSplitAfterIndices?: number[];
  hasTrailingAssistantText?: boolean;
}

export interface SessionStreamEntry {
  streamingAssistant: StreamingAssistantDraft;
  localMessages: ChatMessage[];
  startedAtMs: number;
}

export interface ForkSessionResponse {
  session: Session;
  messages: ChatMessage[];
  has_more_messages: boolean;
}

export interface ReviewSessionResponse {
  session: Session;
  source_session_id: string;
  review_prompt: string;
  dirty_file_count: number;
}
