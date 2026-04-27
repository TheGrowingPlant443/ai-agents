import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentWorkspaceInfo,
  AgentWorkspaceRequest,
  Board,
  BoardState,
  PlannedTaskInput,
  Project,
  ProviderConnection,
  ProviderRunChunk,
  ReviewRecord,
  TaskCard,
  TaskComplexity,
  TaskDependency,
  TaskRun
} from "@ai-team/contracts";
import { createProviderDrivers } from "@ai-team/provider-drivers";
import { evaluateAction, toActionProposal, type ProposedActionInput } from "@ai-team/guardrails";
import type { RuntimeStore } from "./db/store";
import type { EventHub } from "./events";
import { planTasksForGoal } from "./planner";
import { createDefaultRoles } from "./roles";

export class Orchestrator {
  private readonly providers = createProviderDrivers();

  constructor(
    private readonly store: RuntimeStore,
    private readonly events: EventHub
  ) {}

  async detectProviders(): Promise<ProviderConnection[]> {
    const connections: ProviderConnection[] = [];
    for (const driver of Object.values(this.providers)) {
      const detection = await driver.detect();
      const existing = this.store.listProviders().find((connection) => connection.providerId === driver.id);
      const now = this.store.now();
      const connection: ProviderConnection = {
        id: existing?.id ?? this.store.createId(),
        providerId: driver.id,
        kind: driver.id === "ollama" ? "local" : "cloud_account",
        accountLabel: existing?.accountLabel ?? driver.label,
        authHealth: detection.health,
        executablePath: detection.executablePath ?? existing?.executablePath ?? null,
        baseUrl: driver.id === "ollama" ? "http://127.0.0.1:11434" : null,
        lastVerifiedAt: now,
        capabilities: detection.capabilities,
        metadata: {
          detectionMessage: detection.message,
          version: detection.version ?? null
        },
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      };
      this.store.saveProvider(connection);
      this.audit({
        projectId: null,
        type: "provider.detected",
        actor: "provider-detector",
        message: detection.message,
        data: { providerId: detection.providerId, available: detection.available, health: detection.health }
      });
      this.events.publish({ type: "provider.detected", detection });
      connections.push(connection);
    }
    return connections;
  }

  async listProviderModels(providerConnectionId: string): Promise<string[]> {
    const connection = this.requireProviderConnection(providerConnectionId);
    const driver = this.providers[connection.providerId];
    return driver.listModels(connection);
  }

  async chat(input: {
    providerConnectionId: string;
    prompt: string;
    model?: string | undefined;
    projectId?: string | null | undefined;
    workspaceRoot?: string | null | undefined;
    messages?: Array<{ role: "user" | "model" | "system"; content: string }> | undefined;
  }): Promise<{
    providerConnectionId: string;
    providerId: ProviderConnection["providerId"];
    model?: string | undefined;
    output: string;
    chunks: ProviderRunChunk[];
  }> {
    return this.streamChat(input);
  }

  async streamChat(
    input: {
      providerConnectionId: string;
      prompt: string;
      model?: string | undefined;
      projectId?: string | null | undefined;
      workspaceRoot?: string | null | undefined;
      messages?: Array<{ role: "user" | "model" | "system"; content: string }> | undefined;
    },
    onChunk: (chunk: ProviderRunChunk) => void = () => {}
  ): Promise<{
    providerConnectionId: string;
    providerId: ProviderConnection["providerId"];
    model?: string | undefined;
    output: string;
    chunks: ProviderRunChunk[];
  }> {
    const connection = this.requireProviderConnection(input.providerConnectionId);
    const driver = this.providers[connection.providerId];
    const session = await driver.startSession(connection);
    const project = input.projectId ? this.store.getProject(input.projectId) : undefined;
    const workspaceRoot = resolveChatWorkspaceRoot(project, input.workspaceRoot);
    const selectedSession = {
      ...session,
      ...(input.model ? { model: input.model } : {})
    };
    const chunks: ProviderRunChunk[] = [];
    let output = "";
    const emit = (chunk: ProviderRunChunk) => {
      chunks.push(chunk);
      onChunk(chunk);
      if (chunk.type === "text" && chunk.content) {
        output += chunk.content;
      }
      if (chunk.type === "error" && chunk.content && !output) {
        output = chunk.content;
      }
    };
    const approvalCommands = new Set<string>();

    for await (const chunk of driver.streamRun({
      session: selectedSession,
      prompt: formatChatPrompt(input.prompt, input.messages ?? []),
      systemPrompt: chatSystemPrompt(),
      context: {
        projectId: input.projectId ?? null,
        providerConnectionId: input.providerConnectionId,
        workspaceRoot,
        executablePath: connection.executablePath ?? null
      }
    })) {
      emit(chunk);
      const commandApproval = approvalRequestFromFailedCommand(chunk, approvalCommands);
      if (commandApproval) {
        emit(commandApproval);
      }
    }

    const approvalRequest = parseApprovalRequest(output);
    if (approvalRequest) {
      output = approvalRequest.visibleMessage;
      emit({
        type: "approval_request",
        content: approvalRequest.visibleMessage,
        data: {
          command: approvalRequest.command,
          reason: approvalRequest.reason
        }
      });
    }

    this.audit({
      projectId: input.projectId ?? null,
      type: "chat.message",
      actor: "user",
      message: `Chat prompt sent to ${connection.accountLabel}.`,
      data: {
        providerConnectionId: connection.id,
        providerId: connection.providerId,
        model: selectedSession.model ?? null,
        promptLength: input.prompt.length,
        outputLength: output.length
      }
    });

    return {
      providerConnectionId: connection.id,
      providerId: connection.providerId,
      ...(selectedSession.model ? { model: selectedSession.model } : {}),
      output,
      chunks
    };
  }

