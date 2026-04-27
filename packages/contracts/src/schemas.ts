import { z } from "zod";
import {
  approvalOutcomes,
  proposalKinds,
  providerIds,
  providerKinds,
  reviewOutcomes,
  riskLevels,
  taskComplexities,
  taskPriorities,
  taskRunStatuses,
  taskStatuses
} from "./enums";

export const taskStatusSchema = z.enum(taskStatuses);
export const taskComplexitySchema = z.enum(taskComplexities);
export const taskPrioritySchema = z.enum(taskPriorities);
export const providerIdSchema = z.enum(providerIds);
export const providerKindSchema = z.enum(providerKinds);
export const taskRunStatusSchema = z.enum(taskRunStatuses);
export const proposalKindSchema = z.enum(proposalKinds);
export const riskLevelSchema = z.enum(riskLevels);
export const approvalOutcomeSchema = z.enum(approvalOutcomes);
export const reviewOutcomeSchema = z.enum(reviewOutcomes);

export const createProjectSchema = z.object({
  name: z.string().min(1),
  goal: z.string().min(1),
  rootPath: z.string().min(1),
  initializeGit: z.boolean().optional().default(false)
});

export const updateTaskSchema = z.object({
  status: taskStatusSchema.optional(),
  priority: taskPrioritySchema.optional(),
  complexity: taskComplexitySchema.optional(),
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  assignedAgentRoleId: z.string().nullable().optional(),
  assignedProviderConnectionId: z.string().nullable().optional(),
  acceptanceCriteria: z.array(z.string()).optional(),
  dependencyTaskIds: z.array(z.string()).optional()
});

export const managerPlanSchema = z.object({
  projectId: z.string().optional(),
  name: z.string().optional(),
  goal: z.string().min(1),
  rootPath: z.string().min(1).optional()
});

export const proposalRequestSchema = z.object({
  projectId: z.string(),
  taskId: z.string().nullable().optional(),
  runId: z.string().nullable().optional(),
  kind: proposalKindSchema,
  summary: z.string().min(1),
  command: z.string().nullable().optional(),
  cwd: z.string().nullable().optional(),
  targetPath: z.string().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  requestedBy: z.string().min(1).default("agent")
});

export const reviewTaskSchema = z.object({
  outcome: reviewOutcomeSchema,
  comments: z.array(z.string()).default([]),
  reviewerRoleId: z.string().nullable().optional(),
  providerConnectionId: z.string().nullable().optional()
});

export const chatRunSchema = z.object({
  providerConnectionId: z.string().min(1),
  prompt: z.string().min(1),
  model: z.string().optional(),
  projectId: z.string().nullable().optional(),
  workspaceRoot: z.string().nullable().optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "model", "system"]),
        content: z.string()
      })
    )
    .optional()
});

export const chatExecuteCommandSchema = z.object({
  providerConnectionId: z.string().min(1),
  command: z.string().min(1),
  model: z.string().optional(),
  projectId: z.string().nullable().optional(),
  workspaceRoot: z.string().nullable().optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "model", "system"]),
        content: z.string()
      })
    )
    .optional()
});

export const agentWorkspaceSchema = z.object({
  projectId: z.string().min(1),
  agentId: z.string().min(1),
  agentName: z.string().min(1),
  variant: z.enum(["normal", "reviewer"]).optional()
});

export type CreateProjectRequest = z.infer<typeof createProjectSchema>;
export type UpdateTaskRequest = z.infer<typeof updateTaskSchema>;
export type ManagerPlanRequest = z.infer<typeof managerPlanSchema>;
export type ProposalRequest = z.infer<typeof proposalRequestSchema>;
export type ReviewTaskRequest = z.infer<typeof reviewTaskSchema>;
export type ChatRunSchemaInput = z.infer<typeof chatRunSchema>;
export type ChatExecuteCommandSchemaInput = z.infer<typeof chatExecuteCommandSchema>;
export type AgentWorkspaceSchemaInput = z.infer<typeof agentWorkspaceSchema>;
