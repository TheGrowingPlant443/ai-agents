import type { TaskStatus } from "@ai-team/contracts";

export const kanbanColumns: Array<{ status: TaskStatus; label: string; tone: string }> = [
  { status: "backlog", label: "Backlog", tone: "neutral" },
  { status: "ready", label: "Ready", tone: "green" },
  { status: "in_progress", label: "In Progress", tone: "blue" },
  { status: "review", label: "Review", tone: "amber" },
  { status: "needs_changes", label: "Needs Changes", tone: "red" },
  { status: "blocked", label: "Blocked", tone: "red" },
  { status: "waiting_for_dependency", label: "Waiting", tone: "neutral" },
  { status: "needs_cloud_decision", label: "Cloud Decision", tone: "violet" },
  { status: "needs_human_approval", label: "Human Approval", tone: "amber" },
  { status: "done", label: "Done", tone: "green" }
];

export function statusLabel(status: TaskStatus): string {
  return kanbanColumns.find((column) => column.status === status)?.label ?? status;
}