  async executeChatCommand(input: {
    providerConnectionId: string;
    command: string;
    model?: string | undefined;
    projectId?: string | null | undefined;
    workspaceRoot?: string | null | undefined;
    messages?: Array<{ role: "user" | "model" | "system"; content: string }> | undefined;
  }): Promise<{
    providerConnectionId: string;
    providerId: ProviderConnection["providerId"];
    model?: string | undefined;
    output: string;
    chunks: ProviderRunChunk[];
  }> {
    return this.streamExecuteChatCommand(input);
  }

  async streamExecuteChatCommand(
    input: {
      providerConnectionId: string;
      command: string;
      model?: string | undefined;
      projectId?: string | null | undefined;
      workspaceRoot?: string | null | undefined;
      messages?: Array<{ role: "user" | "model" | "system"; content: string }> | undefined;
    },
    onChunk: (chunk: ProviderRunChunk) => void = () => {}
  ): Promise<{
    providerConnectionId: string;
    providerId: ProviderConnection["providerId"];
    model?: string | undefined;
    output: string;
    chunks: ProviderRunChunk[];
  }> {
    const connection = this.requireProviderConnection(input.providerConnectionId);
    const project = input.projectId ? this.store.getProject(input.projectId) : undefined;
    const cwd = resolveChatWorkspaceRoot(project, input.workspaceRoot);
    const model = input.model?.trim();
    const chunks: ProviderRunChunk[] = [];
    let output = "";
    const commandItemId = this.store.createId();
    const emit = (chunk: ProviderRunChunk) => {
      chunks.push(chunk);
      onChunk(chunk);
      if (chunk.type === "text" && chunk.content) {
        output += output ? `\n\n${chunk.content}` : chunk.content;
      }
    };

    emit({
      type: "command",
      content: input.command,
      data: {
        itemId: commandItemId,
        command: input.command,
        output: "",
        stderr: "",
        exitCode: null,
        status: "in_progress",
        approvedBy: "human",
        cwd
      }
    });

    const commandResult = await runApprovedChatCommand(input.command, cwd, (stream, content) => {
      emit({
        type: "process_output",
        content,
        data: {
          itemId: commandItemId,
          stream,
          command: input.command,
          source: "approved-command"
        }
      });
    });

    emit({
      type: "command",
      content: input.command,
      data: {
        itemId: commandItemId,
        command: input.command,
        output: commandResult.output,
        stderr: commandResult.stderr,
        exitCode: commandResult.exitCode,
        status: commandResult.exitCode === 0 ? "completed" : "failed",
        approvedBy: "human",
        cwd
      }
    });
    output = formatApprovedCommandSummary(input.command, commandResult);

    this.audit({
      projectId: input.projectId ?? null,
      type: "chat.message",
      actor: "human",
      message: `Approved chat command for ${connection.accountLabel}.`,
      data: {
        providerConnectionId: connection.id,
        providerId: connection.providerId,
        model: model ?? null,
        command: input.command,
        exitCode: commandResult.exitCode
      }
    });

    const driver = this.providers[connection.providerId];
    const supportsDirectChat = connection.capabilities.some((capability) => capability.supportsDirectChat);
    if (supportsDirectChat) {
      const session = await driver.startSession(connection);
      const selectedSession = {
        ...session,
        ...(model ? { model } : {})
      };
      const continuationPrompt = formatApprovedCommandContinuationPrompt(input.command, commandResult, input.messages ?? []);
      const continuationApprovalCommands = new Set<string>();

      for await (const chunk of driver.streamRun({
        session: selectedSession,
        prompt: continuationPrompt,
        systemPrompt: chatSystemPrompt(),
        context: {
          projectId: input.projectId ?? null,
          providerConnectionId: input.providerConnectionId,
          workspaceRoot: cwd,
          executablePath: connection.executablePath ?? null
        }
      })) {
        emit(chunk);
        const commandApproval = approvalRequestFromFailedCommand(chunk, continuationApprovalCommands);
        if (commandApproval) {
          emit(commandApproval);
        }
        if (chunk.type === "text" && chunk.content) {
          output = output.includes(chunk.content) ? output : `${output}\n\n${chunk.content}`;
        }
      }

      const approvalRequest = parseApprovalRequest(output);
      if (approvalRequest) {
        output = approvalRequest.visibleMessage;
        emit({
          type: "approval_request",
          content: approvalRequest.visibleMessage,
          data: {
            command: approvalRequest.command,
            reason: approvalRequest.reason
          }
        });
      }
    }

    return {
      providerConnectionId: connection.id,
      providerId: connection.providerId,
      ...(model ? { model } : {}),
      output,
      chunks
    };
  }

