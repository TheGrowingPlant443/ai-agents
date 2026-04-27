export const taskStatuses = [
  "backlog",
  "ready",
  "in_progress",
  "review",
  "needs_changes",
  "blocked",
  "waiting_for_dependency",
  "needs_cloud_decision",
  "needs_human_approval",
  "done"
] as const;

export const taskComplexities = ["simple", "average", "complex", "difficult"] as const;

export const taskPriorities = ["low", "normal", "high", "urgent"] as const;

export const providerIds = ["codex", "claude", "gemini", "ollama"] as const;

export const providerKinds = ["cloud_account", "local"] as const;

export const taskRunStatuses = [
  "planned",
  "queued",
  "running",
  "review",
  "blocked",
  "completed",
  "failed",
  "cancelled"
] as const;

export const proposalKinds = ["file_write", "file_delete", "shell_run", "git", "tool", "decision"] as const;

export const riskLevels = ["safe", "low", "medium", "high", "extreme"] as const;

export const approvalOutcomes = [
  "auto_approved",
  "needs_local_model_approval",
  "needs_cloud_decision",
  "needs_human_approval",
  "blocked"
] as const;

export const reviewOutcomes = ["approved", "changes_requested"] as const;

export const auditEventTypes = [
  "project.created",
  "board.created",
  "task.created",
  "task.updated",
  "task.started",
  "task.completed",
  "task.reviewed",
  "task.blocked",
  "dependency.updated",
  "provider.detected",
  "provider.verified",
  "chat.message",
  "agent.workspace",
  "agent.workspace.open_vscode",
  "proposal.created",
  "proposal.decided",
  "run.created",
  "run.event",
  "manager.planned",
  "scheduler.dispatched",
  "system.recovered"
] as const;

export type TaskStatus = (typeof taskStatuses)[number];
export type TaskComplexity = (typeof taskComplexities)[number];
export type TaskPriority = (typeof taskPriorities)[number];
export type ProviderId = (typeof providerIds)[number];
export type ProviderKind = (typeof providerKinds)[number];
export type TaskRunStatus = (typeof taskRunStatuses)[number];
export type ProposalKind = (typeof proposalKinds)[number];
export type RiskLevel = (typeof riskLevels)[number];
export type ApprovalOutcome = (typeof approvalOutcomes)[number];
export type ReviewOutcome = (typeof reviewOutcomes)[number];
export type AuditEventType = (typeof auditEventTypes)[number];
