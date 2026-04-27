import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCodexExecArgs,
  codexDefaultModel,
  extractCodexLastMessage,
  formatCodexStderrEvents,
  formatCodexStderrOutput,
  parseCodexJsonLines,
  parseCodexLoginStatus
} from "../src/codex";

describe("Codex provider driver", () => {
  it("builds an unrestricted, never-approval, ephemeral Codex exec command with the selected model", () => {
    const args = buildCodexExecArgs({ model: "gpt-5.5", outputPath: "last-message.txt" });

    expect(args).toContain("exec");
    expect(args).toContain("--disable");
    expect(args).toContain("shell_snapshot");
    expect(args).toContain("plugins");
    expect(args).toContain("remote_plugin");
    expect(args).toContain("general_analytics");
    expect(args).toContain("--model");
    expect(args[args.indexOf("--model") + 1]).toBe("gpt-5.5");
    expect(args).toContain("-c");
    expect(args[args.indexOf("-c") + 1]).toBe('approval_policy="never"');
    expect(args).toContain("--sandbox");
    expect(args[args.indexOf("--sandbox") + 1]).toBe("danger-full-access");
    expect(args).toContain("--ephemeral");
    expect(args).toContain("--skip-git-repo-check");
    expect(args).toContain("--json");
    expect(args).toContain("--output-last-message");
    expect(args.at(-1)).toBe("-");
  });

  it("defaults Codex exec to gpt-5.5", () => {
    const args = buildCodexExecArgs({ outputPath: "last-message.txt" });

    expect(args[args.indexOf("--model") + 1]).toBe(codexDefaultModel);
  });

  it("extracts the final response from the output-last-message file", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-test-"));
    const outputPath = path.join(tempDir, "last-message.txt");
    fs.writeFileSync(outputPath, "  Hello from GPT-5.5.  ");

    try {
      expect(extractCodexLastMessage(outputPath, "fallback")).toBe("Hello from GPT-5.5.");
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("falls back to stdout when the output file is missing", () => {
    expect(extractCodexLastMessage(path.join(os.tmpdir(), "missing-codex-output.txt"), " stdout text ")).toBe("stdout text");
  });

  it("detects ChatGPT login status", () => {
    expect(parseCodexLoginStatus("Logged in using ChatGPT").healthy).toBe(true);
    expect(parseCodexLoginStatus("Not logged in").healthy).toBe(false);
  });

  it("extracts command executions and assistant text from Codex JSONL output", () => {
    const jsonl = [
      JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
      JSON.stringify({
        type: "item.started",
        item: {
          id: "item_0",
          type: "command_execution",
          command: "powershell.exe -Command Get-Location",
          aggregated_output: "",
          exit_code: null,
          status: "in_progress"
        }
      }),
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "item_0",
          type: "command_execution",
          command: "powershell.exe -Command Get-Location",
          aggregated_output: "Path\\n----\\nC:\\\\Udvikler\\\\ai-agents\\n",
          exit_code: 0,
          status: "completed"
        }
      }),
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "item_1",
          type: "agent_message",
          text: "The current directory is `C:\\\\Udvikler\\\\ai-agents`."
        }
      }),
      JSON.stringify({
        type: "turn.completed",
        usage: {
          input_tokens: 12,
          output_tokens: 4
        }
      })
    ].join("\n");

    const parsed = parseCodexJsonLines(jsonl);

    expect(parsed.commandChunks).toHaveLength(2);
    expect(parsed.eventChunks).toHaveLength(4);
    expect(parsed.commandChunks[0]?.type).toBe("command");
    expect(parsed.commandChunks[0]?.content).toBe("powershell.exe -Command Get-Location");
    expect(parsed.commandChunks[0]?.data?.status).toBe("in_progress");
    expect(parsed.commandChunks[1]?.data?.output).toContain("ai-agents");
    expect(parsed.commandChunks[1]?.data?.exitCode).toBe(0);
    expect(parsed.assistantMessages).toEqual(["The current directory is `C:\\\\Udvikler\\\\ai-agents`."]);
    expect(parsed.usage?.input_tokens).toBe(12);
  });

  it("surfaces Codex JSON error events as readable errors", () => {
    const parsed = parseCodexJsonLines(
      JSON.stringify({
        type: "error",
        message: "You've hit your usage limit. Try again later."
      })
    );

    expect(parsed.eventChunks).toHaveLength(1);
    expect(parsed.eventChunks[0]?.type).toBe("error");
    expect(parsed.eventChunks[0]?.content).toContain("usage limit");
  });

  it("turns noisy Codex stderr into short human-readable events", () => {
    const events = formatCodexStderrEvents(
      [
        "2026-04-26T08:51:53.427401Z  WARN codex_core::plugins::startup_sync: startup remote plugin sync failed; will retry on next app-server start error=remote plugin sync request to https://chatgpt.com/backend-api/plugins/list failed with status 403 Forbidden: <html>",
        "  <head>",
        "<svg",
        "d=\"M37.5324 16.8707C37.9808 15.5241 38.1363 14.0974\"",
        "2026-04-26T08:51:53.457609Z  WARN codex_analytics::client: events failed with status 403 Forbidden: <html>",
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdefghijklmnopqrstuvwxyz.abcdefghijklmnopqrstuvwxyz"
      ].join("\n")
    );

    expect(events).toContain(
      "Codex tried to sync remote plugins, but the service returned 403 Forbidden. Chat can continue without that sync. Raw HTML from the service was hidden."
    );
    expect(events).toContain("Codex analytics reporting failed with 403 Forbidden. This does not affect the answer. Raw HTML from the service was hidden.");
    expect(events.join("\n")).not.toContain("<html>");
    expect(events.join("\n")).not.toContain("<head>");
    expect(events.join("\n")).not.toContain("<svg");
    expect(events.join("\n")).not.toContain("M37.5324");
    expect(events.join("\n")).not.toContain("eyJhbGci");
    expect(events.join("\n")).toContain("[redacted token]");
  });

  it("routes Codex tool-router command failures to terminal output", () => {
    const output = formatCodexStderrOutput(
      [
        "2026-04-26T08:51:53.427401Z  WARN codex_core::tools::router: error=Exit code: 1",
        "Wall time: 0.4 seconds",
        "Output:",
        "Fatal error: Failed to relaunch the CLI process.",
        "Error: spawn EPERM",
        "    at ChildProcess.spawn (node:internal/child_process:420:11)"
      ].join("\n")
    );

    expect(output.every((item) => item.kind === "terminal")).toBe(true);
    expect(output.map((item) => item.content).join("")).toContain("[codex command failed, exit 1]");
    expect(output.map((item) => item.content).join("")).toContain("[command duration: 0.4 seconds]");
    expect(output.map((item) => item.content).join("")).toContain("Fatal error: Failed to relaunch the CLI process.");
    expect(output.map((item) => item.content).join("")).not.toContain("Codex reported");
    expect(output.map((item) => item.content).join("")).not.toContain("Output:");
  });
});
