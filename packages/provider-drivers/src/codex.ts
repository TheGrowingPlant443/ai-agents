import { spawn } from "node:child_process";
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
import { readVersion, resolveExecutable, runExecutable } from "./process";

export const codexDefaultModel = "gpt-5.5";
const codexChatTimeoutMs = 180_000;

export class CodexDriver extends CliProviderDriver {
  id: ProviderId = "codex";
  label = "OpenAI Codex";
  executable = "codex";
  kind: ProviderConnection["kind"] = "cloud_account";

  override async detect(): Promise<ProviderDetection> {
    const executablePath = await resolveCodexExecutable();
    if (!executablePath) {
      return {
        providerId: this.id,
        available: false,
        health: "missing",
        message: "OpenAI Codex CLI was not found on PATH.",
        capabilities: this.capabilities()
      };
    }

    const version = await readVersion(executablePath);
    const login = await getCodexLoginStatus(executablePath);

    return {
      providerId: this.id,
      available: login.healthy,
      executablePath,
      ...(version ? { version } : {}),
      health: login.healthy ? "healthy" : "degraded",
      message: login.message,
      capabilities: this.capabilities()
    };
  }

  override async listModels(_connection: ProviderConnection): Promise<string[]> {
    return uniqueModels([codexDefaultModel, readCodexConfigModel(), ...fallbackProviderModels.codex]).slice(0, 3);
  }

  override async startSession(_connection: ProviderConnection, task?: TaskCard): Promise<ProviderSession> {
    return {
      id: crypto.randomUUID(),
      providerId: this.id,
      model: codexDefaultModel,
      ...(task?.id ? { taskId: task.id } : {})
    };
  }