  async prepareAgentWorkspace(input: AgentWorkspaceRequest): Promise<AgentWorkspaceInfo> {
    const project = this.store.getProject(input.projectId);
    if (!project) {
      throw new Error("Project was not found.");
    }

    const projectRoot = path.resolve(project.rootPath);
    fs.mkdirSync(projectRoot, { recursive: true });

    if (input.variant === "reviewer") {
      const currentBranch = await getCurrentGitBranch(projectRoot).catch(() => undefined);
      return {
        projectId: project.id,
        projectRoot,
        workspaceRoot: projectRoot,
        ...(currentBranch ? { branchName: currentBranch } : {}),
        gitEnabled: await isGitRepository(projectRoot),
        reviewer: true,
        message: "Reviewer agents use the selected project root and do not create their own branch."
      };
    }

    await ensureGitRepository(projectRoot);
    if (!project.gitEnabled) {
      this.store.saveProject({ ...project, gitEnabled: true, updatedAt: this.store.now() });
    }
    const branchName = agentBranchName(input.agentName, input.agentId);
    const preferredWorkspaceRoot = path.join(os.homedir(), ".ai-team", "agent-worktrees", project.id, slugForPath(branchName));
    const workspaceRoot = await ensureAgentWorktree(projectRoot, preferredWorkspaceRoot, branchName);

    this.audit({
      projectId: project.id,
      type: "agent.workspace",
      actor: "runtime",
      message: `Prepared Git workspace for ${input.agentName}.`,
      data: {
        agentId: input.agentId,
        agentName: input.agentName,
        branchName,
        workspaceRoot
      }
    });

    return {
      projectId: project.id,
      projectRoot,
      workspaceRoot,
      branchName,
      gitEnabled: true,
      reviewer: false,
      message: `Prepared branch ${branchName} for ${input.agentName}.`
    };
  }

  async openAgentWorkspaceInVSCode(input: AgentWorkspaceRequest): Promise<AgentWorkspaceInfo> {
    const workspace = await this.prepareAgentWorkspace(input);
    await openVSCode(workspace.workspaceRoot);
    this.audit({
      projectId: workspace.projectId,
      type: "agent.workspace.open_vscode",
      actor: "runtime",
      message: `Opened VS Code for ${input.agentName}.`,
      data: {
        agentId: input.agentId,
        workspaceRoot: workspace.workspaceRoot,
        branchName: workspace.branchName ?? null
      }
    });
    return {
      ...workspace,
      message: `Opened VS Code at ${workspace.workspaceRoot}.`
    };
  }

  async createProject(input: { name: string; goal: string; rootPath: string; initializeGit?: boolean }): Promise<BoardState> {
    fs.mkdirSync(input.rootPath, { recursive: true });
    await this.detectProviders();

    const now = this.store.now();
    const projectId = this.store.createId();
    const boardId = this.store.createId();
    const project: Project = {
      id: projectId,
      name: input.name,
      goal: input.goal,
      rootPath: path.resolve(input.rootPath),
      defaultBoardId: boardId,
      gitEnabled: fs.existsSync(path.join(input.rootPath, ".git")),
      paused: false,
      createdAt: now,
      updatedAt: now
    };
    const board: Board = {
      id: boardId,
      projectId,
      name: "AI Team Board",
      createdAt: now,
      updatedAt: now
    };

    this.store.saveProject(project);
    this.store.saveBoard(board);

    const roles = createDefaultRoles({
      projectId,
      now,
      id: () => this.store.createId(),
      providers: this.store.listProviders()
    });
    roles.forEach((role) => this.store.saveRole(role));

    this.createTasksFromPlan(project, board, planTasksForGoal(input.goal));
    this.resolveDependencies(projectId);

    this.audit({
      projectId,
      type: "project.created",
      actor: "manager",
      message: `Created project "${input.name}" and initial manager plan.`,
      data: { rootPath: project.rootPath, goal: input.goal }
    });

    return this.publishBoard(projectId);
  }

  addPlanToProject(projectId: string, goal: string): BoardState {
    const project = this.requireProject(projectId);
    const board = this.requireBoard(project.defaultBoardId);
    this.createTasksFromPlan(project, board, planTasksForGoal(goal));
    this.resolveDependencies(projectId);
    this.audit({
      projectId,
      type: "manager.planned",
      actor: "manager",
      message: "Manager added a new planned task set.",
      data: { goal }
    });
    return this.publishBoard(projectId);
  }

  updateTask(taskId: string, patch: Partial<TaskCard> & { dependencyTaskIds?: string[] }): BoardState {
    const task = this.requireTask(taskId);
    const now = this.store.now();
    const updated: TaskCard = {
      ...task,
      ...patch,
      updatedAt: now,
      history: [
        ...task.history,
        {
          at: now,
          actor: "user",
          type: "task.updated",
          summary: "Task fields were updated."
        }
      ]
    };
    delete (updated as any).dependencyTaskIds;
    this.store.saveTask(updated);

    if (patch.dependencyTaskIds) {
      this.replaceDependencies(updated, patch.dependencyTaskIds);
    }

    this.resolveDependencies(task.projectId);
    this.audit({
      projectId: task.projectId,
      taskId,
      type: "task.updated",
      actor: "user",
      message: `Updated task "${task.title}".`,
      data: { patch }
    });
    return this.publishBoard(task.projectId);
  }

