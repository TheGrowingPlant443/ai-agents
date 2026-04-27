import type {
  ApprovalOutcome,
  AuditEventType,
  ProposalKind,
  ProviderId,
  ProviderKind,
  ReviewOutcome,
  RiskLevel,
  TaskComplexity,
  TaskPriority,
  TaskRunStatus,
  TaskStatus
} from "./enums";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface Timestamped {
  createdAt: string;
  updatedAt: string;
}

export interface Project extends Timestamped {
  id: string;
  name: string;
  goal: string;
  rootPath: string;
  defaultBoardId: string;
  gitEnabled: boolean;
  paused: boolean;
}

export interface Board extends Timestamped {
  id: string;
  projectId: string;
  name: string;
}

export interface TaskDependency {
  id: string;
  taskId: string;
  dependsOnTaskId: string;
  state: "waiting" | "completed" | "partially_completed" | "changed" | "blocked";
  createdAt: string;
  updatedAt: string;
}

export interface TaskHistoryEntry {
  at: string;
  actor: string;
  type: string;
  summary: string;
}

export interface TaskCard extends Timestamped {
  id: string;
  boardId: string;
  projectId: string;
  parentTaskId?: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  complexity: TaskComplexity;
  assignedAgentRoleId?: string | null;
  assignedProviderConnectionId?: string | null;
  createdBy: string;
  acceptanceCriteria: string[];
  relevantFiles: string[];
  requiredTools: string[];
  toolPermissions: string[];
  safetyLimits: string[];
  agentNotes: string[];
  reviewComments: string[];
  testResults: string[];
  securityConcerns: string[];
  architectureDecisionStatus: "not_required" | "needed" | "requested" | "decided";
  creativeDecisionStatus: "not_required" | "needed" | "requested" | "decided";
  humanApprovalStatus: "not_required" | "requested" | "approved" | "rejected";
  linkedSubtaskIds: string[];
  createdFollowUpTaskIds: string[];
  relatedTaskIds: string[];
  blockedByTaskIds: string[];
  dependencyIds: string[];
  history: TaskHistoryEntry[];
}

export interface AgentRole extends Timestamped {
  id: string;
  projectId: string;
  name: string;
  roleType:
    | "manager"
    | "local_worker"
    | "cloud_worker"
    | "reviewer"
    | "architecture"
    | "security"
    | "documentation"
    | "testing";
  prompt: string;
  defaultProviderId: ProviderId;
  defaultProviderConnectionId?: string | null;
}

export interface ProviderCapability {
  id: string;
  label: string;
  planning: boolean;
  execution: boolean;
  review: boolean;
  guardedTools: boolean;
  supportsDirectChat: boolean;
}

export interface ProviderConnection extends Timestamped {
  id: string;
  providerId: ProviderId;
  kind: ProviderKind;
  accountLabel: string;
  authHealth: "unknown" | "healthy" | "degraded" | "missing" | "error";
  executablePath?: string | null;
  baseUrl?: string | null;
  lastVerifiedAt?: string | null;
  capabilities: ProviderCapability[];
  metadata: Record<string, JsonValue>;
}

export interface ProviderDetection {
  providerId: ProviderId;
  available: boolean;
  executablePath?: string | undefined;
  version?: string | undefined;
  health: ProviderConnection["authHealth"];
  message: string;
  capabilities: ProviderCapability[];
}

export interface TaskRunEvent {
  id: string;
  runId: string;
  at: string;
  type: "log" | "tool_proposal" | "provider_output" | "status" | "error";
  message: string;
  data?: Record<string, JsonValue>;
}

export interface TaskRun extends Timestamped {
  id: string;
  taskId: string;
  projectId: string;
  providerConnectionId?: string | null;
  agentRoleId?: string | null;
  status: TaskRunStatus;
  startedAt?: string | null;
  completedAt?: string | null;
  events: TaskRunEvent[];
  artifactIds: string[];
}

export interface ActionProposal extends Timestamped {
  id: string;
  projectId: string;
  taskId?: string | null;
  runId?: string | null;
  kind: ProposalKind;
  summary: string;
  command?: string | null;
  cwd?: string | null;
  targetPath?: string | null;
  payload?: Record<string, JsonValue> | undefined;
  requestedBy: string;
  riskLevel: RiskLevel;
  outcome: ApprovalOutcome;
  rationale: string;
}

