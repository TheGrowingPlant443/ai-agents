import { createContext, useContext, useEffect, useMemo, useState, type PropsWithChildren } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BoardState, Project, ProviderConnection } from "@ai-team/contracts";
import { api, runtimeWsUrl } from "./api";

interface WorkspaceContextValue {
  selectedProjectId: string | null;
  setSelectedProjectId(projectId: string | null): void;
  projects: Project[];
  providers: ProviderConnection[];
  board: BoardState | undefined;
  isLoading: boolean;
}

const WorkspaceContext = createContext<WorkspaceContextValue | undefined>(undefined);

export function WorkspaceProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() => localStorage.getItem("ai-team:last-project"));
  const bootstrap = useQuery({ queryKey: ["bootstrap"], queryFn: api.bootstrap, refetchOnWindowFocus: false });
  const projects = bootstrap.data?.projects ?? [];
  // Drop a stored selectedProjectId once the bootstrap returns and it does not
  // match any known project — otherwise the runtime errors with "Project was
  // not found" on every chat or workspace call.
  const knownProjectIds = useMemo(() => new Set(projects.map((project) => project.id)), [projects]);
  const effectiveProjectId =
    selectedProjectId && knownProjectIds.has(selectedProjectId) ? selectedProjectId : null;

  useEffect(() => {
    if (!bootstrap.isSuccess) {
      return;
    }
    if (selectedProjectId && !knownProjectIds.has(selectedProjectId)) {
      setSelectedProjectId(null);
    }
  }, [bootstrap.isSuccess, knownProjectIds, selectedProjectId]);

  useEffect(() => {
    if (effectiveProjectId) {
      localStorage.setItem("ai-team:last-project", effectiveProjectId);
    } else {
      localStorage.removeItem("ai-team:last-project");
    }
  }, [effectiveProjectId]);

  useEffect(() => {
    const socket = new WebSocket(`${runtimeWsUrl}/ws`);
    socket.onmessage = () => {
      void queryClient.invalidateQueries({ queryKey: ["board"] });
      void queryClient.invalidateQueries({ queryKey: ["audit"] });
      void queryClient.invalidateQueries({ queryKey: ["proposals"] });
      void queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
    };
    return () => socket.close();
  }, [queryClient]);

  const boardQuery = useQuery({
    queryKey: ["board", effectiveProjectId],
    queryFn: () => api.getBoard(effectiveProjectId!),
    enabled: Boolean(effectiveProjectId),
    refetchOnWindowFocus: false
  });
  const providers = boardQuery.data?.providers ?? bootstrap.data?.providers ?? [];

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      selectedProjectId: effectiveProjectId,
      setSelectedProjectId,
      projects,
      providers,
      board: boardQuery.data,
      isLoading: bootstrap.isLoading || boardQuery.isLoading
    }),
    [boardQuery.data, boardQuery.isLoading, bootstrap.isLoading, effectiveProjectId, projects, providers]
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) {
    throw new Error("useWorkspace must be used within WorkspaceProvider.");
  }
  return value;
}