  startTask(taskId: string): BoardState {
    const task = this.requireTask(taskId);
    const project = this.requireProject(task.projectId);
    if (project.paused) {
      throw new Error("Project is paused.");
    }

    this.resolveDependencies(project.id);
    const freshTask = this.requireTask(taskId);
    if (freshTask.status !== "ready") {
      throw new Error(`Task must be ready before it can start. Current status: ${freshTask.status}`);
    }

    const now = this.store.now();
    const startEvent = {
      id: this.store.createId(),
      runId: "pending",
      at: now,
      type: "status" as const,
      message: "Task run started in guarded execution mode."
    };
    const run: TaskRun = {
      id: this.store.createId(),
      projectId: freshTask.projectId,
      taskId,
      providerConnectionId: freshTask.assignedProviderConnectionId ?? null,
      agentRoleId: freshTask.assignedAgentRoleId ?? null,
      status: "running",
      startedAt: now,
      completedAt: null,
      events: [],
      artifactIds: [],
      createdAt: now,
      updatedAt: now
    };
    run.events = [{ ...startEvent, runId: run.id }];
    this.store.saveRun(run);
    this.store.updateTaskStatus(taskId, "in_progress", "scheduler");
    this.audit({
      projectId: freshTask.projectId,
      taskId,
      type: "scheduler.dispatched",
      actor: "scheduler",
      message: `Dispatched task "${freshTask.title}".`,
      data: { runId: run.id, providerConnectionId: run.providerConnectionId }
    });
    return this.publishBoard(freshTask.projectId);
  }

  completeTask(taskId: string, notes: string[] = []): BoardState {
    const task = this.requireTask(taskId);
    const now = this.store.now();
    this.store.saveTask({
      ...task,
      status: "review",
      agentNotes: [...task.agentNotes, ...notes],
      updatedAt: now,
      history: [
        ...task.history,
        {
          at: now,
          actor: "worker",
          type: "task.completed",
          summary: "Worker submitted the task for review."
        }
      ]
    });
    this.audit({
      projectId: task.projectId,
      taskId,
      type: "task.completed",
      actor: "worker",
      message: `Task "${task.title}" moved to review.`,
      data: { notes }
    });
    return this.publishBoard(task.projectId);
  }

  reviewTask(input: {
    taskId: string;
    outcome: ReviewRecord["outcome"];
    comments: string[];
    reviewerRoleId?: string | null;
    providerConnectionId?: string | null;
  }): BoardState {
    const task = this.requireTask(input.taskId);
    const now = this.store.now();
    const review: ReviewRecord = {
      id: this.store.createId(),
      taskId: task.id,
      runId: null,
      reviewerRoleId: input.reviewerRoleId ?? null,
      providerConnectionId: input.providerConnectionId ?? null,
      outcome: input.outcome,
      comments: input.comments,
      newTaskSuggestions: [],
      createdAt: now,
      updatedAt: now
    };
    this.store.saveReview(review);

    const nextStatus = input.outcome === "approved" ? "done" : "needs_changes";
    this.store.saveTask({
      ...task,
      status: nextStatus,
      reviewComments: [...task.reviewComments, ...input.comments],
      updatedAt: now,
      history: [
        ...task.history,
        {
          at: now,
          actor: "reviewer",
          type: "task.reviewed",
          summary: input.outcome === "approved" ? "Review approved the task." : "Review requested changes."
        }
      ]
    });
    this.resolveDependencies(task.projectId);
    this.audit({
      projectId: task.projectId,
      taskId: task.id,
      type: "task.reviewed",
      actor: "reviewer",
      message: `Review ${input.outcome} for "${task.title}".`,
      data: { comments: input.comments }
    });
    return this.publishBoard(task.projectId);
  }

  evaluateProposal(input: Omit<ProposedActionInput, "id" | "workspaceRoot">): BoardState {
    const project = this.requireProject(input.projectId);
    const proposalInput: ProposedActionInput = {
      ...input,
      id: this.store.createId(),
      workspaceRoot: project.rootPath
    };
    const decision = evaluateAction(proposalInput);
    const proposal = toActionProposal(proposalInput, decision);
    this.store.saveProposal(proposal);
    this.audit({
      projectId: input.projectId,
      taskId: input.taskId ?? null,
      type: "proposal.created",
      actor: input.requestedBy,
      message: `${proposal.summary}: ${proposal.outcome}`,
      data: { proposalId: proposal.id, riskLevel: proposal.riskLevel, rationale: proposal.rationale }
    });
    return this.publishBoard(input.projectId);
  }

  pauseProject(projectId: string, paused: boolean): BoardState {
    const project = this.requireProject(projectId);
    this.store.saveProject({ ...project, paused, updatedAt: this.store.now() });
    this.audit({
      projectId,
      type: "task.updated",
      actor: "user",
      message: paused ? "Paused all project agents." : "Resumed project agents.",
      data: { paused }
    });
    return this.publishBoard(projectId);
  }