export interface ApprovalDecision extends Timestamped {
  id: string;
  proposalId: string;
  outcome: ApprovalOutcome;
  decidedBy: "policy" | "local_model" | "cloud_model" | "human";
  rationale: string;
}

export interface ReviewRecord extends Timestamped {
  id: string;
  taskId: string;
  runId?: string | null;
  reviewerRoleId?: string | null;
  providerConnectionId?: string | null;
  outcome: ReviewOutcome;
  comments: string[];
  newTaskSuggestions: PlannedTaskInput[];
}

export interface Artifact extends Timestamped {
  id: string;
  projectId: string;
  taskId?: string | null;
  runId?: string | null;
  kind: "diff" | "file" | "log" | "render" | "document" | "metadata";
  name: string;
  path?: string | null;
  content?: string | null;
  metadata: Record<string, JsonValue>;
}

export interface AuditEvent {
  id: string;
  projectId?: string | null;
  taskId?: string | null;
  type: AuditEventType;
  at: string;
  actor: string;
  message: string;
  data: Record<string, JsonValue>;
}

export interface WorkspaceSnapshot extends Timestamped {
  id: string;
  projectId: string;
  taskId?: string | null;
  kind: "git_worktree" | "folder_snapshot";
  path: string;
  gitBranch?: string | null;
  metadata: Record<string, JsonValue>;
}

export interface PlannedTaskInput {
  title: string;
  description: string;
  priority?: TaskPriority;
  complexity: TaskComplexity;
  acceptanceCriteria: string[];
  requiredTools?: string[];
  relevantFiles?: string[];
  dependsOnTitles?: string[];
  architectureDecisionRequired?: boolean;
  creativeDecisionRequired?: boolean;
}

export interface BoardState {
  project: Project;
  board: Board;
  tasks: TaskCard[];
  dependencies: TaskDependency[];
  roles: AgentRole[];
  providers: ProviderConnection[];
  runs: TaskRun[];
  proposals: ActionProposal[];
  reviews: ReviewRecord[];
}

export interface ProviderSession {
  id: string;
  providerId: ProviderId;
  model?: string | undefined;
  taskId?: string | undefined;
}

export interface ProviderRunRequest {
  session: ProviderSession;
  prompt: string;
  systemPrompt?: string;
  context?: Record<string, JsonValue>;
}

export interface ProviderRunChunk {
  type:
    | "started"
    | "text"
    | "tool_request"
    | "command"
    | "file_change"
    | "approval_request"
    | "process_output"
    | "provider_event"
    | "reasoning"
    | "completed"
    | "error";
  content?: string;
  data?: Record<string, JsonValue>;
}

export interface ChatRunRequest {
  providerConnectionId: string;
  prompt: string;
  model?: string | undefined;
  projectId?: string | null | undefined;
  workspaceRoot?: string | null | undefined;
  messages?: ChatHistoryMessage[] | undefined;
}

export interface ChatExecuteCommandRequest {
  providerConnectionId: string;
  command: string;
  model?: string | undefined;
  projectId?: string | null | undefined;
  workspaceRoot?: string | null | undefined;
  messages?: ChatHistoryMessage[] | undefined;
}

export interface AgentWorkspaceRequest {
  projectId: string;
  agentId: string;
  agentName: string;
  variant?: "normal" | "reviewer" | undefined;
}

export interface AgentWorkspaceInfo {
  projectId: string;
  projectRoot: string;
  workspaceRoot: string;
  branchName?: string | undefined;
  gitEnabled: boolean;
  reviewer: boolean;
  message: string;
}

export interface ChatRunResponse {
  providerConnectionId: string;
  providerId: ProviderId;
  model?: string | undefined;
  output: string;
  chunks: ProviderRunChunk[];
}

export interface ChatHistoryMessage {
  role: "user" | "model" | "system";
  content: string;
}

export interface ProviderDriver {
  id: ProviderId;
  label: string;
  detect(): Promise<ProviderDetection>;
  connect(accountLabel?: string): Promise<ProviderConnection>;
  verify(connection: ProviderConnection): Promise<ProviderDetection>;
  listModels(connection: ProviderConnection): Promise<string[]>;
  startSession(connection: ProviderConnection, task?: TaskCard): Promise<ProviderSession>;
  streamRun(request: ProviderRunRequest): AsyncGenerator<ProviderRunChunk>;
  cancel(sessionId: string): Promise<void>;
  capabilities(): ProviderCapability[];
}
