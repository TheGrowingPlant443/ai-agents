import crypto from "node:crypto";
import type {
  ProviderCapability,
  ProviderConnection,
  ProviderDetection,
  ProviderDriver,
  ProviderId,
  ProviderRunChunk,
  ProviderRunRequest,
  ProviderSession,
  TaskCard
} from "@ai-team/contracts";
import { readVersion, resolveExecutable } from "./process";
import { topProviderModels } from "./modelCatalog";

export abstract class CliProviderDriver implements ProviderDriver {
  abstract id: ProviderId;
  abstract label: string;
  abstract executable: string;
  abstract kind: ProviderConnection["kind"];

  async detect(): Promise<ProviderDetection> {
    const executablePath = await resolveExecutable(this.executable);
    if (!executablePath) {
      return {
        providerId: this.id,
        available: false,
        health: "missing",
        message: `${this.label} CLI was not found on PATH.`,
        capabilities: this.capabilities()
      };
    }

    return {
      providerId: this.id,
      available: true,
      executablePath,
      ...(await readVersion(this.executable).then((version) => (version ? { version } : {}))),
      health: "healthy",
      message: `${this.label} CLI was detected.`,
      capabilities: this.capabilities()
    };
  }

  async connect(accountLabel = this.label): Promise<ProviderConnection> {
    const detection = await this.detect();
    return {
      id: crypto.randomUUID(),
      providerId: this.id,
      kind: this.kind,
      accountLabel,
      authHealth: detection.health,
      executablePath: detection.executablePath ?? null,
      baseUrl: null,
      lastVerifiedAt: new Date().toISOString(),
      capabilities: this.capabilities(),
      metadata: {
        detectionMessage: detection.message,
        version: detection.version ?? null
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  }

  async verify(_connection: ProviderConnection): Promise<ProviderDetection> {
    return this.detect();
  }

  async listModels(_connection: ProviderConnection): Promise<string[]> {
    return topProviderModels(this.id);
  }

  async startSession(_connection: ProviderConnection, task?: TaskCard): Promise<ProviderSession> {
    return {
      id: crypto.randomUUID(),
      providerId: this.id,
      model: this.label,
      ...(task?.id ? { taskId: task.id } : {})
    };
  }

  async *streamRun(request: ProviderRunRequest): AsyncGenerator<ProviderRunChunk> {
    yield {
      type: "started",
      content: `${this.label} does not support direct chat in this connector yet.`
    };
    yield {
      type: "error",
      content: `${this.label} is connected for guarded planning/review, but direct chat has not been implemented for this provider yet.`,
      data: {
        promptPreview: request.prompt.slice(0, 240)
      }
    };
    yield { type: "completed", content: `${this.label} run completed.` };
  }

  async cancel(_sessionId: string): Promise<void> {
    return;
  }

  abstract capabilities(): ProviderCapability[];
}

export function guardedPlanningCapabilities(id: string, label: string): ProviderCapability[] {
  return [
    {
      id: `${id}:planning`,
      label: `${label} planning`,
      planning: true,
      execution: false,
      review: true,
      guardedTools: true,
      supportsDirectChat: false
    }
  ];
}
