import { execFile, spawn, type ChildProcessWithoutNullStreams, type SpawnOptionsWithoutStdio } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ExecutableResult {
  stdout: string;
  stderr: string;
}

export async function resolveExecutable(command: string): Promise<string | undefined> {
  const lookup = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(lookup, [command], {
      windowsHide: true,
      timeout: 5000
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
  } catch {
    return undefined;
  }
}

export async function readVersion(command: string, args: string[] = ["--version"]): Promise<string | undefined> {
  try {
    const prepared = prepareSpawn(command, args, { windowsHide: true });
    const { stdout, stderr } = await execFileAsync(prepared.command, prepared.args, {
      ...prepared.options,
      timeout: 8000
    });
    return (stdout || stderr).trim().split(/\r?\n/)[0];
  } catch {
    return undefined;
  }
}

export async function runExecutable(command: string, args: string[], timeout = 8000): Promise<ExecutableResult> {
  const prepared = prepareSpawn(command, args, { windowsHide: true });
  const { stdout, stderr } = await execFileAsync(prepared.command, prepared.args, {
    ...prepared.options,
    timeout,
    maxBuffer: 1024 * 1024
  });
  return { stdout, stderr };
}

export function spawnExecutable(command: string, args: string[], options: SpawnOptionsWithoutStdio): ChildProcessWithoutNullStreams {
  const prepared = prepareSpawn(command, args, options);
  return spawn(prepared.command, prepared.args, prepared.options);
}

interface PreparedSpawn<O> {
  command: string;
  args: string[];
  options: O;
}

// Node 20.12+/22+ refuses to spawn `.cmd`/`.bat` files directly on Windows
// (CVE-2024-27980 mitigation), throwing `spawn EINVAL`. Wrap such calls through
// `cmd.exe /d /s /c "..."` with `windowsVerbatimArguments` so cmd.exe sees the
// fully quoted command line and the safety mitigation no longer applies.
export function prepareSpawn<O extends object>(
  command: string,
  args: string[],
  options: O
): PreparedSpawn<O> {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) {
    return { command, args, options };
  }

  const quotedArgs = args.map(quoteCmdArg).join(" ");
  const inner = quotedArgs ? `"${command}" ${quotedArgs}` : `"${command}"`;
  return {
    command: process.env.ComSpec ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${inner}"`],
    options: { ...options, windowsVerbatimArguments: true }
  };
}

function quoteCmdArg(arg: string): string {
  // cmd.exe argument quoting: wrap in double quotes, escape embedded quotes
  // by doubling, and escape characters cmd.exe treats specially with `^` so
  // the args reach the target program verbatim.
  const doubled = arg.replace(/"/g, '""');
  const escaped = doubled.replace(/([&|<>^()])/g, "^$1");
  return `"${escaped}"`;
}
