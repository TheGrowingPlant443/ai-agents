import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const project = sqliteTable("project", {
  id: text("id").primaryKey(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const board = sqliteTable("board", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const taskCard = sqliteTable("task_card", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  boardId: text("board_id").notNull(),
  status: text("status").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const taskDependency = sqliteTable("task_dependency", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  taskId: text("task_id").notNull(),
  dependsOnTaskId: text("depends_on_task_id").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const agentRole = sqliteTable("agent_role", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const providerConnection = sqliteTable("provider_connection", {
  id: text("id").primaryKey(),
  providerId: text("provider_id").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const taskRun = sqliteTable("task_run", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  taskId: text("task_id").notNull(),
  status: text("status").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const actionProposal = sqliteTable("action_proposal", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  taskId: text("task_id"),
  outcome: text("outcome").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const approvalDecision = sqliteTable("approval_decision", {
  id: text("id").primaryKey(),
  proposalId: text("proposal_id").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const reviewRecord = sqliteTable("review_record", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull(),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const artifact = sqliteTable("artifact", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  taskId: text("task_id"),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const auditEvent = sqliteTable("audit_event", {
  id: text("id").primaryKey(),
  projectId: text("project_id"),
  taskId: text("task_id"),
  type: text("type").notNull(),
  data: text("data").notNull(),
  at: text("at").notNull()
});

export const workspaceSnapshot = sqliteTable("workspace_snapshot", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull(),
  taskId: text("task_id"),
  data: text("data").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull()
});

export const runtimeMetadata = sqliteTable("runtime_metadata", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp" }).notNull()
});