  resolveDependencies(projectId: string): void {
    const tasks = this.store.listTasks(projectId);
    const dependencies = this.store.listDependencies(projectId);
    const taskById = new Map(tasks.map((task) => [task.id, task]));

    for (const dependency of dependencies) {
      const upstream = taskById.get(dependency.dependsOnTaskId);
      const nextState = upstream?.status === "done" ? "completed" : upstream?.status === "blocked" ? "blocked" : "waiting";
      if (dependency.state !== nextState) {
        this.store.saveDependency({ ...dependency, state: nextState, updatedAt: this.store.now() });
      }
    }

    for (const task of tasks) {
      if (["in_progress", "review", "needs_changes", "needs_cloud_decision", "needs_human_approval", "done", "blocked"].includes(task.status)) {
        continue;
      }

      const blockers = dependencies.filter((dependency) => dependency.taskId === task.id);
      const allDone = blockers.every((dependency) => taskById.get(dependency.dependsOnTaskId)?.status === "done");
      const nextStatus = allDone ? "ready" : "waiting_for_dependency";

      if (task.status !== nextStatus) {
        this.store.saveTask({
          ...task,
          status: nextStatus,
          blockedByTaskIds: blockers
            .filter((dependency) => taskById.get(dependency.dependsOnTaskId)?.status !== "done")
            .map((dependency) => dependency.dependsOnTaskId),
          updatedAt: this.store.now()
        });
      }
    }
  }

  publishBoard(projectId: string): BoardState {
    const state = this.store.getBoardState(projectId);
    if (!state) {
      throw new Error(`Project ${projectId} does not have a board.`);
    }
    this.events.publish({ type: "board.updated", projectId, board: state });
    return state;
  }

  private createTasksFromPlan(project: Project, board: Board, plannedTasks: PlannedTaskInput[]): void {
    const titleToTask = new Map<string, TaskCard>();
    const roles = this.store.listRoles(project.id);
    const providers = this.store.listProviders();

    for (const planned of plannedTasks) {
      const now = this.store.now();
      const assignment = this.assignmentFor(planned.complexity, roles, providers);
      const status = planned.architectureDecisionRequired || planned.creativeDecisionRequired ? "needs_cloud_decision" : "backlog";
      const task: TaskCard = {
        id: this.store.createId(),
        boardId: board.id,
        projectId: project.id,
        parentTaskId: null,
        title: planned.title,
        description: planned.description,
        status,
        priority: planned.priority ?? "normal",
        complexity: planned.complexity,
        assignedAgentRoleId: assignment.roleId,
        assignedProviderConnectionId: assignment.providerConnectionId,
        createdBy: "manager",
        acceptanceCriteria: planned.acceptanceCriteria,
        relevantFiles: planned.relevantFiles ?? [],
        requiredTools: planned.requiredTools ?? [],
        toolPermissions: ["workspace.project_only", "guardrails.required"],
        safetyLimits: [
          "Stay inside the project folder by default.",
          "Route all file and command actions through the platform proposal system.",
          "Escalate major architecture, security, financial, or creative direction decisions."
        ],
        agentNotes: [],
        reviewComments: [],
        testResults: [],
        securityConcerns: [],
        architectureDecisionStatus: planned.architectureDecisionRequired ? "needed" : "not_required",
        creativeDecisionStatus: planned.creativeDecisionRequired ? "needed" : "not_required",
        humanApprovalStatus: "not_required",
        linkedSubtaskIds: [],
        createdFollowUpTaskIds: [],
        relatedTaskIds: [],
        blockedByTaskIds: [],
        dependencyIds: [],
        history: [
          {
            at: now,
            actor: "manager",
            type: "task.created",
            summary: "Manager created task from project plan."
          }
        ],
        createdAt: now,
        updatedAt: now
      };
      this.store.saveTask(task);
      titleToTask.set(task.title, task);
      this.audit({
        projectId: project.id,
        taskId: task.id,
        type: "task.created",
        actor: "manager",
        message: `Created task "${task.title}".`,
        data: { complexity: task.complexity, status: task.status }
      });
    }

    for (const planned of plannedTasks) {
      const task = titleToTask.get(planned.title);
      if (!task) {
        continue;
      }
      const dependsOnTitles = planned.dependsOnTitles ?? [];
      const dependencyIds: string[] = [];
      const blockedByTaskIds: string[] = [];

      for (const dependencyTitle of dependsOnTitles) {
        const upstream = titleToTask.get(dependencyTitle);
        if (!upstream) {
          continue;
        }
        const now = this.store.now();
        const dependency: TaskDependency = {
          id: this.store.createId(),
          taskId: task.id,
          dependsOnTaskId: upstream.id,
          state: upstream.status === "done" ? "completed" : "waiting",
          createdAt: now,
          updatedAt: now
        };
        this.store.saveDependency(dependency);
        dependencyIds.push(dependency.id);
        blockedByTaskIds.push(upstream.id);
      }

      if (dependencyIds.length > 0) {
        this.store.saveTask({
          ...task,
          dependencyIds,
          blockedByTaskIds,
          status: task.status === "backlog" ? "waiting_for_dependency" : task.status,
          updatedAt: this.store.now()
        });
      }
    }
  }

  private replaceDependencies(task: TaskCard, dependencyTaskIds: string[]): void {
    const existing = this.store.listDependencies(task.projectId).filter((dependency) => dependency.taskId === task.id);
    for (const dependency of existing) {
      this.store.saveDependency({ ...dependency, state: "changed", updatedAt: this.store.now() });
    }

    const dependencyIds: string[] = [];
    for (const dependsOnTaskId of dependencyTaskIds) {
      const now = this.store.now();
      const upstream = this.requireTask(dependsOnTaskId);
      const dependency: TaskDependency = {
        id: this.store.createId(),
        taskId: task.id,
        dependsOnTaskId,
        state: upstream.status === "done" ? "completed" : "waiting",
        createdAt: now,
        updatedAt: now
      };
      this.store.saveDependency(dependency);
      dependencyIds.push(dependency.id);
    }

    this.store.saveTask({ ...task, dependencyIds, blockedByTaskIds: dependencyTaskIds, updatedAt: this.store.now() });
  }

