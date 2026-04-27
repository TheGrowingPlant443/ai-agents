import path from "node:path";

const windowsSystemRoots = [
  "c:\\windows",
  "c:\\program files",
  "c:\\program files (x86)",
  "c:\\programdata",
  "c:\\users\\default",
  "c:\\recovery"
];

const unixSystemRoots = ["/bin", "/boot", "/dev", "/etc", "/lib", "/lib64", "/proc", "/root", "/sbin", "/sys", "/usr"];

export function normalizeForPolicy(inputPath: string): string {
  return path.resolve(inputPath).toLowerCase();
}

export function isInsideWorkspace(targetPath: string | null | undefined, workspaceRoot: string): boolean {
  if (!targetPath) {
    return false;
  }

  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(workspaceRoot);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function isSystemPath(targetPath: string | null | undefined): boolean {
  if (!targetPath) {
    return false;
  }

  const normalized = normalizeForPolicy(targetPath);
  if (process.platform === "win32") {
    return windowsSystemRoots.some((root) => normalized === root || normalized.startsWith(`${root}\\`));
  }

  return unixSystemRoots.some((root) => normalized === root || normalized.startsWith(`${root}/`));
}
