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
import { readVersion, resolveExecutable, runExecutable, spawnExecutable } from "./process";

export const claudeDefaultModel = "claude-opus-4-7";
const claudeChatTimeoutMs = 180_000;
const claudeModelAliases: Record<string, string> = {
  opus: "claude-opus-4-7",
  sonnet: "claude-sonnet-4-6",
  haiku: "claude-haiku-4-5-20251001"
};

export class ClaudeDriver extends CliProviderDriver {
  id: ProviderId = "claude";
  label = "Claude Code";
  executable = "claude";
  kind: ProviderConnection["kind"] = "cloud_account";

  override async detect(): Promise<ProviderDetection> {
    const executablePath = await resolveClaudeExecutable();
    if (!executablePath) {
      return {
        providerId: this.id,
        available: false,
        health: "missing",
        message: "Claude Code CLI was not found on PATH. Install it with `npm install -g @anthropic-ai/claude-code`.",
        capabilities: this.capabilities()
      };
    }

    const version = await readVersion(executablePath);
    const auth = await getClaudeAuthStatus(executablePath);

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
    return uniqueModels([readClaudeConfigModel(), claudeDefaultModel, ...fallbackProviderModels.claude]).slice(0, 3);
  }

  override async startSession(_connection: ProviderConnection, task?: TaskCard): Promise<ProviderSession> {
    return {
      id: crypto.randomUUID(),
      providerId: this.id,
      model: claudeDefaultModel,
      ...(task?.id ? { taskId: task.id } : {})
    };
  }

  override async *streamRun(request: ProviderRunRequest): AsyncGenerator<ProviderRunChunk> {
    const executablePath =
      typeof request.context?.executablePath === "string" ? request.context.executablePath : await resolveClaudeExecutable();
    if (!executablePath) {
      yield {
        type: "error",
        content: "Claude Code CLI was not found. Install it with `npm install -g @anthropic-ai/claude-code`, then try again."
      };
      return;
    }

    const auth = await getClaudeAuthStatus(executablePath);
    if (!auth.healthy) {
      yield {
        type: "error",
        content: "Claude Code is not authenticated. Run `claude auth login` and sign in with your Claude account, then try again.",
        data: { detail: auth.message }
      };
      return;
    }

    const model = resolveClaudeModelAlias(request.session.model?.trim() || claudeDefaultModel);
    const args = buildClaudeExecArgs({ model, systemPrompt: request.systemPrompt });
    const cwd = typeof request.context?.workspaceRoot === "string" ? request.context.workspaceRoot : process.cwd();
    const prompt = request.prompt;

    yield {
      type: "started",
      content: `Running Claude Code with ${model}.`,
      data: { model, cwd, executablePath }
    };

    let receivedError = false;
    try {
      let receivedText = false;
      let usage: Record<string, JsonValue> | undefined;
      let finalResult: string | undefined;
      const emittedAssistantText = new Set<string>();
      const emittedErrors = new Set<string>();
      const emittedProviderEvents = new Set<string>();

      for await (const event of streamClaudeExec({ executablePath, args, cwd, prompt, timeoutMs: claudeChatTimeoutMs })) {
        if (event.stream === "stderr") {
          const sanitized = sanitizeProviderText(event.content);
          if (!sanitized || emittedProviderEvents.has(sanitized)) {
            continue;
          }
          emittedProviderEvents.add(sanitized);
          yield {
            type: "provider_event",
            content: sanitized,
            data: { stream: "stderr", source: "claude" }
          };
          continue;
        }

        const parsed = parseClaudeJsonLine(event.content);
        if (!parsed) {
          if (event.content.trim()) {
            yield {
              type: "process_output",
              content: event.content,
              data: { stream: "stdout", source: "claude" }
            };
          }
          continue;
        }

        usage = parsed.usage ?? usage;
        if (parsed.finalResult !== undefined) {
          finalResult = parsed.finalResult;
        }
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

      if (!receivedText && finalResult) {
        yield { type: "text", content: finalResult, data: { model } };
      }

      const completedChunk: ProviderRunChunk = { type: "completed", content: "Claude Code chat completed." };
      if (usage) {
        completedChunk.data = { usage };
      }
      yield completedChunk;
    } catch (error) {
      if (!receivedError) {
        yield {
          type: "error",
          content: normalizeClaudeFailure(error instanceof Error ? error.message : "Claude chat failed.")
        };
      }
    }
  }

  capabilities(): ProviderCapability[] {
    return [
      {
        id: "claude:direct-chat",
        label: "Claude Code direct account chat",
        planning: true,
        execution: true,
        review: true,
        guardedTools: true,
        supportsDirectChat: true
      }
    ];
  }
}

export function buildClaudeExecArgs(input: {
  model?: string | undefined;
  systemPrompt?: string | undefined;
}): string[] {
  const args = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    resolveClaudeModelAlias(input.model?.trim() || claudeDefaultModel),
    "--permission-mode",
    "bypassPermissions",
    "--no-session-persistence",
    "--exclude-dynamic-system-prompt-sections"
  ];
  const trimmedSystem = input.systemPrompt?.trim();
  if (trimmedSystem) {
    args.push("--append-system-prompt", trimmedSystem);
  }
  return args;
}