  private assignmentFor(
    complexity: TaskComplexity,
    roles: ReturnType<RuntimeStore["listRoles"]>,
    providers: ReturnType<RuntimeStore["listProviders"]>
  ): { roleId: string | null; providerConnectionId: string | null } {
    const localRole = roles.find((role) => role.roleType === "local_worker");
    const cloudRole = roles.find((role) => role.roleType === "cloud_worker");
    const architectureRole = roles.find((role) => role.roleType === "architecture");

    if (complexity === "simple" || complexity === "average") {
      return {
        roleId: localRole?.id ?? null,
        providerConnectionId: localRole?.defaultProviderConnectionId ?? providers.find((provider) => provider.providerId === "ollama")?.id ?? null
      };
    }

    return {
      roleId: (complexity === "difficult" ? architectureRole?.id : cloudRole?.id) ?? null,
      providerConnectionId:
        (complexity === "difficult" ? architectureRole?.defaultProviderConnectionId : cloudRole?.defaultProviderConnectionId) ??
        providers.find((provider) => provider.kind === "cloud_account")?.id ??
        null
    };
  }

  private audit(input: Parameters<RuntimeStore["audit"]>[0]) {
    const event = this.store.audit(input);
    this.events.publish({ type: "audit.created", event });
  }

  private requireProject(projectId: string): Project {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new Error(`Project ${projectId} was not found.`);
    }
    return project;
  }

  private requireBoard(boardId: string): Board {
    const board = this.store.getBoard(boardId);
    if (!board) {
      throw new Error(`Board ${boardId} was not found.`);
    }
    return board;
  }

  private requireTask(taskId: string): TaskCard {
    const task = this.store.getTask(taskId);
    if (!task) {
      throw new Error(`Task ${taskId} was not found.`);
    }
    return task;
  }

  private requireProviderConnection(providerConnectionId: string): ProviderConnection {
    const connection = this.store.listProviders().find((provider) => provider.id === providerConnectionId);
    if (!connection) {
      throw new Error(`Provider connection ${providerConnectionId} was not found.`);
    }
    return connection;
  }
}

function resolveChatWorkspaceRoot(project: Project | undefined, workspaceRoot?: string | null): string {
  if (!workspaceRoot) {
    return project?.rootPath ?? process.cwd();
  }

  const resolved = path.resolve(workspaceRoot);
  if (!project) {
    return resolved;
  }

  const projectRoot = path.resolve(project.rootPath);
  const worktreeRoot = path.resolve(os.homedir(), ".ai-team", "agent-worktrees", project.id);
  if (!isSameOrSubpath(resolved, projectRoot) && !isSameOrSubpath(resolved, worktreeRoot)) {
    throw new Error("Workspace root must be inside the selected project or its managed agent worktree folder.");
  }

  if (!fs.existsSync(resolved)) {
    throw new Error(`Workspace root does not exist: ${resolved}`);
  }

  if (!fs.statSync(resolved).isDirectory()) {
    throw new Error(`Workspace root is not a folder: ${resolved}`);
  }

  return resolved;
}

function isSameOrSubpath(candidate: string, root: string): boolean {
  const normalizedCandidate = normalizeForCompare(candidate);
  const normalizedRoot = normalizeForCompare(root);
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`);
}

function normalizeForCompare(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

async function isGitRepository(cwd: string): Promise<boolean> {
  const result = await runGit(["rev-parse", "--is-inside-work-tree"], cwd);
  return result.exitCode === 0 && /true/i.test(result.stdout);
}

async function ensureGitRepository(projectRoot: string): Promise<void> {
  if (await isGitRepository(projectRoot)) {
    return;
  }

  const result = await runGit(["init"], projectRoot);
  if (result.exitCode !== 0) {
    throw new Error(`Could not initialize git repository: ${result.stderr || result.stdout || "git init failed"}`);
  }
}

async function ensureAgentWorktree(projectRoot: string, workspaceRoot: string, branchName: string): Promise<string> {
  fs.mkdirSync(path.dirname(workspaceRoot), { recursive: true });

  if (await isGitRepository(workspaceRoot).catch(() => false)) {
    await ensureWorktreeBranch(workspaceRoot, branchName);
    return workspaceRoot;
  }

  if (fs.existsSync(workspaceRoot) && fs.readdirSync(workspaceRoot).length > 0) {
    throw new Error(`Agent workspace exists but is not a git worktree: ${workspaceRoot}`);
  }

  const hasHead = (await runGit(["rev-parse", "--verify", "HEAD"], projectRoot)).exitCode === 0;
  if (!hasHead) {
    const checkout = await runGit(["checkout", "-B", branchName], projectRoot);
    if (checkout.exitCode !== 0) {
      throw new Error(`Could not create branch ${branchName}: ${checkout.stderr || checkout.stdout}`);
    }
    return projectRoot;
  }

  const projectRootBranch = await getCurrentGitBranch(projectRoot).catch(() => undefined);
  if (projectRootBranch === branchName) {
    return projectRoot;
  }

  const branchExists = (await runGit(["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`], projectRoot)).exitCode === 0;
  const args = branchExists
    ? ["worktree", "add", workspaceRoot, branchName]
    : ["worktree", "add", "-b", branchName, workspaceRoot, "HEAD"];
  const result = await runGit(args, projectRoot, 120_000);
  if (result.exitCode !== 0) {
    throw new Error(`Could not prepare branch ${branchName}: ${result.stderr || result.stdout}`);
  }

  return workspaceRoot;
}

