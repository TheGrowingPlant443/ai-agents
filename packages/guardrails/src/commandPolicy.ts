const destructivePatterns = [
  /\brm\s+-rf\s+(\/|~|\*)/i,
  /\bremove-item\b.*-recurse.*(c:\\|\/|system32|windows|program files)/i,
  /\bdel\b.*\b(system32|windows|program files)\b/i,
  /\bformat\b\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bbcdedit\b/i,
  /\breg\s+(delete|add|import)\b/i,
  /\bnetsh\s+advfirewall\b/i,
  /\bset-executionpolicy\b/i,
  /\btakeown\b/i,
  /\bicacls\b.*\b\/grant\b/i,
  /\bshutdown\b/i,
  /\bcipher\s+\/w\b/i,
  /\bsudo\s+rm\b/i,
  /\bsystem32\b/i
];

const humanApprovalPatterns = [
  /\b(choco|winget|brew|apt|dnf|yum|pacman)\s+(install|remove|upgrade)\b/i,
  /\bnpm\s+install\s+-g\b/i,
  /\bpnpm\s+add\s+-g\b/i,
  /\byarn\s+global\b/i,
  /\bpowershell\b.*\b-startprocess\b.*\b-verb\s+runas\b/i,
  /\bsudo\b/i
];

const safePrefixes = [
  "npm test",
  "npm run test",
  "npm run build",
  "npm run lint",
  "npm run typecheck",
  "npm install",
  "node ",
  "npx ",
  "git status",
  "git diff",
  "git log",
  "git branch",
  "git rev-parse",
  "git worktree",
  "cargo test",
  "cargo check",
  "cargo build",
  "python -m pytest",
  "pytest",
  "uv run"
];

export function normalizeCommand(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

export function matchesDangerousCommand(command: string): boolean {
  const normalized = normalizeCommand(command);
  return destructivePatterns.some((pattern) => pattern.test(normalized));
}

export function requiresHumanApprovalForCommand(command: string): boolean {
  const normalized = normalizeCommand(command);
  return humanApprovalPatterns.some((pattern) => pattern.test(normalized));
}

export function isAllowlistedCommand(command: string): boolean {
  const normalized = normalizeCommand(command).toLowerCase();
  return safePrefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix} `));
}
