import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import {
  type ChatRunResponse,
  type AgentWorkspaceInfo,
  agentWorkspaceSchema,
  createProjectSchema,
  chatExecuteCommandSchema,
  chatRunSchema,
  managerPlanSchema,
  proposalRequestSchema,
  reviewTaskSchema,
  updateTaskSchema,
  type ProviderRunChunk,
  type RuntimeHealth
} from "@ai-team/contracts";
import { RuntimeStore } from "./db/store";
import { EventHub } from "./events";
import { Orchestrator } from "./orchestrator";

export interface RuntimeServerOptions {
  host?: string;
  port?: number;
  databasePath?: string | undefined;
}

export async function createRuntimeServer(options: RuntimeServerOptions = {}) {
  const startedAt = Date.now();
  const store = await RuntimeStore.open(options.databasePath);
  const events = new EventHub();
  const orchestrator = new Orchestrator(store, events);
  const app = Fastify({ logger: true });

  await app.register(cors, { origin: true });
  await app.register(websocket);

  app.get("/health", async (): Promise<RuntimeHealth> => ({
    ok: true,
    version: "0.1.0",
    databasePath: store.databasePath,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000)
  }));

  app.get("/ws", { websocket: true }, (socket) => {
    const unsubscribe = events.subscribe((event) => {
      socket.send(JSON.stringify(event));
    });
    socket.on("close", unsubscribe);
  });

  app.get("/api/bootstrap", async () => ({
    projects: store.getProjects(),
    providers: await orchestrator.detectProviders()
  }));

  app.get("/api/projects", async () => store.getProjects());

  app.post("/api/projects", async (request, reply) => {
    const input = createProjectSchema.parse(request.body);
    const state = await orchestrator.createProject(input);
    return reply.code(201).send(state);
  });

  app.patch("/api/projects/:projectId/pause", async (request) => {
    const { projectId } = request.params as { projectId: string };
    const { paused } = request.body as { paused: boolean };
    return orchestrator.pauseProject(projectId, Boolean(paused));
  });

  app.get("/api/projects/:projectId/board", async (request, reply) => {
    const { projectId } = request.params as { projectId: string };
    const state = store.getBoardState(projectId);
    if (!state) {
      return reply.code(404).send({ message: "Project board was not found." });
    }
    return state;
  });

  app.post("/api/manager/plan", async (request, reply) => {
    const input = managerPlanSchema.parse(request.body);
    if (input.projectId) {
      return orchestrator.addPlanToProject(input.projectId, input.goal);
    }

    if (!input.name || !input.rootPath) {
      return reply.code(400).send({ message: "name and rootPath are required when creating a project from a plan." });
    }

    return reply.code(201).send(
      await orchestrator.createProject({
        name: input.name,
        goal: input.goal,
        rootPath: input.rootPath
      })
    );
  });

  app.patch("/api/tasks/:taskId", async (request) => {
    const { taskId } = request.params as { taskId: string };
    const parsed = updateTaskSchema.parse(request.body);
    const patch = Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined));
    return orchestrator.updateTask(taskId, patch);
  });

  app.post("/api/tasks/:taskId/start", async (request) => {
    const { taskId } = request.params as { taskId: string };
    return orchestrator.startTask(taskId);
  });

  app.post("/api/tasks/:taskId/complete", async (request) => {
    const { taskId } = request.params as { taskId: string };
    const body = request.body as { notes?: string[] };
    return orchestrator.completeTask(taskId, body.notes ?? []);
  });

  app.post("/api/tasks/:taskId/review", async (request) => {
    const { taskId } = request.params as { taskId: string };
    const body = reviewTaskSchema.parse(request.body);
    return orchestrator.reviewTask({
      taskId,
      outcome: body.outcome,
      comments: body.comments,
      ...(body.reviewerRoleId !== undefined ? { reviewerRoleId: body.reviewerRoleId } : {}),
      ...(body.providerConnectionId !== undefined ? { providerConnectionId: body.providerConnectionId } : {})
    });
  });

  app.get("/api/providers/detect", async () => orchestrator.detectProviders());

  app.get("/api/providers/:providerConnectionId/models", async (request) => {
    const { providerConnectionId } = request.params as { providerConnectionId: string };
    return orchestrator.listProviderModels(providerConnectionId);
  });

  app.post("/api/chat/run", async (request) => {
    const body = chatRunSchema.parse(request.body);
    return orchestrator.chat(body);
  });

  app.post("/api/chat/stream", async (request, reply) => {
    const body = chatRunSchema.parse(request.body);
    reply.hijack();
    streamNdjsonResponse(reply.raw, (write) => orchestrator.streamChat(body, (chunk) => write({ type: "chunk", chunk })));
  });

  app.post("/api/chat/execute-command", async (request) => {
    const body = chatExecuteCommandSchema.parse(request.body);
    return orchestrator.executeChatCommand(body);
  });

  app.post("/api/chat/execute-command/stream", async (request, reply) => {
    const body = chatExecuteCommandSchema.parse(request.body);
    reply.hijack();
    streamNdjsonResponse(reply.raw, (write) =>
      orchestrator.streamExecuteChatCommand(body, (chunk) => write({ type: "chunk", chunk }))
    );
  });

  app.post("/api/agents/workspace/prepare", async (request): Promise<AgentWorkspaceInfo> => {
    const body = agentWorkspaceSchema.parse(request.body);
    return orchestrator.prepareAgentWorkspace(body);
  });

  app.post("/api/agents/workspace/open-vscode", async (request): Promise<AgentWorkspaceInfo> => {
    const body = agentWorkspaceSchema.parse(request.body);
    return orchestrator.openAgentWorkspaceInVSCode(body);
  });

  app.get("/api/proposals", async (request) => {
    const query = request.query as { projectId?: string };
    return store.listProposals(query.projectId);
  });

  app.post("/api/proposals/evaluate", async (request) => {
    const parsed = proposalRequestSchema.parse(request.body);
    const input = Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined)) as typeof parsed;
    return orchestrator.evaluateProposal(input);
  });

  app.get("/api/audit", async (request) => {
    const query = request.query as { projectId?: string };
    return store.listAudit(query.projectId);
  });

  return {
    app,
    store,
    events,
    orchestrator,
    listen: () => app.listen({ host: options.host ?? "127.0.0.1", port: options.port ?? 41417 })
  };
}

type ChatStreamFrame =
  | { type: "chunk"; chunk: ProviderRunChunk }
  | { type: "final"; response: ChatRunResponse }
  | { type: "error"; message: string };

function streamNdjsonResponse(
  response: NodeJS.WritableStream & { writeHead(statusCode: number, headers?: Record<string, string>): void; end(): void },
  run: (write: (frame: ChatStreamFrame) => void) => Promise<ChatRunResponse>
): void {
  response.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  });

  const write = (frame: ChatStreamFrame) => {
    response.write(`${JSON.stringify(frame)}\n`);
  };

  void run(write)
    .then((result) => write({ type: "final", response: result }))
    .catch((error) => {
      write({
        type: "error",
        message: error instanceof Error ? error.message : "Chat stream failed."
      });
    })
    .finally(() => response.end());
}
