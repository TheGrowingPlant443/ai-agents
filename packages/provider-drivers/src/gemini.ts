import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  JsonValue,
  ProviderCapability,
  ProviderConnection,
  ProviderDetection,
  ProviderId,
  ProviderRunChunk,
  ProviderRunRequest,
  ProviderSession,
  TaskCard
} from "@ai-team/contracts";
import { CliProviderDriver } from "./base";
import { fallbackProviderModels } from "./modelCatalog";
import { readVersion, resolveExecutable, spawnExecutable } from "./process";

export const geminiDefaultModel = "gemini-3-pro-preview";
const geminiChatTimeoutMs = 180_000;

export class GeminiDriver extends CliProviderDriver {
  id: ProviderId = "gemini";
  label = "Gemini CLI";
  executable = "gemini";
  kind: ProviderConnection["kind"] = "cloud_account";

  override async detect(): Promise<ProviderDetection> {
    const executablePath = await resolveGeminiExecutable();
    if (!executablePath) {
      return {
        providerId: this.id,
        available: false,
        health: "missing",
        message: "Gemini CLI was not found on PATH. Install it with `npm install -g @google/gemini-cli`.",
        capabilities: this.capabilities()
      };
    }

    const version = await readVersion(executablePath);
    const auth = readGeminiAuthStatus();

    return {
      providerId: this.id,
      available: auth.healthy,
      executablePath,
      ...(version ? { version } : {}),
      health: auth.healthy ? "healthy" : "degraded",
      message: auth.message,
      capabilities: this.capabilities()
    };
  }

  override async listModels(_connection: ProviderConnection): Promise<string[]> {
    return uniqueModels([readGeminiSettingsModel(), geminiDefaultModel, ...fallbackProviderModels.gemini]).slice(0, 3);
  }

  override async startSession(_connection: ProviderConnection, task?: TaskCard): Promise<ProviderSession> {
    return {
      id: crypto.randomUUID(),
      providerId: this.id,
      model: geminiDefaultModel,
      ...(task?.id ? { taskId: task.id } : {})
    };
  }

  override async *streamRun(request: ProviderRunRequest): AsyncGenerator<ProviderRunChunk> {
    const executablePath =
      typeof request.context?.executablePath === "string" ? request.context.executablePath : await resolveGeminiExecutable();
    if (!executablePath) {
      yield {
        type: "error",
        content: "Gemini CLI was not found. Install it with `npm install -g @google/gemini-cli`, then try again."
      };
      return;
    }

    const auth = readGeminiAuthStatus();
    if (!auth.healthy) {
      yield {
        type: "error",
        content: "Gemini CLI is not signed in. Run `gemini` once and complete the login flow, then try again.",
        data: { detail: auth.message }
      };
      return;
    }

    const model = request.session.model?.trim() || geminiDefaultModel;
    const args = buildGeminiExecArgs({ model });
    const cwd = typeof request.context?.workspaceRoot === "string" ? request.context.workspaceRoot : process.cwd();
    const prompt = composeGeminiPrompt(request);

    yield {
      type: "started",
      content: `Running Gemini CLI with ${model}.`,
      data: { model, cwd, executablePath }
    };

    let receivedError = false;
    try {
      let receivedText = false;
      let usage: Record<string, JsonValue> | undefined;
      const emittedAssistantText = new Set<string>();
      const emittedErrors = new Set<string>();
      const emittedProviderEvents = new Set<string>();

      for await (const event of streamGeminiExec({ executablePath, args, cwd, prompt, timeoutMs: geminiChatTimeoutMs })) {
        if (event.stream === "stderr") {
          const sanitized = sanitizeProviderText(event.content);
          if (!sanitized || isHarmlessGeminiStderr(sanitized) || emittedProviderEvents.has(sanitized)) {
            continue;
          }
          emittedProviderEvents.add(sanitized);
          yield {
            type: "provider_event",
            content: sanitized,
            data: { stream: "stderr", source: "gemini" }
          };
          continue;
        }

        const parsed = parseGeminiJsonLine(event.content);
        if (!parsed) {
          if (event.content.trim()) {
            yield {
              type: "process_output",
              content: event.content,
              data: { stream: "stdout", source: "gemini" }
            };
          }
          continue;
        }

        usage = parsed.usage ?? usage;
        for (const chunk of parsed.chunks) {
          if (chunk.type === "text" && chunk.content) {
            if (emittedAssistantText.has(chunk.content)) {
              continue;
            }
            emittedAssistantText.add(chunk.content);
            receivedText = true;
          }
          if (chunk.type === "error") {
            if (chunk.content && emittedErrors.has(chunk.content)) {
              continue;
            }
            if (chunk.content) {
              emittedErrors.add(chunk.content);
            }
            receivedError = true;
          }
          if (chunk.type === "provider_event" && chunk.content) {
            if (emittedProviderEvents.has(chunk.content)) {
              continue;
            }
            emittedProviderEvents.add(chunk.content);
          }
          yield chunk;
        }
      }

      if (!receivedText && !receivedError) {
        yield {
          type: "provider_event",
          content: "Gemini finished without producing assistant text."
        };
      }

      const completedChunk: ProviderRunChunk = { type: "completed", content: "Gemini chat completed." };
      if (usage) {
        completedChunk.data = { usage };
      }
      yield completedChunk;
    } catch (error) {
      if (!receivedError) {
        yield {
          type: "error",
          content: normalizeGeminiFailure(error instanceof Error ? error.message : "Gemini chat failed.")
        };
      }
    }
  }

