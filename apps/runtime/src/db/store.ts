import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from "sql.js";
import type {
  AgentRole,
  ApprovalDecision,
  Artifact,
  AuditEvent,
  AuditEventType,
  Board,
  BoardState,
  Project,
  ProviderConnection,
  ReviewRecord,
  TaskCard,
  TaskDependency,
  TaskRun,
  TaskStatus,
  WorkspaceSnapshot
} from "@ai-team/contracts";

const require = createRequire(import.meta.url);

type TableName =
  | "project"
  | "board"
  | "task_card"
  | "task_dependency"
  | "agent_role"
  | "provider_connection"
  | "task_run"
  | "action_proposal"
  | "approval_decision"
  | "review_record"
  | "artifact"
  | "audit_event"
  | "workspace_snapshot";

type StoredEntity =
  | Project
  | Board
  | TaskCard
  | TaskDependency
  | AgentRole
  | ProviderConnection
  | TaskRun
  | ApprovalDecision
  | ReviewRecord
  | Artifact
  | AuditEvent
  | WorkspaceSnapshot
  | any;

interface UpsertIndexes {
  projectId?: string | null | undefined;
  boardId?: string | null | undefined;
  taskId?: string | null | undefined;
  dependsOnTaskId?: string | null | undefined;
  providerId?: string | null | undefined;
  status?: string | null | undefined;
  outcome?: string | null | undefined;
  type?: string | null | undefined;
  at?: string | null | undefined;
}

export class RuntimeStore {
  private sql!: SqlJsStatic;
  private db!: Database;

  constructor(public readonly databasePath: string) {}

  static async open(databasePath = defaultDatabasePath()): Promise<RuntimeStore> {
    const store = new RuntimeStore(databasePath);
    await store.initialize();
    return store;
  }

  async initialize(): Promise<void> {
    fs.mkdirSync(path.dirname(this.databasePath), { recursive: true });
    this.sql = await initSqlJs({
      locateFile: () => require.resolve("sql.js/dist/sql-wasm.wasm")
    });

    if (fs.existsSync(this.databasePath)) {
      this.db = new this.sql.Database(fs.readFileSync(this.databasePath));
    } else {
      this.db = new this.sql.Database();
    }

    this.applySchema();
    this.persist();
  }

  createId(): string {
    return crypto.randomUUID();
  }

  now(): string {
    return new Date().toISOString();
  }

