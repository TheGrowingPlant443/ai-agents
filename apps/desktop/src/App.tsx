import { useState } from "react";
import { Link, Outlet } from "@tanstack/react-router";
import {
  Bot,
  ClipboardList,
  FileClock,
  MessageSquareText,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  ShieldCheck,
  SlidersHorizontal,
  Terminal
} from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useWorkspace } from "./workspace";

export function AppShell() {
  const { board, projects, selectedProjectId, setSelectedProjectId } = useWorkspace();
  const queryClient = useQueryClient();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const pauseMutation = useMutation({
    mutationFn: ({ projectId, paused }: { projectId: string; paused: boolean }) => api.pauseProject(projectId, paused),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["board"] })
  });

  return (
    <div className={`app-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
      <aside className="sidebar">
        <div className="brand">
          <Bot size={24} />
          <div className="brand-copy">
            <strong>AI Team</strong>
            <span>Kanban Runtime</span>
          </div>
          <button
            type="button"
            className="sidebar-toggle"
            aria-label={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
            title={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}
            onClick={() => setSidebarCollapsed((current) => !current)}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </button>
        </div>

        <nav className="nav-list">
          <Link to="/" activeProps={{ className: "active" }}>
            <ClipboardList size={18} /> <span className="nav-label">Board</span>
          </Link>
          <Link to="/providers" activeProps={{ className: "active" }}>
            <Terminal size={18} /> <span className="nav-label">Providers</span>
          </Link>
          <Link to="/agents" activeProps={{ className: "active" }}>
            <MessageSquareText size={18} /> <span className="nav-label">Agents</span>
          </Link>
          <Link to="/approvals" activeProps={{ className: "active" }}>
            <ShieldCheck size={18} /> <span className="nav-label">Approvals</span>
          </Link>
          <Link to="/audit" activeProps={{ className: "active" }}>
            <FileClock size={18} /> <span className="nav-label">Audit</span>
          </Link>
          <Link to="/settings" activeProps={{ className: "active" }}>
            <SlidersHorizontal size={18} /> <span className="nav-label">Settings</span>
          </Link>
        </nav>

        <div className="sidebar-footer">
          <label>
            Project
            <select value={selectedProjectId ?? ""} onChange={(event) => setSelectedProjectId(event.target.value || null)}>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          {board ? (
            <button
              type="button"
              onClick={() => pauseMutation.mutate({ projectId: board.project.id, paused: !board.project.paused })}
            >
              {board.project.paused ? <Play size={16} /> : <Pause size={16} />}
              {board.project.paused ? "Resume" : "Pause"}
            </button>
          ) : null}
        </div>
      </aside>

      <main className="workspace-main">
        <Outlet />
      </main>
    </div>
  );
}

export function EmptyProjectState() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("First AI Team Project");
  const [goal, setGoal] = useState("Build a web application for managing customer orders.");
  const [rootPath, setRootPath] = useState("c:\\Udvikler\\ai-agents\\demo-project");
  const createProject = useMutation({
    mutationFn: () => api.createProject({ name, goal, rootPath, initializeGit: false }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] })
  });

  return (
    <section className="empty-state">
      <div className="empty-state-copy">
        <span className="eyebrow">New Workspace</span>
        <h1>Create a supervised AI team board</h1>
        <p>Start with a local project folder and a high-level goal. The runtime will create a dependency-aware board and assign roles from the connected providers.</p>
      </div>
      <form
        className="project-form"
        onSubmit={(event) => {
          event.preventDefault();
          createProject.mutate();
        }}
      >
        <label>
          Name
          <input value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          Goal
          <textarea value={goal} onChange={(event) => setGoal(event.target.value)} rows={4} />
        </label>
        <label>
          Project Folder
          <input value={rootPath} onChange={(event) => setRootPath(event.target.value)} />
        </label>
        <button type="submit" disabled={createProject.isPending}>
          <Play size={16} /> Create Board
        </button>
      </form>
    </section>
  );
}