  capabilities(): ProviderCapability[] {
    return [
      {
        id: "gemini:direct-chat",
        label: "Gemini CLI direct account chat",
        planning: true,
        execution: true,
        review: true,
        guardedTools: true,
        supportsDirectChat: true
      }
    ];
  }
}

export function buildGeminiExecArgs(input: { model?: string | undefined }): string[] {
  return [
    "--prompt",
    "",
    "--model",
    input.model?.trim() || geminiDefaultModel,
    "--output-format",
    "stream-json",
    "--approval-mode",
    "yolo",
    "--skip-trust"
  ];
}

export interface ParsedGeminiJsonLine {
  chunks: ProviderRunChunk[];
  usage?: Record<string, JsonValue> | undefined;
}

export function parseGeminiJsonLine(line: string): ParsedGeminiJsonLine | undefined {
  const event = parseJsonObject(line);
  if (!event) {
    return undefined;
  }

  const chunks: ProviderRunChunk[] = [];
  const eventType = stringValue(event.type) ?? "unknown";

  if (eventType === "init") {
    const model = stringValue(event.model);
    const sessionId = stringValue(event.session_id);
    chunks.push({
      type: "provider_event",
      content: `Gemini session ready${model ? ` (model ${model})` : ""}.`,
      data: {
        eventType: "init",
        ...(model ? { model } : {}),
        ...(sessionId ? { sessionId } : {})
      }
    });
    return { chunks };
  }

  if (eventType === "message") {
    const role = stringValue(event.role);
    if (role !== "assistant") {
      return { chunks };
    }
    const content = stringValue(event.content)?.trim();
    if (content) {
      chunks.push({ type: "text", content });
    }
    return { chunks };
  }

  if (eventType === "tool_use") {
    const toolName = stringValue(event.tool_name) ?? "tool";
    const parameters = recordValue(event.parameters);
    chunks.push({
      type: "command",
      content: formatGeminiToolUse(toolName, parameters),
      data: {
        itemId: stringValue(event.tool_id) ?? "tool_use",
        tool: toolName,
        input: (parameters ?? null) as JsonValue,
        status: "in_progress"
      }
    });
    return { chunks };
  }

  if (eventType === "tool_result") {
    const status = stringValue(event.status);
    const output = stringValue(event.output) ?? "";
    const isError = status === "error";
    chunks.push({
      type: isError ? "error" : "process_output",
      content: output || (isError ? "Tool returned an error." : "Tool returned no output."),
      data: {
        itemId: stringValue(event.tool_id) ?? "tool_result",
        stream: "stdout",
        source: "gemini-tool",
        ...(status ? { status } : {}),
        ...(isError ? { isError: true } : {})
      }
    });
    return { chunks };
  }

  if (eventType === "result") {
    const usage = jsonRecordValue(event.stats);
    const status = stringValue(event.status);
    if (status && status !== "success") {
      const message = stringValue(event.message) ?? `Gemini result status: ${status}.`;
      chunks.push({
        type: "error",
        content: normalizeGeminiFailure(sanitizeProviderText(message))
      });
    }
    return {
      chunks,
      ...(usage ? { usage } : {})
    };
  }

  if (eventType === "error") {
    const message = stringValue(event.message) ?? stringValue(recordValue(event.error)?.message);
    chunks.push({
      type: "error",
      content: normalizeGeminiFailure(sanitizeProviderText(message ?? "Gemini reported an error."))
    });
    return { chunks };
  }

  chunks.push({
    type: "provider_event",
    content: `Gemini event "${eventType}".`,
    data: { eventType }
  });
  return { chunks };
}