async function ensureWorktreeBranch(workspaceRoot: string, branchName: string): Promise<void> {
  const currentBranch = await getCurrentGitBranch(workspaceRoot).catch(() => undefined);
  if (currentBranch === branchName) {
    return;
  }

  const result = await runGit(["checkout", branchName], workspaceRoot);
  if (result.exitCode !== 0) {
    throw new Error(`Could not switch worktree to ${branchName}: ${result.stderr || result.stdout}`);
  }
}

async function getCurrentGitBranch(cwd: string): Promise<string> {
  const result = await runGit(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || result.stdout || "Could not read current branch.");
  }
  return result.stdout.trim();
}

function agentBranchName(agentName: string, agentId: string): string {
  return `agents/${slugForPath(agentName)}-${slugForPath(agentId).slice(0, 32)}`;
}

function slugForPath(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "agent";
}

function runGit(args: string[], cwd: string, timeoutMs = 30_000): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd,
      env: approvedCommandEnvironment(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      resolve({ stdout, stderr: error.message, exitCode: 1 });
    });
    child.on("close", (exitCode) => {
      clearTimeout(timeout);
      resolve({
        stdout,
        stderr: timedOut ? `${stderr}\nGit command timed out.` : stderr,
        exitCode: timedOut ? 1 : exitCode
      });
    });
  });
}

function openVSCode(workspaceRoot: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("code", ["-n", workspaceRoot], {
      detached: true,
      env: approvedCommandEnvironment(),
      shell: process.platform === "win32",
      stdio: "ignore",
      windowsHide: true
    });
    child.once("error", reject);
    child.unref();
    setTimeout(resolve, 50);
  });
}

function formatChatPrompt(prompt: string, messages: Array<{ role: "user" | "model" | "system"; content: string }>): string {
  const recentMessages = formatRecentChatMessages(messages);

  if (recentMessages.length === 0) {
    return prompt;
  }

  return `Recent conversation:\n${recentMessages.join("\n\n")}\n\nCurrent user message:\n${prompt}`;
}

function formatRecentChatMessages(messages: Array<{ role: "user" | "model" | "system"; content: string }>): string[] {
  return messages
    .slice(-8)
    .map((message) => `${labelForChatRole(message.role)}: ${message.content.trim()}`)
    .filter((line) => !line.endsWith(":"));
}

function labelForChatRole(role: "user" | "model" | "system"): string {
  if (role === "model") {
    return "Assistant";
  }
  if (role === "system") {
    return "System";
  }
  return "User";
}

function chatSystemPrompt(): string {
  return [
    "You are speaking in the AI Team Kanban chat tab. Answer the user's prompt directly.",
    "You may inspect the workspace, edit project files, and run useful workspace commands.",
    "Most commands may run directly. The only normal chat actions that need human approval first are install/package-manager commands and delete/remove commands.",
    "Before running an install/delete/remove command, do not execute the action yet. Respond exactly in this format:",
    "APPROVAL_REQUIRED",
    "Command: <the exact command to run>",
    "Reason: <why this command is needed>",
    "After the user approves it in the chat window, the desktop runtime will execute it and continue from the command output."
  ].join("\n");
}

function parseApprovalRequest(output: string):
  | {
      command: string;
      reason: string;
      visibleMessage: string;
    }
  | undefined {
  const match = /APPROVAL_REQUIRED\s+Command:\s*(?<command>.+?)(?:\r?\n|\r)+Reason:\s*(?<reason>[\s\S]+)/i.exec(output.trim());
  const command = match?.groups?.command?.trim();
  const reason = match?.groups?.reason?.trim();
  if (!command || !requiresChatApproval(command)) {
    return undefined;
  }

  return {
    command,
    reason: reason || "The model requested human approval before running this command.",
    visibleMessage: "Human approval is required before running this command."
  };
}

function approvalRequestFromFailedCommand(chunk: ProviderRunChunk, seenCommands: Set<string>): ProviderRunChunk | undefined {
  if (chunk.type !== "command") {
    return undefined;
  }

  const command = chunkStringData(chunk, "command") ?? chunk.content;
  if (!command || seenCommands.has(command)) {
    return undefined;
  }

  if (!requiresChatApproval(command)) {
    return undefined;
  }

  const status = chunkStringData(chunk, "status") ?? "";
  const output = `${chunkStringData(chunk, "output") ?? ""}\n${chunkStringData(chunk, "stderr") ?? ""}`;
  if (!/failed|declined|blocked/i.test(status) && !/EPERM|EACCES|blocked by policy|rejected/i.test(output)) {
    return undefined;
  }

  if (!/EPERM|EACCES|blocked by policy|rejected|permission|not permitted/i.test(output)) {
    return undefined;
  }

  seenCommands.add(command);
  return {
    type: "approval_request",
    content: "This install/delete command needs your approval before the desktop runtime runs it.",
    data: {
      command,
      reason: "Install and delete commands are held for human approval. Approving will run the exact command from the runtime process and stream stdout/stderr live."
    }
  };
}

