import { describe, expect, it } from "vitest";
import { evaluateAction } from "../src/policy";

const workspaceRoot = process.platform === "win32" ? "C:\\projects\\demo" : "/projects/demo";
const insideFile = process.platform === "win32" ? "C:\\projects\\demo\\src\\index.ts" : "/projects/demo/src/index.ts";
const outsideFile = process.platform === "win32" ? "C:\\Users\\demo\\secrets.txt" : "/home/demo/secrets.txt";

describe("guardrail policy", () => {
  it("auto-approves project-local file writes", () => {
    const decision = evaluateAction({
      id: "proposal-1",
      projectId: "project-1",
      kind: "file_write",
      summary: "Update source file",
      targetPath: insideFile,
      requestedBy: "test",
      workspaceRoot
    });

    expect(decision.outcome).toBe("auto_approved");
    expect(decision.riskLevel).toBe("low");
  });

  it("requires approval for outside-workspace file writes", () => {
    const decision = evaluateAction({
      id: "proposal-1",
      projectId: "project-1",
      kind: "file_write",
      summary: "Write outside workspace",
      targetPath: outsideFile,
      requestedBy: "test",
      workspaceRoot
    });

    expect(decision.outcome).toBe("needs_human_approval");
  });

  it("blocks destructive shell commands", () => {
    const decision = evaluateAction({
      id: "proposal-1",
      projectId: "project-1",
      kind: "shell_run",
      summary: "Delete system files",
      command: process.platform === "win32" ? "Remove-Item -Recurse C:\\Windows" : "rm -rf /",
      cwd: workspaceRoot,
      requestedBy: "test",
      workspaceRoot
    });

    expect(decision.outcome).toBe("blocked");
    expect(decision.riskLevel).toBe("extreme");
  });

  it("routes architecture decisions to cloud review", () => {
    const decision = evaluateAction({
      id: "proposal-1",
      projectId: "project-1",
      kind: "decision",
      summary: "Choose authentication and permission system architecture",
      requestedBy: "test",
      workspaceRoot
    });

    expect(decision.outcome).toBe("needs_cloud_decision");
  });
});