interface GeminiProcessEvent {
  stream: "stdout" | "stderr";
  content: string;
}

async function* streamGeminiExec(input: {
  executablePath: string;
  args: string[];
  cwd: string;
  prompt: string;
  timeoutMs: number;
}): AsyncGenerator<GeminiProcessEvent> {
  const queue = new AsyncEventQueue<GeminiProcessEvent>();
  const child = spawnExecutable(input.executablePath, input.args, {
    cwd: input.cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
  let stdoutBuffer = "";
  let stderr = "";
  let timedOut = false;

  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
  }, input.timeoutMs);

  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) {
      queue.push({ stream: "stdout", content: line });
    }
  });

  child.stderr.on("data", (chunk) => {
    const content = chunk.toString();
    stderr += content;
    queue.push({ stream: "stderr", content });
  });

  child.on("error", (error) => {
    clearTimeout(timeout);
    queue.fail(error);
  });

  child.on("close", (code) => {
    clearTimeout(timeout);
    if (stdoutBuffer.trim()) {
      queue.push({ stream: "stdout", content: stdoutBuffer });
    }
    if (timedOut) {
      queue.fail(new Error("Gemini chat timed out before returning a response."));
      return;
    }
    if (code !== 0) {
      queue.fail(new Error(stderr || `Gemini exited with code ${code}.`));
      return;
    }
    queue.end();
  });

  child.stdin.end(input.prompt);
  yield* queue;
}

class AsyncEventQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private waiting: (() => void) | undefined;
  private closed = false;
  private error: Error | undefined;

  push(item: T): void {
    this.items.push(item);
    this.wake();
  }

  end(): void {
    this.closed = true;
    this.wake();
  }

  fail(error: Error): void {
    this.error = error;
    this.closed = true;
    this.wake();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    while (true) {
      if (this.items.length > 0) {
        yield this.items.shift()!;
        continue;
      }
      if (this.error) {
        throw this.error;
      }
      if (this.closed) {
        return;
      }
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.();
  }
}

function composeGeminiPrompt(request: ProviderRunRequest): string {
  const system = request.systemPrompt ? `${request.systemPrompt.trim()}\n\n` : "";
  return `${system}${request.prompt.trim()}`;
}

async function resolveGeminiExecutable(): Promise<string | undefined> {
  const candidates = uniqueModels([
    await resolveExecutable("gemini.cmd"),
    await resolveExecutable("gemini.exe"),
    await resolveExecutable("gemini")
  ]);

  if (candidates.length === 0) {
    return undefined;
  }

  const versions = await Promise.all(
    candidates.map(async (candidate) => ({
      path: candidate,
      version: await readVersion(candidate)
    }))
  );

  return versions.sort((left, right) => compareGeminiVersions(right.version, left.version))[0]?.path;
}

