import type {
  ActionProposal,
  AgentWorkspaceInfo,
  AgentWorkspaceRequest,
  AuditEvent,
  BoardState,
  ChatRunRequest,
  ChatRunResponse,
  ChatExecuteCommandRequest,
  CreateProjectRequest,
  ProviderRunChunk,
  ProviderConnection,
  ReviewOutcome,
  TaskStatus,
  UpdateTaskRequest
} from "@ai-team/contracts";

export const runtimeBaseUrl = import.meta.env.VITE_RUNTIME_URL ?? "http://127.0.0.1:41417";
export const runtimeWsUrl = runtimeBaseUrl.replace(/^http/, "ws");

async function fetchRuntime(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new Error(
      `Runtime is offline at ${runtimeBaseUrl}. Start it with \`npm run dev:runtime\` or launch the desktop app with \`npm run tauri:dev -w @ai-team/desktop\`.`
    );
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchRuntime(`${runtimeBaseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers
    }
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(body.message ?? response.statusText);
  }

  return response.json() as Promise<T>;
}

type ChatStreamFrame =
  | { type: "chunk"; chunk: ProviderRunChunk }
  | { type: "final"; response: ChatRunResponse }
  | { type: "error"; message: string };

async function streamRequest(
  path: string,
  input: ChatRunRequest | ChatExecuteCommandRequest,
  onChunk: (chunk: ProviderRunChunk) => void
): Promise<ChatRunResponse> {
  const response = await fetchRuntime(`${runtimeBaseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(body.message ?? response.statusText);
  }

  if (!response.body) {
    throw new Error("Runtime did not return a readable chat stream.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalResponse: ChatRunResponse | undefined;

  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) {
        continue;
      }
      const frame = JSON.parse(line) as ChatStreamFrame;
      if (frame.type === "chunk") {
        onChunk(frame.chunk);
      } else if (frame.type === "final") {
        finalResponse = frame.response;
      } else if (frame.type === "error") {
        throw new Error(frame.message);
      }
    }

    if (done) {
      break;
    }
  }

  if (!finalResponse) {
    throw new Error("Chat stream ended without a final response.");
  }

  return finalResponse;
}

export const api = {
  bootstrap: () => request<{ projects: BoardState["project"][]; providers: ProviderConnection[] }>("/api/bootstrap"),
  createProject: (input: CreateProjectRequest) =>
    request<BoardState>("/api/projects", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  getBoard: (projectId: string) => request<BoardState>(`/api/projects/${projectId}/board`),
  updateTask: (taskId: string, patch: UpdateTaskRequest | { status: TaskStatus }) =>
    request<BoardState>(`/api/tasks/${taskId}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),
  startTask: (taskId: string) =>
    request<BoardState>(`/api/tasks/${taskId}/start`, {
      method: "POST",
      body: JSON.stringify({})
    }),
  completeTask: (taskId: string, notes: string[] = []) =>
    request<BoardState>(`/api/tasks/${taskId}/complete`, {
      method: "POST",
      body: JSON.stringify({ notes })
    }),
  reviewTask: (taskId: string, outcome: ReviewOutcome, comments: string[]) =>
    request<BoardState>(`/api/tasks/${taskId}/review`, {
      method: "POST",
      body: JSON.stringify({ outcome, comments })
    }),
  detectProviders: () => request<ProviderConnection[]>("/api/providers/detect"),
  listProviderModels: (providerConnectionId: string) =>
    request<string[]>(`/api/providers/${encodeURIComponent(providerConnectionId)}/models`),
  runChat: (input: ChatRunRequest) =>
    request<ChatRunResponse>("/api/chat/run", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  streamChat: (input: ChatRunRequest, onChunk: (chunk: ProviderRunChunk) => void) =>
    streamRequest("/api/chat/stream", input, onChunk),
  executeChatCommand: (input: ChatExecuteCommandRequest) =>
    request<ChatRunResponse>("/api/chat/execute-command", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  streamExecuteChatCommand: (input: ChatExecuteCommandRequest, onChunk: (chunk: ProviderRunChunk) => void) =>
    streamRequest("/api/chat/execute-command/stream", input, onChunk),
  prepareAgentWorkspace: (input: AgentWorkspaceRequest) =>
    request<AgentWorkspaceInfo>("/api/agents/workspace/prepare", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  openAgentWorkspaceInVSCode: (input: AgentWorkspaceRequest) =>
    request<AgentWorkspaceInfo>("/api/agents/workspace/open-vscode", {
      method: "POST",
      body: JSON.stringify(input)
    }),
  getProposals: (projectId?: string) =>
    request<ActionProposal[]>(`/api/proposals${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  getAudit: (projectId?: string) =>
    request<AuditEvent[]>(`/api/audit${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`),
  pauseProject: (projectId: string, paused: boolean) =>
    request<BoardState>(`/api/projects/${projectId}/pause`, {
      method: "PATCH",
      body: JSON.stringify({ paused })
    })
};