  override async *streamRun(request: ProviderRunRequest): AsyncGenerator<ProviderRunChunk> {
    const executablePath =
      typeof request.context?.executablePath === "string" ? request.context.executablePath : await resolveCodexExecutable();
    if (!executablePath) {
      yield {
        type: "error",
        content: "OpenAI Codex CLI was not found. Install Codex or the ChatGPT/Codex VS Code extension, then try again."
      };
      return;
    }

    const login = await getCodexLoginStatus(executablePath);
    if (!login.healthy) {
      yield {
        type: "error",
        content: "Codex is not logged in with ChatGPT. Run `codex login` and choose ChatGPT login, then try again.",
        data: { detail: login.message }
      };
      return;
    }

    const model = request.session.model?.trim() || codexDefaultModel;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-team-codex-"));
    const outputPath = path.join(tempDir, "last-message.txt");
    const args = buildCodexExecArgs({ model, outputPath });
    const cwd = typeof request.context?.workspaceRoot === "string" ? request.context.workspaceRoot : process.cwd();
    const prompt = composeCodexPrompt(request);

    yield {
      type: "started",
      content: `Running OpenAI Codex with ${model}.`,
      data: { model, cwd, executablePath }
    };

    let receivedError = false;
    try {
      let receivedText = false;
      let usage: Record<string, JsonValue> | undefined;
      const emittedProviderEvents = new Set<string>();
      const emittedErrors = new Set<string>();

      for await (const event of streamCodexExec({ executablePath, args, cwd, prompt, timeoutMs: codexChatTimeoutMs })) {
        if (event.stream === "stderr") {
          for (const formatted of formatCodexStderrOutput(event.content)) {
            if (formatted.kind === "terminal") {
              yield {
                type: "process_output",
                content: formatted.content,
                data: { stream: "stderr", source: "codex-tool-router" }
              };
              continue;
            }

            if (emittedProviderEvents.has(formatted.content)) {
              continue;
            }
            emittedProviderEvents.add(formatted.content);
            yield {
              type: "provider_event",
              content: formatted.content,
              data: { stream: "stderr", source: "codex" }
            };
          }
          continue;
        }

        const parsed = parseCodexJsonLine(event.content);
        if (!parsed) {
          if (event.content.trim()) {
            yield {
              type: "process_output",
              content: event.content,
              data: { stream: "stdout", source: "codex" }
            };
          }
          continue;
        }

        usage = parsed.usage ?? usage;
        for (const chunk of parsed.chunks) {
          if (chunk.type === "text") {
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

      if (!receivedText) {
        const output = extractCodexLastMessage(outputPath);
        if (output) {
          yield {
            type: "text",
            content: output,
            data: { model }
          };
        }
      }

      const completedChunk: ProviderRunChunk = { type: "completed", content: "Codex chat completed." };
      if (usage) {
        completedChunk.data = { usage };
      }
      yield completedChunk;
    } catch (error) {
      if (!receivedError) {
        yield {
          type: "error",
          content: normalizeCodexFailure(error instanceof Error ? error.message : "Codex chat failed.")
        };
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }

  capabilities(): ProviderCapability[] {
    return [
      {
        id: "codex:direct-chat",
        label: "Codex direct account chat",
        planning: true,
        execution: false,
        review: true,
        guardedTools: true,
        supportsDirectChat: true
      }
    ];
  }
}

export function buildCodexExecArgs(input: { model?: string | undefined; outputPath: string }): string[] {
  return [
    "exec",
    "--disable",
    "shell_snapshot",
    "--disable",
    "plugins",
    "--disable",
    "remote_plugin",
    "--disable",
    "general_analytics",
    "--model",
    input.model?.trim() || codexDefaultModel,
    "-c",
    'approval_policy="never"',
    "--sandbox",
    "danger-full-access",
    "--skip-git-repo-check",
    "--ephemeral",
    "--color",
    "never",
    "--json",
    "--output-last-message",
    input.outputPath,
    "-"
  ];
}

export function extractCodexLastMessage(outputPath: string, stdoutFallback = ""): string {
  if (fs.existsSync(outputPath)) {
    return fs.readFileSync(outputPath, "utf8").trim();
  }
  return stdoutFallback.trim();
}

export function parseCodexLoginStatus(stdout: string, stderr = ""): { healthy: boolean; message: string } {
  const output = `${stdout}\n${stderr}`.trim();
  if (/logged in using chatgpt/i.test(output)) {
    return { healthy: true, message: "Logged in using ChatGPT." };
  }
  if (/not logged in|logged out|no login|unauthenticated/i.test(output)) {
    return { healthy: false, message: "Codex CLI is installed but not logged in with ChatGPT." };
  }
  return {
    healthy: false,
    message: output || "Unable to confirm Codex ChatGPT login status."
  };
}

export interface ParsedCodexJsonLines {
  eventChunks: ProviderRunChunk[];
  commandChunks: ProviderRunChunk[];
  fileChangeChunks: ProviderRunChunk[];
  assistantMessages: string[];
  usage?: Record<string, JsonValue> | undefined;
}

export function parseCodexJsonLines(stdout: string): ParsedCodexJsonLines {
  const eventChunks: ProviderRunChunk[] = [];
  const fileChangeChunks: ProviderRunChunk[] = [];
  const assistantMessages: string[] = [];
  let usage: Record<string, JsonValue> | undefined;

  for (const line of stdout.split(/\r?\n/)) {
    const parsed = parseCodexJsonLine(line);
    if (!parsed) {
      continue;
    }

    usage = parsed.usage ?? usage;
    eventChunks.push(...parsed.chunks);
    for (const chunk of parsed.chunks) {
      if (chunk.type === "file_change") {
        fileChangeChunks.push(chunk);
      }
      if (chunk.type === "text" && chunk.content) {
        assistantMessages.push(chunk.content);
      }
    }
  }

  const commandChunks = eventChunks.filter((chunk) => chunk.type === "command");
  return {
    eventChunks,
    commandChunks,
    fileChangeChunks,
    assistantMessages,
    ...(usage ? { usage } : {})
  };
}

export interface ParsedCodexJsonLine {
  chunks: ProviderRunChunk[];
  usage?: Record<string, JsonValue> | undefined;
}

export function parseCodexJsonLine(line: string): ParsedCodexJsonLine | undefined {
  const event = parseJsonObject(line);
  if (!event) {
    return undefined;
  }

  const chunks: ProviderRunChunk[] = [];
  const eventType = stringValue(event.type) ?? "unknown";
  const item = recordValue(event.item);
  const itemType = stringValue(item?.type);
  const usage = eventType === "turn.completed" ? jsonRecordValue(event.usage) : undefined;

  if (eventType === "error" || eventType === "turn.failed") {
    const message = stringValue(event.message) ?? stringValue(recordValue(event.error)?.message);
    chunks.push({
      type: "error",
      content: normalizeCodexFailure(sanitizeProviderText(message ?? "Codex reported a run failure."))
    });
    return { chunks, ...(usage ? { usage } : {}) };
  }

  if (itemType === "agent_message") {
    const text = stringValue(item?.text)?.trim();
    if (text) {
      chunks.push({
        type: "text",
        content: text
      });
    }
    return { chunks, ...(usage ? { usage } : {}) };
  }

  if (itemType === "file_change") {
    const changes = jsonArrayValue(item?.changes);
    const status = stringValue(item?.status) ?? statusFromEventType(eventType);
    chunks.push({
      type: "file_change",
      content: formatFileChangeSummary(changes),
      data: {
        itemId: stringValue(item?.id) ?? "file-change",
        status,
        changes
      }
    });
    return { chunks, ...(usage ? { usage } : {}) };
  }

  if (itemType === "command_execution") {
    const command = stringValue(item?.command) ?? "(command unavailable)";
    chunks.push({
      type: "command",
      content: command,
      data: {
        itemId: stringValue(item?.id) ?? "command",
        command,
        output: stringValue(item?.aggregated_output) ?? "",
        exitCode: numberOrNullValue(item?.exit_code) ?? null,
        status: stringValue(item?.status) ?? statusFromEventType(eventType)
      }
    });
    return { chunks, ...(usage ? { usage } : {}) };
  }

  if (itemType && /reason|thinking|thought/i.test(itemType)) {
    const content =
      stringValue(item?.text) ??
      stringValue(item?.summary) ??
      humanizeCodexEvent(eventType, itemType) ??
      "Codex reported a reasoning update.";
    chunks.push({
      type: "reasoning",
      content: sanitizeProviderText(content),
      data: { eventType, itemType }
    });
    return { chunks, ...(usage ? { usage } : {}) };
  }

  const humanizedEvent = humanizeCodexEvent(eventType, itemType);
  if (eventType !== "turn.completed") {
    chunks.push({
      type: "provider_event",
      content: humanizedEvent ?? `Codex reported event "${eventType}".`,
      data: {
        eventType,
        ...(itemType ? { itemType } : {})
      }
    });
  }

  return { chunks, ...(usage ? { usage } : {}) };
}

interface CodexProcessEvent {
  stream: "stdout" | "stderr";
  content: string;
}

async function* streamCodexExec(input: {
  executablePath: string;
  args: string[];
  cwd: string;
  prompt: string;
  timeoutMs: number;
}): AsyncGenerator<CodexProcessEvent> {
  const queue = new AsyncEventQueue<CodexProcessEvent>();
  const child = spawn(input.executablePath, input.args, {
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
      queue.fail(new Error("Codex chat timed out before returning a response."));
      return;
    }
    if (code !== 0) {
      queue.fail(new Error(stderr || `Codex exited with code ${code}.`));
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

function composeCodexPrompt(request: ProviderRunRequest): string {
  const system = request.systemPrompt ? `${request.systemPrompt.trim()}\n\n` : "";
  return `${system}${request.prompt.trim()}`;
}

async function resolveCodexExecutable(): Promise<string | undefined> {
  const candidates = uniqueModels([
    await resolveExecutable("codex.exe"),
    findVsCodeCodexExecutable(),
    await resolveExecutable("codex.cmd"),
    await resolveExecutable("codex")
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

  return versions.sort((left, right) => compareCodexVersions(right.version, left.version))[0]?.path;
}

async function getCodexLoginStatus(executablePath: string): Promise<{ healthy: boolean; message: string }> {
  try {
    const { stdout, stderr } = await runExecutable(executablePath, ["login", "status"], 10_000);
    return parseCodexLoginStatus(stdout, stderr);
  } catch (error) {
    return {
      healthy: false,
      message: error instanceof Error ? error.message : "Unable to run `codex login status`."
    };
  }
}

function readCodexConfigModel(): string | undefined {
  const configPath = path.join(os.homedir(), ".codex", "config.toml");
  if (!fs.existsSync(configPath)) {
    return undefined;
  }

  const config = fs.readFileSync(configPath, "utf8");
  return /^model\s*=\s*"([^"]+)"/m.exec(config)?.[1];
}

function uniqueModels(models: Array<string | undefined>): string[] {
  return [...new Set(models.filter((model): model is string => Boolean(model)))];
}

function findVsCodeCodexExecutable(): string | undefined {
  const extensionRoot = path.join(os.homedir(), ".vscode", "extensions");
  if (!fs.existsSync(extensionRoot)) {
    return undefined;
  }

  const extensionDirs = fs
    .readdirSync(extensionRoot)
    .filter((entry) => entry.startsWith("openai.chatgpt-"))
    .sort()
    .reverse();

  for (const extensionDir of extensionDirs) {
    const executablePath = path.join(extensionRoot, extensionDir, "bin", "windows-x86_64", "codex.exe");
    if (fs.existsSync(executablePath)) {
      return executablePath;
    }
  }

  return undefined;
}

function compareCodexVersions(left?: string, right?: string): number {
  const leftParts = parseCodexVersion(left);
  const rightParts = parseCodexVersion(right);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (delta !== 0) {
      return delta;
    }
  }
  return 0;
}

function parseCodexVersion(version?: string): number[] {
  return version?.match(/\d+/g)?.map(Number) ?? [];
}

function normalizeCodexFailure(message: string): string {
  const trimmed = message.trim();
  if (/not logged in|unauthenticated|login/i.test(trimmed)) {
    return "Codex is not logged in with ChatGPT. Run `codex login` and try again.";
  }
  if (/requires a newer version of Codex|upgrade to the latest app or CLI/i.test(trimmed)) {
    return `The selected model requires a newer Codex CLI. Upgrade Codex, then try again. Details: ${trimmed}`;
  }
  if (/model|not available|not found|unknown|access|plan/i.test(trimmed)) {
    return `Codex could not use the selected model. Check that your ChatGPT plan has access to it, or choose another model. Details: ${trimmed}`;
  }
  return trimmed || "Codex chat failed without a detailed error.";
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

function jsonArrayValue(value: unknown): JsonValue[] {
  return Array.isArray(value) ? (value as JsonValue[]) : [];
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberOrNullValue(value: unknown): number | null | undefined {
  if (typeof value === "number") {
    return value;
  }
  if (value === null) {
    return null;
  }
  return undefined;
}

function statusFromEventType(eventType: string): string {
  if (eventType.endsWith(".started")) {
    return "in_progress";
  }
  if (eventType.endsWith(".completed")) {
    return "completed";
  }
  return "unknown";
}

export interface FormattedCodexStderrOutput {
  kind: "event" | "terminal";
  content: string;
}

export function formatCodexStderrEvents(content: string): string[] {
  return formatCodexStderrOutput(content)
    .filter((item) => item.kind === "event")
    .map((item) => item.content);
}

export function formatCodexStderrOutput(content: string): FormattedCodexStderrOutput[] {
  const summaries = content
    .split(/\r?\n/)
    .map((line) => summarizeCodexStderrLine(line))
    .filter((line): line is FormattedCodexStderrOutput => Boolean(line));

  const seenEvents = new Set<string>();
  return summaries.filter((summary) => {
    if (summary.kind === "terminal") {
      return true;
    }
    if (seenEvents.has(summary.content)) {
      return false;
    }
    seenEvents.add(summary.content);
    return true;
  });
}

function summarizeCodexStderrLine(line: string): FormattedCodexStderrOutput | undefined {
  const trimmed = line.trim();
  if (!trimmed || isHtmlNoiseLine(trimmed)) {
    return undefined;
  }

  const withoutTimestamp = trimmed.replace(/^\d{4}-\d{2}-\d{2}T[^\s]+\s+(?:WARN|ERROR|INFO|DEBUG|TRACE)\s+/, "");
  const hiddenHtmlSuffix = /<\s*html|<\s*head|<!doctype/i.test(withoutTimestamp) ? " Raw HTML from the service was hidden." : "";

  if (withoutTimestamp.includes("codex_core::shell_snapshot")) {
    return eventSummary("Codex could not create a PowerShell shell snapshot because PowerShell snapshots are not supported yet. This is usually harmless.");
  }

  if (withoutTimestamp.includes("codex_core::plugins::startup_sync")) {
    const status = statusCodeText(withoutTimestamp);
    return eventSummary(
      `Codex tried to sync remote plugins${status ? `, but the service returned ${status}` : ""}. Chat can continue without that sync.${hiddenHtmlSuffix}`
    );
  }

  if (withoutTimestamp.includes("codex_core::plugins::manager")) {
    const status = statusCodeText(withoutTimestamp);
    return eventSummary(
      `Codex could not refresh featured plugin metadata${status ? ` because the service returned ${status}` : ""}. Chat can continue without it.${hiddenHtmlSuffix}`
    );
  }

  if (withoutTimestamp.includes("codex_analytics::client")) {
    const status = statusCodeText(withoutTimestamp);
    return eventSummary(`Codex analytics reporting failed${status ? ` with ${status}` : ""}. This does not affect the answer.${hiddenHtmlSuffix}`);
  }

  if (withoutTimestamp.includes("codex_core_plugins::manifest")) {
    const reason = /ignoring\s+([^:]+):\s*([^=]+?)(?:\s+path=|$)/i.exec(withoutTimestamp);
    const plugin = pluginNameFromPath(withoutTimestamp);
    const subject = reason?.[1]?.trim() ?? "a plugin setting";
    const detail = reason?.[2]?.trim() ?? "the plugin manifest did not match Codex requirements";
    return eventSummary(`Codex ignored ${subject}${plugin ? ` in plugin "${plugin}"` : ""} because ${detail}.`);
  }

  if (withoutTimestamp.includes("codex_core::tools::router")) {
    const exitCode = /error=Exit code:\s*(\d+)/i.exec(withoutTimestamp)?.[1];
    return terminalSummary(`[codex command failed${exitCode ? `, exit ${exitCode}` : ""}]\n`);
  }

  if (/^Wall time:\s*(.+)$/i.test(withoutTimestamp)) {
    const duration = /^Wall time:\s*(.+)$/i.exec(withoutTimestamp)?.[1]?.trim() ?? "unknown";
    return terminalSummary(`[command duration: ${duration}]\n`);
  }

  if (/^Output:\s*$/i.test(withoutTimestamp)) {
    return undefined;
  }

  if (isCommandErrorOutputLine(withoutTimestamp)) {
    return terminalSummary(`${sanitizeProviderText(withoutTimestamp)}\n`);
  }

  const moduleMatch = /^([a-zA-Z0-9_:.-]+):\s*(.+)$/.exec(withoutTimestamp);
  if (moduleMatch) {
    return eventSummary(
      sanitizeProviderText(`Codex warning from ${friendlyCodexModule(moduleMatch[1] ?? "internal")}: ${shortenHtmlPayload(moduleMatch[2] ?? "")}`)
    );
  }

  const sanitized = sanitizeProviderText(shortenHtmlPayload(withoutTimestamp));
  return sanitized ? eventSummary(`Codex reported: ${sanitized}`) : undefined;
}

function eventSummary(content: string): FormattedCodexStderrOutput {
  return { kind: "event", content };
}

function terminalSummary(content: string): FormattedCodexStderrOutput {
  return { kind: "terminal", content };
}

function humanizeCodexEvent(eventType: string, itemType?: string): string | undefined {
  if (eventType === "thread.started") {
    return "Codex opened a new chat thread.";
  }
  if (eventType === "turn.started") {
    return "Codex started working on your message.";
  }
  if (eventType === "turn.completed") {
    return "Codex finished working on your message.";
  }
  if (itemType === "command_execution") {
    return eventType.endsWith(".started") ? "Codex started a command." : "Codex finished a command.";
  }
  if (itemType === "file_change") {
    return eventType.endsWith(".started") ? "Codex started preparing file changes." : "Codex finished preparing file changes.";
  }
  if (itemType === "agent_message") {
    return "Codex produced an assistant message.";
  }
  if (itemType) {
    return `Codex ${friendlyEventVerb(eventType)} ${friendlyItemType(itemType)}.`;
  }
  return undefined;
}

function friendlyEventVerb(eventType: string): string {
  if (eventType.endsWith(".started")) {
    return "started";
  }
  if (eventType.endsWith(".completed")) {
    return "completed";
  }
  if (eventType.endsWith(".failed")) {
    return "reported a failure for";
  }
  return `reported ${eventType} for`;
}

function friendlyItemType(itemType: string): string {
  return itemType.replace(/_/g, " ");
}

function statusCodeText(text: string): string | undefined {
  const match = /status\s+(\d{3})(?:\s+([A-Za-z][A-Za-z ]+?))?(?::|\s|$)/i.exec(text);
  if (!match) {
    return undefined;
  }
  return [match[1], match[2]?.trim()].filter(Boolean).join(" ");
}

function pluginNameFromPath(text: string): string | undefined {
  return /[\\/]([^\\/]+)[\\/]\.codex-plugin[\\/]plugin\.json/i.exec(text)?.[1];
}

function friendlyCodexModule(moduleName: string): string {
  return moduleName.replace(/^codex_/, "").replace(/::/g, " / ").replace(/_/g, " ");
}

function isHtmlNoiseLine(line: string): boolean {
  return (
    /^<|^\/?>$/.test(line) ||
    /^<!doctype/i.test(line) ||
    /^<\/?(?:html|head|body|title|script|style|meta|link|div|svg|path)\b/i.test(line) ||
    /^(?:width|height|viewBox|fill|xmlns|strokeWidth|class|d)=["']/i.test(line) ||
    /^(?:\{|\}|@media\b|\.[A-Za-z0-9_-]+\s*\{|[A-Za-z-]+:\s*[^;]+;?$)/i.test(line)
  );
}

function isCommandErrorOutputLine(line: string): boolean {
  return (
    /^(?:Fatal error|Error|TypeError|ReferenceError|SyntaxError):/i.test(line) ||
    /^at\s+\S+/i.test(line) ||
    /^\{?\s*(?:errno|code|syscall|path|dest):/i.test(line) ||
    /^npm\s+(?:error|warn)\b/i.test(line)
  );
}

function shortenHtmlPayload(text: string): string {
  const htmlIndex = text.search(/<\s*html|<\s*head|<!doctype/i);
  if (htmlIndex === -1) {
    return text;
  }

  const beforeHtml = text.slice(0, htmlIndex).trim().replace(/[:;,]\s*$/, "");
  return `${beforeHtml || "Codex received an internal service response"}. Raw HTML from the service was hidden.`;
}

function sanitizeProviderText(text: string): string {
  return text
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted token]")
    .replace(/\b(?:Bearer|Token)\s+[A-Za-z0-9._~+/=-]{24,}\b/gi, "$1 [redacted token]")
    .replace(/\b[A-Za-z0-9_-]{120,}\b/g, "[redacted long value]")
    .replace(/[ \t]+/g, " ")
    .trim();
}

function formatFileChangeSummary(changes: JsonValue[]): string {
  if (changes.length === 0) {
    return "File changes were applied.";
  }

  return changes
    .map((change) => {
      if (typeof change !== "object" || change === null || Array.isArray(change)) {
        return String(change);
      }
      const kind = typeof change.kind === "string" ? change.kind : "change";
      const targetPath = typeof change.path === "string" ? change.path : "(unknown path)";
      return `${kind}: ${targetPath}`;
    })
    .join("\n");
}
