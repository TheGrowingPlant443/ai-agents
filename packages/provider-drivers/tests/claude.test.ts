import { describe, expect, it } from "vitest";
import {
  buildClaudeExecArgs,
  claudeDefaultModel,
  normalizeClaudeFailure,
  parseClaudeAuthStatus,
  parseClaudeJsonLine,
  resolveClaudeModelAlias
} from "../src/claude";

describe("Claude provider driver", () => {
  it("builds a print-mode, stream-json, no-persistence Claude exec command with the selected model", () => {
    const args = buildClaudeExecArgs({ model: "claude-opus-4-7" });

    expect(args).toContain("--print");
    expect(args).toContain("--output-format");
    expect(args[args.indexOf("--output-format") + 1]).toBe("stream-json");
    expect(args).toContain("--verbose");
    expect(args).toContain("--model");
    expect(args[args.indexOf("--model") + 1]).toBe("claude-opus-4-7");
    expect(args).toContain("--permission-mode");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("bypassPermissions");
    expect(args).toContain("--no-session-persistence");
    expect(args).toContain("--exclude-dynamic-system-prompt-sections");
  });

  it("defaults Claude exec to claude-opus-4-7", () => {
    const args = buildClaudeExecArgs({});
    expect(args[args.indexOf("--model") + 1]).toBe(claudeDefaultModel);
  });

  it("expands short Claude model aliases to current model IDs", () => {
    expect(resolveClaudeModelAlias("opus")).toBe("claude-opus-4-7");
    expect(resolveClaudeModelAlias("sonnet")).toBe("claude-sonnet-4-6");
    expect(resolveClaudeModelAlias("haiku")).toBe("claude-haiku-4-5-20251001");
    expect(resolveClaudeModelAlias("claude-sonnet-4-6")).toBe("claude-sonnet-4-6");
  });

  it("appends a trimmed system prompt only when provided", () => {
    const withSystem = buildClaudeExecArgs({ systemPrompt: "  You are helpful.  " });
    expect(withSystem).toContain("--append-system-prompt");
    expect(withSystem[withSystem.indexOf("--append-system-prompt") + 1]).toBe("You are helpful.");

    const withoutSystem = buildClaudeExecArgs({});
    expect(withoutSystem).not.toContain("--append-system-prompt");
  });

  it("detects an authenticated Claude session from JSON auth status output", () => {
    const status = parseClaudeAuthStatus(
      JSON.stringify({
        loggedIn: true,
        authMethod: "claude.ai",
        apiProvider: "firstParty",
        email: "user@example.com",
        subscriptionType: "pro"
      })
    );
    expect(status.healthy).toBe(true);
    expect(status.message).toContain("user@example.com");
    expect(status.message).toContain("pro");
  });

  it("detects an unauthenticated Claude session", () => {
    expect(parseClaudeAuthStatus(JSON.stringify({ loggedIn: false })).healthy).toBe(false);
    expect(parseClaudeAuthStatus("Not logged in").healthy).toBe(false);
  });

  it("emits assistant text from Claude stream-json assistant events", () => {
    const parsed = parseClaudeJsonLine(
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg_1",
          role: "assistant",
          content: [{ type: "text", text: "Hello from Claude." }]
        }
      })
    );

    expect(parsed?.chunks).toHaveLength(1);
    expect(parsed?.chunks[0]?.type).toBe("text");
    expect(parsed?.chunks[0]?.content).toBe("Hello from Claude.");
  });

  it("summarizes Claude tool_use events as command chunks", () => {
    const parsed = parseClaudeJsonLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tool_1",
              name: "Bash",
              input: { command: "git status" }
            }
          ]
        }
      })
    );

    expect(parsed?.chunks).toHaveLength(1);
    expect(parsed?.chunks[0]?.type).toBe("command");
    expect(parsed?.chunks[0]?.content).toBe("Bash: git status");
    expect(parsed?.chunks[0]?.data?.tool).toBe("Bash");
  });

  it("captures Claude result usage and final text", () => {
    const parsed = parseClaudeJsonLine(
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Final answer",
        usage: { input_tokens: 11, output_tokens: 4 }
      })
    );

    expect(parsed?.finalResult).toBe("Final answer");
    expect(parsed?.usage?.input_tokens).toBe(11);
    expect(parsed?.chunks).toHaveLength(0);
  });

  it("surfaces Claude result errors as readable error chunks", () => {
    const parsed = parseClaudeJsonLine(
      JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        result: "You've hit your usage limit. Try again later."
      })
    );

    expect(parsed?.chunks).toHaveLength(1);
    expect(parsed?.chunks[0]?.type).toBe("error");
    expect(parsed?.chunks[0]?.content).toContain("usage");
  });

  it("normalizes auth-related Claude errors into actionable guidance", () => {
    expect(normalizeClaudeFailure("error: not signed in")).toMatch(/claude auth login/i);
    expect(normalizeClaudeFailure("rate limit exceeded")).toMatch(/usage or rate limit/i);
    expect(normalizeClaudeFailure("model not found: foo")).toMatch(/selected model/i);
  });

  it("ignores non-JSON Claude output lines", () => {
    expect(parseClaudeJsonLine("just some text")).toBeUndefined();
    expect(parseClaudeJsonLine("")).toBeUndefined();
  });
});