interface GeminiAuthStatus {
  healthy: boolean;
  message: string;
}

export function readGeminiAuthStatus(): GeminiAuthStatus {
  const credsPath = path.join(os.homedir(), ".gemini", "oauth_creds.json");
  if (fs.existsSync(credsPath)) {
    return { healthy: true, message: "Signed in to Gemini CLI." };
  }
  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
    return { healthy: true, message: "Using Gemini API key from environment." };
  }
  return {
    healthy: false,
    message: "Gemini CLI is installed but not signed in. Run `gemini` and complete the login flow."
  };
}

function readGeminiSettingsModel(): string | undefined {
  const settingsPath = path.join(os.homedir(), ".gemini", "settings.json");
  if (!fs.existsSync(settingsPath)) {
    return undefined;
  }
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    return stringValue(settings.model);
  } catch {
    return undefined;
  }
}

function uniqueModels(models: Array<string | undefined>): string[] {
  return [...new Set(models.filter((model): model is string => Boolean(model?.trim())).map((model) => model.trim()))];
}

function compareGeminiVersions(left?: string, right?: string): number {
  const leftParts = parseGeminiVersion(left);
  const rightParts = parseGeminiVersion(right);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (delta !== 0) {
      return delta;
    }
  }
  return 0;
}

function parseGeminiVersion(version?: string): number[] {
  return version?.match(/\d+/g)?.map(Number) ?? [];
}

export function normalizeGeminiFailure(message: string): string {
  const trimmed = message.trim();
  if (/not signed in|not logged in|unauthenticated|sign in|login/i.test(trimmed)) {
    return "Gemini CLI is not signed in. Run `gemini` and complete the login flow, then try again.";
  }
  if (/quota|rate limit|exhausted/i.test(trimmed)) {
    return `Gemini reported a quota or rate limit. Wait and retry, or check your account. Details: ${trimmed}`;
  }
  if (/model|not available|not found|unknown|access/i.test(trimmed)) {
    return `Gemini could not use the selected model. Check that your account has access to it, or pick another model. Details: ${trimmed}`;
  }
  return trimmed || "Gemini chat failed without a detailed error.";
}

function isHarmlessGeminiStderr(text: string): boolean {
  return (
    /True color \(24-bit\) support not detected/i.test(text) ||
    /YOLO mode is enabled/i.test(text)
  );
}

function formatGeminiToolUse(toolName: string, parameters?: Record<string, unknown>): string {
  if (!parameters) {
    return `${toolName}()`;
  }
  if (toolName === "run_shell_command" || toolName === "shell") {
    const command = stringValue(parameters.command);
    return command ? `${toolName}: ${command}` : `${toolName}()`;
  }
  if (toolName === "read_file" || toolName === "write_file" || toolName === "edit_file") {
    const filePath = stringValue(parameters.file_path) ?? stringValue(parameters.path);
    return filePath ? `${toolName}: ${filePath}` : `${toolName}()`;
  }
  if (toolName === "list_directory") {
    const dirPath = stringValue(parameters.dir_path) ?? stringValue(parameters.path);
    return dirPath ? `${toolName}: ${dirPath}` : `${toolName}()`;
  }
  return `${toolName}(${Object.keys(parameters).slice(0, 3).join(", ")})`;
}

function parseJsonObject(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return recordValue(parsed);
  } catch {
    return undefined;
  }
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function jsonRecordValue(value: unknown): Record<string, JsonValue> | undefined {
  return recordValue(value) as Record<string, JsonValue> | undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function sanitizeProviderText(text: string): string {
  return text
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted token]")
    .replace(/\b(?:Bearer|Token)\s+[A-Za-z0-9._~+/=-]{24,}\b/gi, "$1 [redacted token]")
    .replace(/\b[A-Za-z0-9_-]{120,}\b/g, "[redacted long value]")
    .replace(/[ \t]+/g, " ")
    .trim();
}
