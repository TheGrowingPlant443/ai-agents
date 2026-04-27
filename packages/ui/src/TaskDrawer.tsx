import { Check, ClipboardCheck, Play, Send, X } from "lucide-react";
import type { AgentRole, ProviderConnection, TaskCard } from "@ai-team/contracts";
import { statusLabel } from "./status";

export interface TaskDrawerProps {
  task?: TaskCard | null;
  roles: AgentRole[];
  providers: ProviderConnection[];
  onClose(): void;
  onStart(task: TaskCard): void;
  onSubmitForReview(task: TaskCard): void;
  onApprove(task: TaskCard): void;
  onRequestChanges(task: TaskCard): void;
}

export function TaskDrawer({
  task,
  roles,
  providers,
  onClose,
  onStart,
  onSubmitForReview,
  onApprove,
  onRequestChanges
}: TaskDrawerProps) {
  if (!task) {
    return null;
  }

  const role = roles.find((candidate) => candidate.id === task.assignedAgentRoleId);
  const provider = providers.find((candidate) => candidate.id === task.assignedProviderConnectionId);

  return (
    <aside className="task-drawer" aria-label="Task detail">
      <div className="drawer-header">
        <div>
          <span className="eyebrow">{statusLabel(task.status)}</span>
          <h2>{task.title}</h2>
        </div>
        <button className="icon-button" type="button" onClick={onClose} aria-label="Close task">
          <X size={18} />
        </button>
      </div>

      <p className="drawer-description">{task.description}</p>

      <div className="drawer-actions">
        <button type="button" onClick={() => onStart(task)} disabled={task.status !== "ready"}>
          <Play size={16} /> Start
        </button>
        <button type="button" onClick={() => onSubmitForReview(task)} disabled={task.status !== "in_progress"}>
          <Send size={16} /> Submit
        </button>
        <button type="button" onClick={() => onApprove(task)} disabled={task.status !== "review"}>
          <Check size={16} /> Approve
        </button>
        <button type="button" onClick={() => onRequestChanges(task)} disabled={task.status !== "review"}>
          <ClipboardCheck size={16} /> Changes
        </button>
      </div>

      <dl className="detail-grid">
        <div>
          <dt>Complexity</dt>
          <dd>{task.complexity}</dd>
        </div>
        <div>
          <dt>Priority</dt>
          <dd>{task.priority}</dd>
        </div>
        <div>
          <dt>Agent</dt>
          <dd>{role?.name ?? "Unassigned"}</dd>
        </div>
        <div>
          <dt>Provider</dt>
          <dd>{provider?.accountLabel ?? "Unassigned"}</dd>
        </div>
      </dl>

      <section className="drawer-section">
        <h3>Acceptance Criteria</h3>
        <ul>
          {task.acceptanceCriteria.map((criterion) => (
            <li key={criterion}>{criterion}</li>
          ))}
        </ul>
      </section>

      <section className="drawer-section">
        <h3>Safety Limits</h3>
        <ul>
          {task.safetyLimits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      </section>

      <section className="drawer-section">
        <h3>Review Notes</h3>
        {task.reviewComments.length === 0 ? <p className="muted">No review comments yet.</p> : null}
        {task.reviewComments.map((comment) => (
          <p key={comment} className="note">
            {comment}
          </p>
        ))}
      </section>
    </aside>
  );
}
