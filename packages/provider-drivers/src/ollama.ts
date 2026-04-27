import crypto from "node:crypto";
import type {
  ProviderCapability,
  ProviderConnection,
  ProviderDetection,
  ProviderId,
  ProviderRunChunk,
  ProviderRunRequest,
  ProviderSession,
  TaskCard
} from "@ai-team/contracts";
import { fallbackProviderModels } from "./modelCatalog";
import { readVersion, resolveExecutable } from "./process";

const defaultBaseUrl = "http://127.0.0.1:11434";

export class OllamaDriver {
  id: ProviderId = "ollama";
  label = "Ollama";
  executable = "ollama";

  capabilities(): ProviderCapability[] {
    return [
      {
        id: "ollama:local-work",
        label: "Local simple and average work",
        planning: true,
        execution: true,
        review: true,
        guardedTools: true,
        supportsDirectChat: true
      }
    ];
  }

  async detect(): Promise<ProviderDetection> {
    const executablePath = await resolveExecutable(this.executable);
    const serverHealthy = await this.ping();

    if (!executablePath && !serverHealthy) {
      return {
        providerId: this.id,
        available: false,
        health: "missing",
        message: "Ollama CLI/server was not found. Install Ollama or start its local service.",
        capabilities: this.capabilities()
      };
    }

    return {
      providerId: this.id,
      available: true,
      ...(executablePath ? { executablePath } : {}),
      ...(executablePath ? await readVersion(this.executable).then((version) => (version ? { version } : {})) : {}),
      health: serverHealthy ? "healthy" : "degraded",
      message: serverHealthy ? "Ollama local server is reachable." : "Ollama CLI found, but local server is not reachable.",
      capabilities: this.capabilities()
    };
  }

  async connect(accountLabel = "Local Ollama"): Promise<ProviderConnection> {
    const detection = await this.detect();
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      providerId: this.id,
      kind: "local",
      accountLabel,
      authHealth: detection.health,
      executablePath: detection.executablePath ?? null,
      baseUrl: defaultBaseUrl,
      lastVerifiedAt: now,
      capabilities: this.capabilities(),
      metadata: {
        detectionMessage: detection.message,
        version: detection.version ?? null
      },
      createdAt: now,
      updatedAt: now
    };
  }

  async verify(_connection: ProviderConnection): Promise<ProviderDetection> {
    return this.detect();
  }

  async listModels(connection: ProviderConnection): Promise<string[]> {
    const baseUrl = connection.baseUrl ?? defaultBaseUrl;
    try {
      const response = await fetch(`${baseUrl}/api/tags`);
      if (!response.ok) {
        return [];
      }
      const body = (await response.json()) as { models?: Array<{ name: string }> };
      const localModels = body.models?.map((model) => model.name).filter(Boolean) ?? [];
      return localModels.length > 0 ? localModels.slice(0, 3) : fallbackProviderModels.ollama;
    } catch {
      return fallbackProviderModels.ollama;
    }
  }

  async startSession(connection: ProviderConnection, task?: TaskCard): Promise<ProviderSession> {
    const models = await this.listModels(connection);
    return {
      id: crypto.randomUUID(),
      providerId: this.id,
      model: models[0] ?? "llama3.2",
      ...(task?.id ? { taskId: task.id } : {})
    };
  }

  async *streamRun(request: ProviderRunRequest): AsyncGenerator<ProviderRunChunk> {
    yield { type: "started", content: "Ollama local session started." };

    try {
      const response = await fetch(`${defaultBaseUrl}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: request.session.model ?? "llama3.2",
          prompt: request.prompt,
          system: request.systemPrompt,
          stream: false
        })
      });

      if (!response.ok) {
        yield { type: "error", content: `Ollama returned HTTP ${response.status}.` };
        return;
      }

      const body = (await response.json()) as { response?: string };
      yield { type: "text", content: body.response ?? "" };
      yield { type: "completed", content: "Ollama run completed." };
    } catch (error) {
      yield {
        type: "error",
        content: error instanceof Error ? error.message : "Ollama run failed."
      };
    }
  }

  async cancel(_sessionId: string): Promise<void> {
    return;
  }

  private async ping(): Promise<boolean> {
    try {
      const response = await fetch(`${defaultBaseUrl}/api/tags`, { method: "GET" });
      return response.ok;
    } catch {
      return false;
    }
  }
}
