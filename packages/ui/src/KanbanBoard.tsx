import { DndContext, type DragEndEvent, useDraggable, useDroppable } from "@dnd-kit/core";
import { AlertTriangle, CheckCircle2, CircleDot, Cloud, LockKeyhole, PlayCircle } from "lucide-react";
import type { TaskCard, TaskStatus } from "@ai-team/contracts";
import { kanbanColumns, statusLabel } from "./status";

export interface KanbanBoardProps {
  tasks: TaskCard[];
  selectedTaskId?: string | null | undefined;
  onSelectTask(task: TaskCard): void;
  onMoveTask(taskId: string, status: TaskStatus): void;
}

export function KanbanBoard({ tasks, selectedTaskId, onSelectTask, onMoveTask }: KanbanBoardProps) {
  const taskById = new Map(tasks.map((task) => [task.id, task]));

  function handleDragEnd(event: DragEndEvent) {
    const taskId = String(event.active.id);
    const status = event.over?.id as TaskStatus | undefined;
    if (!status || !taskById.has(taskId)) {
      return;
    }
    onMoveTask(taskId, status);
  }

  return (
    <DndContext onDragEnd={handleDragEnd}>
      <div className="kanban-board" role="list" aria-label="Kanban board">
        {kanbanColumns.map((column) => (
          <KanbanColumn
            key={column.status}
            status={column.status}
            label={column.label}
            tone={column.tone}
            tasks={tasks.filter((task) => task.status === column.status)}
            selectedTaskId={selectedTaskId}
            onSelectTask={onSelectTask}
          />
        ))}
      </div>
    </DndContext>
  );
}

function KanbanColumn({
  status,
  label,
  tone,
  tasks,
  selectedTaskId,
  onSelectTask
}: {
  status: TaskStatus;
  label: string;
  tone: string;
  tasks: TaskCard[];
  selectedTaskId?: string | null | undefined;
  onSelectTask(task: TaskCard): void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section ref={setNodeRef} className={`kanban-column tone-${tone} ${isOver ? "is-over" : ""}`}>
      <div className="column-header">
        <span>{label}</span>
        <strong>{tasks.length}</strong>
      </div>
      <div className="column-stack">
        {tasks.map((task) => (
          <TaskCardView
            key={task.id}
            task={task}
            active={task.id === selectedTaskId}
            onSelect={() => onSelectTask(task)}
          />
        ))}
      </div>
    </section>
  );
}

function TaskCardView({ task, active, onSelect }: { task: TaskCard; active: boolean; onSelect(): void }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: task.id });
  const style = transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined;
  const Icon = statusIcon(task.status);

  return (
    <article
      ref={setNodeRef}
      style={style}
      className={`task-card ${active ? "is-active" : ""} ${isDragging ? "is-dragging" : ""}`}
      onClick={onSelect}
      {...attributes}
      {...listeners}
    >
      <div className="task-card-top">
        <span className={`complexity complexity-${task.complexity}`}>{task.complexity}</span>
        <Icon size={16} aria-label={statusLabel(task.status)} />
      </div>
      <h3>{task.title}</h3>
      <p>{task.description}</p>
      <div className="task-card-meta">
        <span>{task.priority}</span>
        <span>{task.acceptanceCriteria.length} checks</span>
        {task.blockedByTaskIds.length > 0 && <span>{task.blockedByTaskIds.length} blockers</span>}
      </div>
    </article>
  );
}

function statusIcon(status: TaskStatus) {
  if (status === "done") {
    return CheckCircle2;
  }
  if (status === "in_progress") {
    return PlayCircle;
  }
  if (status === "blocked" || status === "needs_changes") {
    return AlertTriangle;
  }
  if (status === "needs_cloud_decision") {
    return Cloud;
  }
  if (status === "needs_human_approval") {
    return LockKeyhole;
  }
  return CircleDot;
}