export function resolveClaudeModelAlias(model: string): string {
  const lowered = model.toLowerCase().trim();
  return claudeModelAliases[lowered] ?? model;
}

export interface ParsedClaudeJsonLine {
  chunks: ProviderRunChunk[];
  usage?: Record<string, JsonValue> | undefined;
  finalResult?: string | undefined;
}

export function parseClaudeJsonLine(line: string): ParsedClaudeJsonLine | undefined {
  const event = parseJsonObject(line);
  if (!event) {
    return undefined;
  }

  const chunks: ProviderRunChunk[] = [];
  const eventType = stringValue(event.type) ?? "unknown";
  const subtype = stringValue(event.subtype);

  if (eventType === "system") {
    if (subtype === "init") {
      const model = stringValue(event.model);
      const permissionMode = stringValue(event.permissionMode);
      chunks.push({
        type: "provider_event",
        content: `Claude Code session ready${model ? ` (model ${model}${permissionMode ? `, permission mode ${permissionMode}` : ""})` : ""}.`,
        data: {
          eventType: "system.init",
          ...(model ? { model } : {}),
          ...(permissionMode ? { permissionMode } : {})
        }
      });
    } else {
      chunks.push({
        type: "provider_event",
        content: `Claude Code system event "${subtype ?? "unknown"}".`,
        data: { eventType: "system", ...(subtype ? { subtype } : {}) }
      });
    }
    return { chunks };
  }

  if (eventType === "assistant") {
    const message = recordValue(event.message);
    const contents = jsonArrayValue(message?.content);
    for (const item of contents) {
      const itemRecord = recordValue(item);
      const itemType = stringValue(itemRecord?.type);
      if (itemType === "text") {
        const text = stringValue(itemRecord?.text)?.trim();
        if (text) {
          chunks.push({ type: "text", content: text });
        }
      } else if (itemType === "thinking") {
        const text = stringValue(itemRecord?.thinking) ?? stringValue(itemRecord?.text);
        if (text?.trim()) {
          chunks.push({
            type: "reasoning",
            content: sanitizeProviderText(text),
            data: { source: "claude" }
          });
        }
      } else if (itemType === "tool_use") {
        const toolName = stringValue(itemRecord?.name) ?? "tool";
        const toolInput = recordValue(itemRecord?.input);
        const summary = formatClaudeToolUse(toolName, toolInput);
        chunks.push({
          type: "command",
          content: summary,
          data: {
            itemId: stringValue(itemRecord?.id) ?? "tool_use",
            tool: toolName,
            input: (toolInput ?? null) as JsonValue,
            status: "in_progress"
          }
        });
      }
    }
    return { chunks };
  }

  if (eventType === "user") {
    const message = recordValue(event.message);
    const contents = jsonArrayValue(message?.content);
    for (const item of contents) {
      const itemRecord = recordValue(item);
      if (stringValue(itemRecord?.type) !== "tool_result") {
        continue;
      }
      const output = stringifyToolResult(itemRecord?.content);
      const toolUseId = stringValue(itemRecord?.tool_use_id) ?? "tool_result";
      const isError = itemRecord?.is_error === true;
      chunks.push({
        type: isError ? "error" : "process_output",
        content: output || (isError ? "Tool returned an error." : "Tool returned no output."),
        data: {
          itemId: toolUseId,
          stream: "stdout",
          source: "claude-tool",
          ...(isError ? { isError: true } : {})
        }
      });
    }
    return { chunks };
  }

  if (eventType === "result") {
    const usage = jsonRecordValue(event.usage);
    const isError = event.is_error === true;
    const resultText = stringValue(event.result)?.trim();
    if (isError) {
      chunks.push({
        type: "error",
        content: normalizeClaudeFailure(resultText ?? `Claude Code result error: ${subtype ?? "unknown"}`)
      });
    }
    return {
      chunks,
      ...(usage ? { usage } : {}),
      ...(resultText ? { finalResult: resultText } : {})
    };
  }

  if (eventType === "error") {
    const message = stringValue(event.message) ?? stringValue(recordValue(event.error)?.message);
    chunks.push({
      type: "error",
      content: normalizeClaudeFailure(sanitizeProviderText(message ?? "Claude Code reported an error."))
    });
    return { chunks };
  }

  chunks.push({
    type: "provider_event",
    content: `Claude Code event "${eventType}".`,
    data: { eventType, ...(subtype ? { subtype } : {}) }
  });
  return { chunks };
}

interface ClaudeProcessEvent {
  stream: "stdout" | "stderr";
  content: string;
}