  getProjects(): Project[] {
    return this.all<Project>("project").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getProject(projectId: string): Project | undefined {
    return this.get<Project>("project", projectId);
  }

  saveProject(project: Project): Project {
    this.upsert("project", project);
    return project;
  }

  saveBoard(board: Board): Board {
    this.upsert("board", board, { projectId: board.projectId });
    return board;
  }

  saveTask(task: TaskCard): TaskCard {
    this.upsert("task_card", task, {
      projectId: task.projectId,
      boardId: task.boardId,
      status: task.status
    });
    return task;
  }

  saveDependency(dependency: TaskDependency): TaskDependency {
    this.upsert("task_dependency", dependency, {
      projectId: this.getTask(dependency.taskId)?.projectId,
      taskId: dependency.taskId,
      dependsOnTaskId: dependency.dependsOnTaskId
    });
    return dependency;
  }

  saveRole(role: AgentRole): AgentRole {
    this.upsert("agent_role", role, { projectId: role.projectId });
    return role;
  }

  saveProvider(connection: ProviderConnection): ProviderConnection {
    this.upsert("provider_connection", connection, { providerId: connection.providerId });
    return connection;
  }

  saveRun(run: TaskRun): TaskRun {
    this.upsert("task_run", run, {
      projectId: run.projectId,
      taskId: run.taskId,
      status: run.status
    });
    return run;
  }

  saveProposal(proposal: any): any {
    this.upsert("action_proposal", proposal, {
      projectId: proposal.projectId,
      taskId: proposal.taskId,
      outcome: proposal.outcome
    });
    return proposal;
  }

  saveDecision(decision: ApprovalDecision): ApprovalDecision {
    this.upsert("approval_decision", decision, { taskId: decision.proposalId, outcome: decision.outcome });
    return decision;
  }

  saveReview(review: ReviewRecord): ReviewRecord {
    this.upsert("review_record", review, { taskId: review.taskId });
    return review;
  }

  saveAudit(event: AuditEvent): AuditEvent {
    this.upsert("audit_event", event, {
      projectId: event.projectId ?? null,
      taskId: event.taskId ?? null,
      type: event.type,
      at: event.at
    });
    return event;
  }

  saveArtifact(artifact: Artifact): Artifact {
    this.upsert("artifact", artifact, {
      projectId: artifact.projectId,
      taskId: artifact.taskId ?? null
    });
    return artifact;
  }

  saveSnapshot(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
    this.upsert("workspace_snapshot", snapshot, {
      projectId: snapshot.projectId,
      taskId: snapshot.taskId ?? null
    });
    return snapshot;
  }

  getTask(taskId: string): TaskCard | undefined {
    return this.get<TaskCard>("task_card", taskId);
  }

  getBoard(boardId: string): Board | undefined {
    return this.get<Board>("board", boardId);
  }

  listTasks(projectId: string): TaskCard[] {
    return this.all<TaskCard>("task_card", "project_id = ?", [projectId]);
  }

  listDependencies(projectId: string): TaskDependency[] {
    return this.all<TaskDependency>("task_dependency", "project_id = ?", [projectId]);
  }

  listRoles(projectId: string): AgentRole[] {
    return this.all<AgentRole>("agent_role", "project_id = ?", [projectId]);
  }

  listProviders(): ProviderConnection[] {
    return this.all<ProviderConnection>("provider_connection");
  }

  listRuns(projectId: string): TaskRun[] {
    return this.all<TaskRun>("task_run", "project_id = ?", [projectId]);
  }

  listProposals(projectId?: string): any[] {
    return projectId
      ? this.all<any>("action_proposal", "project_id = ?", [projectId])
      : this.all<any>("action_proposal");
  }

  listReviews(taskId?: string): ReviewRecord[] {
    return taskId
      ? this.all<ReviewRecord>("review_record", "task_id = ?", [taskId])
      : this.all<ReviewRecord>("review_record");
  }

  listAudit(projectId?: string): AuditEvent[] {
    const events = projectId
      ? this.all<AuditEvent>("audit_event", "project_id = ? OR project_id IS NULL", [projectId])
      : this.all<AuditEvent>("audit_event");
    return events.sort((a, b) => b.at.localeCompare(a.at));
  }

  getBoardState(projectId: string): BoardState | undefined {
    const project = this.getProject(projectId);
    if (!project) {
      return undefined;
    }

    const board = this.getBoard(project.defaultBoardId);
    if (!board) {
      return undefined;
    }

    return {
      project,
      board,
      tasks: this.listTasks(projectId),
      dependencies: this.listDependencies(projectId),
      roles: this.listRoles(projectId),
      providers: this.listProviders(),
      runs: this.listRuns(projectId),
      proposals: this.listProposals(projectId),
      reviews: this.listReviews()
    };
  }

  updateTaskStatus(taskId: string, status: TaskStatus, actor = "runtime"): TaskCard {
    const task = this.getTask(taskId);
    if (!task) {
      throw new Error(`Task ${taskId} was not found.`);
    }

    const updated: TaskCard = {
      ...task,
      status,
      updatedAt: this.now(),
      history: [
        ...task.history,
        {
          at: this.now(),
          actor,
          type: "status.changed",
          summary: `Status changed from ${task.status} to ${status}.`
        }
      ]
    };
    return this.saveTask(updated);
  }

  audit(input: {
    projectId?: string | null;
    taskId?: string | null;
    type: AuditEventType;
    actor?: string;
    message: string;
    data?: Record<string, any>;
  }): AuditEvent {
    return this.saveAudit({
      id: this.createId(),
      projectId: input.projectId ?? null,
      taskId: input.taskId ?? null,
      type: input.type,
      at: this.now(),
      actor: input.actor ?? "runtime",
      message: input.message,
      data: input.data ?? {}
    });
  }

  private upsert(table: TableName, entity: StoredEntity, indexes: UpsertIndexes = {}): void {
    const createdAt = entity.createdAt ?? entity.at ?? this.now();
    const updatedAt = entity.updatedAt ?? entity.at ?? this.now();
    const columns = this.columnsFor(table);
    const values = columns.map((column) => this.columnValue(column, entity, indexes, createdAt, updatedAt));
    const placeholders = columns.map(() => "?").join(", ");
    const updates = columns
      .filter((column) => column !== "id")
      .map((column) => `${column}=excluded.${column}`)
      .join(", ");

    this.run(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`,
      values
    );
    this.persist();
  }

  private get<T>(table: TableName, id: string): T | undefined {
    const statement = this.db.prepare(`SELECT data FROM ${table} WHERE id = ?`);
    try {
      statement.bind([id]);
      if (!statement.step()) {
        return undefined;
      }
      return JSON.parse(statement.getAsObject().data as string) as T;
    } finally {
      statement.free();
    }
  }

  private all<T>(table: TableName, where?: string, params: SqlValue[] = []): T[] {
    const query = `SELECT data FROM ${table}${where ? ` WHERE ${where}` : ""}`;
    const statement = this.db.prepare(query);
    const rows: T[] = [];
    try {
      statement.bind(params);
      while (statement.step()) {
        rows.push(JSON.parse(statement.getAsObject().data as string) as T);
      }
    } finally {
      statement.free();
    }
    return rows;
  }

  private run(sql: string, params: SqlValue[] = []): void {
    const statement = this.db.prepare(sql);
    try {
      statement.run(params);
    } finally {
      statement.free();
    }
  }

  private persist(): void {
    fs.writeFileSync(this.databasePath, Buffer.from(this.db.export()));
  }

  private applySchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS project (id TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS board (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_card (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, board_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_dependency (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL, depends_on_task_id TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agent_role (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS provider_connection (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_run (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS action_proposal (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, outcome TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS approval_decision (id TEXT PRIMARY KEY, proposal_id TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS review_record (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS artifact (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_event (id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, type TEXT NOT NULL, data TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workspace_snapshot (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runtime_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_task_project ON task_card(project_id);
      CREATE INDEX IF NOT EXISTS idx_task_status ON task_card(status);
      CREATE INDEX IF NOT EXISTS idx_dependency_project ON task_dependency(project_id);
      CREATE INDEX IF NOT EXISTS idx_run_project ON task_run(project_id);
      CREATE INDEX IF NOT EXISTS idx_audit_project ON audit_event(project_id);
    `);
  }

  private columnsFor(table: TableName): string[] {
    switch (table) {
      case "project":
        return ["id", "data", "created_at", "updated_at"];
      case "board":
        return ["id", "project_id", "data", "created_at", "updated_at"];
      case "task_card":
        return ["id", "project_id", "board_id", "status", "data", "created_at", "updated_at"];
      case "task_dependency":
        return ["id", "project_id", "task_id", "depends_on_task_id", "data", "created_at", "updated_at"];
      case "agent_role":
        return ["id", "project_id", "data", "created_at", "updated_at"];
      case "provider_connection":
        return ["id", "provider_id", "data", "created_at", "updated_at"];
      case "task_run":
        return ["id", "project_id", "task_id", "status", "data", "created_at", "updated_at"];
      case "action_proposal":
        return ["id", "project_id", "task_id", "outcome", "data", "created_at", "updated_at"];
      case "approval_decision":
        return ["id", "proposal_id", "data", "created_at", "updated_at"];
      case "review_record":
        return ["id", "task_id", "data", "created_at", "updated_at"];
      case "artifact":
        return ["id", "project_id", "task_id", "data", "created_at", "updated_at"];
      case "audit_event":
        return ["id", "project_id", "task_id", "type", "data", "at"];
      case "workspace_snapshot":
        return ["id", "project_id", "task_id", "data", "created_at", "updated_at"];
    }
  }

  private columnValue(column: string, entity: StoredEntity, indexes: UpsertIndexes, createdAt: string, updatedAt: string): SqlValue {
    switch (column) {
      case "id":
        return entity.id;
      case "project_id":
        return indexes.projectId ?? entity.projectId ?? null;
      case "board_id":
        return indexes.boardId ?? entity.boardId ?? null;
      case "task_id":
        return indexes.taskId ?? entity.taskId ?? null;
      case "depends_on_task_id":
        return indexes.dependsOnTaskId ?? entity.dependsOnTaskId ?? null;
      case "provider_id":
        return indexes.providerId ?? entity.providerId ?? null;
      case "status":
        return indexes.status ?? entity.status ?? null;
      case "outcome":
        return indexes.outcome ?? entity.outcome ?? null;
      case "type":
        return indexes.type ?? entity.type ?? null;
      case "at":
        return indexes.at ?? entity.at ?? updatedAt;
      case "created_at":
        return createdAt;
      case "updated_at":
        return updatedAt;
      case "proposal_id":
        return entity.proposalId;
      case "data":
        return JSON.stringify(entity);
      default:
        return null;
    }
  }
}

export function defaultDatabasePath(): string {
  return path.join(process.cwd(), ".ai-agents", "ai-team.sqlite");
}