function requiresChatApproval(command: string): boolean {
  const normalized = command.trim().replace(/^["'](.+)["']$/, "$1").toLowerCase();
  const packageInstallPatterns = [
    /\bnpm(?:\.cmd)?\s+(?:i|install|add)\b/,
    /\bpnpm(?:\.cmd)?\s+(?:i|install|add)\b/,
    /\byarn(?:\.cmd)?\s+(?:add|install)\b/,
    /\bbun(?:\.cmd)?\s+(?:add|install)\b/,
    /\bpip(?:3)?(?:\.exe)?\s+install\b/,
    /\bpython(?:3)?(?:\.exe)?\s+-m\s+pip\s+install\b/,
    /\buv(?:\.exe)?\s+(?:add|pip\s+install)\b/,
    /\bcargo(?:\.exe)?\s+install\b/,
    /\bgo(?:\.exe)?\s+install\b/,
    /\bwinget(?:\.exe)?\s+install\b/,
    /\bchoco(?:\.exe)?\s+install\b/,
    /\bscoop(?:\.cmd)?\s+install\b/,
    /\bbrew\s+install\b/,
    /\bapt(?:-get)?\s+install\b/,
    /\bdnf\s+install\b/,
    /\byum\s+install\b/
  ];
  const deletePatterns = [
    /\bremove-item\b/,
    /\brm\s+(?:-[a-z]*[rf][a-z]*\s+)?/,
    /\brmdir\b/,
    /\brd\s+/,
    /\bdel\s+/,
    /\berase\s+/,
    /\bunlink\s+/,
    /\bgit\s+clean\b/,
    /\bnpm(?:\.cmd)?\s+(?:remove|rm|uninstall|un)\b/,
    /\bpnpm(?:\.cmd)?\s+(?:remove|rm|uninstall|un)\b/,
    /\byarn(?:\.cmd)?\s+(?:remove|uninstall)\b/,
    /\bbun(?:\.cmd)?\s+remove\b/,
    /\bpip(?:3)?(?:\.exe)?\s+uninstall\b/,
    /\bpython(?:3)?(?:\.exe)?\s+-m\s+pip\s+uninstall\b/
  ];

  return [...packageInstallPatterns, ...deletePatterns].some((pattern) => pattern.test(normalized));
}

function formatApprovedCommandSummary(
  command: string,
  result: { output: string; stderr: string; exitCode: number | null }
): string {
  const output = result.output.trim() || result.stderr.trim() || "No command output.";
  return [`Approved command executed: ${command}`, `Exit code: ${result.exitCode ?? "unknown"}`, output].join("\n\n");
}

function formatApprovedCommandContinuationPrompt(
  command: string,
  result: { output: string; stderr: string; exitCode: number | null },
  messages: Array<{ role: "user" | "model" | "system"; content: string }>
): string {
  const recentMessages = formatRecentChatMessages(messages);
  const recentConversation = recentMessages.length > 0 ? `Recent conversation:\n${recentMessages.join("\n\n")}` : "";
  const commandResult = [
    `The user approved this command in the chat window, and the platform executed it:`,
    command,
    `Exit code: ${result.exitCode ?? "unknown"}`,
    "Stdout:",
    result.output || "(empty)",
    "Stderr:",
    result.stderr || "(empty)",
    "Continue the conversation using this result. Do not rerun the same command unless the user asks."
  ].join("\n");

  return recentConversation ? `${recentConversation}\n\n${commandResult}` : commandResult;
}

function runApprovedChatCommand(
  command: string,
  cwd: string,
  onOutput: (stream: "stdout" | "stderr", content: string) => void = () => {},
  timeoutMs = 300_000
): Promise<{ output: string; stderr: string; exitCode: number | null }> {
  return new Promise((resolve, reject) => {
    const isWindows = process.platform === "win32";
    const child = spawn(
      isWindows ? "powershell.exe" : "sh",
      isWindows ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command] : ["-lc", command],
      {
        cwd,
        env: approvedCommandEnvironment(),
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      }
    );
    let output = "";
    let stderr = "";
    let timedOut = false;

    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      const content = chunk.toString();
      output += content;
      onOutput("stdout", content);
    });
    child.stderr.on("data", (chunk) => {
      const content = chunk.toString();
      stderr += content;
      onOutput("stderr", content);
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (exitCode) => {
      clearTimeout(timeout);
      if (timedOut) {
        reject(new Error("Approved chat command timed out."));
        return;
      }
      resolve({ output, stderr, exitCode });
    });
  });
}

function approvedCommandEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "Path";
  const existingPath = env[pathKey] ?? "";
  const additions =
    process.platform === "win32" ? [path.join(os.homedir(), "AppData", "Roaming", "npm")] : [path.join(os.homedir(), ".local", "bin")];
  const separator = process.platform === "win32" ? ";" : ":";
  const segments = existingPath.split(separator).filter(Boolean);

  for (const addition of additions) {
    if (!segments.some((segment) => segment.toLowerCase() === addition.toLowerCase())) {
      segments.push(addition);
    }
  }

  env[pathKey] = segments.join(separator);
  return env;
}

function chunkStringData(chunk: ProviderRunChunk, key: string): string | undefined {
  const value = chunk.data?.[key];
  return typeof value === "string" ? value : undefined;
}