async function* streamClaudeExec(input: {
  executablePath: string;
  args: string[];
  cwd: string;
  prompt: string;
  timeoutMs: number;
}): AsyncGenerator<ClaudeProcessEvent> {
  const queue = new AsyncEventQueue<ClaudeProcessEvent>();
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
      queue.fail(new Error("Claude Code chat timed out before returning a response."));
      return;
    }
    if (code !== 0) {
      queue.fail(new Error(stderr || `Claude Code exited with code ${code}.`));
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

async function resolveClaudeExecutable(): Promise<string | undefined> {
  const candidates = uniqueModels([
    await resolveExecutable("claude.cmd"),
    await resolveExecutable("claude.exe"),
    await resolveExecutable("claude")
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

  return versions.sort((left, right) => compareClaudeVersions(right.version, left.version))[0]?.path;
}

interface ClaudeAuthStatus {
  healthy: boolean;
  message: string;
}

async function getClaudeAuthStatus(executablePath: string): Promise<ClaudeAuthStatus> {
  try {
    const { stdout, stderr } = await runExecutable(executablePath, ["auth", "status"], 10_000);
    return parseClaudeAuthStatus(stdout, stderr);
  } catch (error) {
    return {
      healthy: false,
      message: error instanceof Error ? error.message : "Unable to run `claude auth status`."
    };
  }
}

export function parseClaudeAuthStatus(stdout: string, stderr = ""): ClaudeAuthStatus {
  const combined = `${stdout}\n${stderr}`.trim();
  const parsed = parseJsonObject(stdout) ?? parseJsonObject(stderr);
  if (parsed) {
    if (parsed.loggedIn === true) {
      const email = stringValue(parsed.email);
      const subscription = stringValue(parsed.subscriptionType) ?? stringValue(parsed.apiProvider);
      const detail = [email, subscription].filter(Boolean).join(", ");
      return {
        healthy: true,
        message: detail ? `Signed in to Claude Code (${detail}).` : "Signed in to Claude Code."
      };
    }
    return { healthy: false, message: "Claude Code is installed but not signed in." };
  }
  if (/logged out|not logged in|sign in|signed out|unauthenticated/i.test(combined)) {
    return { healthy: false, message: "Claude Code is installed but not signed in." };
  }
  return {
    healthy: false,
    message: combined || "Unable to confirm Claude Code authentication status."
  };
}

function readClaudeConfigModel(): string | undefined {
  const configPath = path.join(os.homedir(), ".claude", "settings.json");
  if (!fs.existsSync(configPath)) {
    return undefined;
  }

  try {
    const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const model = stringValue(config?.model);
    return model ? resolveClaudeModelAlias(model) : undefined;
  } catch {
    return undefined;
  }
}

function uniqueModels(models: Array<string | undefined>): string[] {
  return [...new Set(models.filter((model): model is string => Boolean(model?.trim())).map((model) => model.trim()))];
}

function compareClaudeVersions(left?: string, right?: string): number {
  const leftParts = parseClaudeVersion(left);
  const rightParts = parseClaudeVersion(right);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (delta !== 0) {
      return delta;
    }
  }
  return 0;
}

function parseClaudeVersion(version?: string): number[] {
  return version?.match(/\d+/g)?.map(Number) ?? [];
}

export function normalizeClaudeFailure(message: string): string {
  const trimmed = message.trim();
  if (/not signed in|not logged in|unauthenticated|sign in|login/i.test(trimmed)) {
    return "Claude Code is not signed in. Run `claude auth login` and try again.";
  }
  if (/usage limit|rate limit|quota/i.test(trimmed)) {
    return `Claude Code reported a usage or rate limit. Wait and retry, or check your subscription. Details: ${trimmed}`;
  }
  if (/model|not available|not found|unknown|access|plan/i.test(trimmed)) {
    return `Claude Code could not use the selected model. Check that your subscription has access to it, or pick another model. Details: ${trimmed}`;
  }
  return trimmed || "Claude Code chat failed without a detailed error.";
}

function formatClaudeToolUse(toolName: string, input?: Record<string, unknown>): string {
  if (!input) {
    return `${toolName}()`;
  }
  if (toolName === "Bash" || toolName === "PowerShell") {
    const command = stringValue(input.command);
    return command ? `${toolName}: ${command}` : `${toolName}()`;
  }
  if (toolName === "Read" || toolName === "Edit" || toolName === "Write") {
    const filePath = stringValue(input.file_path) ?? stringValue(input.path);
    return filePath ? `${toolName}: ${filePath}` : `${toolName}()`;
  }
  if (toolName === "Grep") {
    const pattern = stringValue(input.pattern);
    return pattern ? `${toolName}: ${pattern}` : `${toolName}()`;
  }
  if (toolName === "Glob") {
    const pattern = stringValue(input.pattern);
    return pattern ? `${toolName}: ${pattern}` : `${toolName}()`;
  }
  return `${toolName}(${Object.keys(input).slice(0, 3).join(", ")})`;
}

function stringifyToolResult(content: unknown): string {
  if (typeof content === "string") {
    return content.trim();
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        const record = recordValue(part);
        return stringValue(record?.text) ?? "";
      })
      .filter(Boolean)
      .join("\n")
      .trim();
  }
  return "";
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

function jsonArrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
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
