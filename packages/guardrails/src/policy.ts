import type { ActionProposal, ApprovalOutcome, ProposalKind, RiskLevel } from "@ai-team/contracts";
import { isAllowlistedCommand, matchesDangerousCommand, requiresHumanApprovalForCommand } from "./commandPolicy";
import { isInsideWorkspace, isSystemPath } from "./pathPolicy";

export interface ProposedActionInput {
  id: string;
  projectId: string;
  taskId?: string | null | undefined;
  runId?: string | null | undefined;
  kind: ProposalKind;
  summary: string;
  command?: string | null | undefined;
  cwd?: string | null | undefined;
  targetPath?: string | null | undefined;
  payload?: Record<string, unknown> | undefined;
  requestedBy: string;
  workspaceRoot: string;
}

export interface GuardrailDecision {
  riskLevel: RiskLevel;
  outcome: ApprovalOutcome;
  rationale: string;
}

const cloudDecisionTerms = [
  "architecture",
  "security design",
  "permission system",
  "financial",
  "investment",
  "creative direction",
  "state management",
  "database structure",
  "authentication",
  "migration strategy"
];

export function evaluateAction(input: ProposedActionInput): GuardrailDecision {
  if (input.kind === "decision") {
    return evaluateDecision(input.summary);
  }

  if (input.kind === "file_delete") {
    return evaluateFileDelete(input);
  }

  if (input.kind === "file_write") {
    return evaluateFileWrite(input);
  }

  if (input.kind === "shell_run" || input.kind === "git") {
    return evaluateCommand(input);
  }

  if (input.targetPath && !isInsideWorkspace(input.targetPath, input.workspaceRoot)) {
    return {
      riskLevel: isSystemPath(input.targetPath) ? "extreme" : "high",
      outcome: isSystemPath(input.targetPath) ? "blocked" : "needs_human_approval",
      rationale: "The requested tool action targets a path outside the project workspace."
    };
  }

  return {
    riskLevel: "low",
    outcome: "auto_approved",
    rationale: "The tool action is project-local and does not match a dangerous policy rule."
  };
}

export function toActionProposal(input: ProposedActionInput, decision: GuardrailDecision): ActionProposal {
  const now = new Date().toISOString();
  const proposal: ActionProposal = {
    id: input.id,
    projectId: input.projectId,
    taskId: input.taskId ?? null,
    runId: input.runId ?? null,
    kind: input.kind,
    summary: input.summary,
    command: input.command ?? null,
    cwd: input.cwd ?? null,
    targetPath: input.targetPath ?? null,
    requestedBy: input.requestedBy,
    riskLevel: decision.riskLevel,
    outcome: decision.outcome,
    rationale: decision.rationale,
    createdAt: now,
    updatedAt: now
  };
  if (input.payload) {
    proposal.payload = input.payload as ActionProposal["payload"];
  }
  return proposal;
}

function evaluateDecision(summary: string): GuardrailDecision {
  const normalized = summary.toLowerCase();
  const needsCloud = cloudDecisionTerms.some((term) => normalized.includes(term));
  if (needsCloud) {
    return {
      riskLevel: "medium",
      outcome: "needs_cloud_decision",
      rationale: "This is an architecture, security, financial, or creative direction question."
    };
  }

  return {
    riskLevel: "safe",
    outcome: "auto_approved",
    rationale: "This decision is narrow enough for the current worker context."
  };
}

function evaluateFileWrite(input: ProposedActionInput): GuardrailDecision {
  if (!input.targetPath || !isInsideWorkspace(input.targetPath, input.workspaceRoot)) {
    return {
      riskLevel: input.targetPath && isSystemPath(input.targetPath) ? "extreme" : "high",
      outcome: input.targetPath && isSystemPath(input.targetPath) ? "blocked" : "needs_human_approval",
      rationale: "File writes are only auto-approved inside the project workspace."
    };
  }

  return {
    riskLevel: "low",
    outcome: "auto_approved",
    rationale: "This is a normal project-local file write."
  };
}

function evaluateFileDelete(input: ProposedActionInput): GuardrailDecision {
  if (!input.targetPath || isSystemPath(input.targetPath)) {
    return {
      riskLevel: "extreme",
      outcome: "blocked",
      rationale: "Deleting system paths is blocked."
    };
  }

  if (!isInsideWorkspace(input.targetPath, input.workspaceRoot)) {
    return {
      riskLevel: "high",
      outcome: "needs_human_approval",
      rationale: "Deleting files outside the project workspace requires human approval."
    };
  }

  return {
    riskLevel: "medium",
    outcome: "needs_local_model_approval",
    rationale: "Project-local deletes are reversible in many cases, but still require an extra local check."
  };
}

function evaluateCommand(input: ProposedActionInput): GuardrailDecision {
  const command = input.command ?? "";
  const cwd = input.cwd ?? input.workspaceRoot;

  if (matchesDangerousCommand(command)) {
    return {
      riskLevel: "extreme",
      outcome: "blocked",
      rationale: "The command matches a destructive system-level block rule."
    };
  }

  if (!isInsideWorkspace(cwd, input.workspaceRoot)) {
    return {
      riskLevel: "high",
      outcome: "needs_human_approval",
      rationale: "Commands must run from inside the project workspace unless explicitly approved."
    };
  }

  if (requiresHumanApprovalForCommand(command)) {
    return {
      riskLevel: "high",
      outcome: "needs_human_approval",
      rationale: "The command may modify the machine globally or require elevated privileges."
    };
  }

  if (isAllowlistedCommand(command)) {
    return {
      riskLevel: "low",
      outcome: "auto_approved",
      rationale: "The command is a recognized project-level development command."
    };
  }

  return {
    riskLevel: "medium",
    outcome: "needs_local_model_approval",
    rationale: "The command is project-local but not allowlisted, so it needs local-model approval."
  };
}
