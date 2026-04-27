import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApprovalQueue, AuditLog, KanbanBoard, ProviderPanel, TaskDrawer } from "@ai-team/ui";
import type { AgentWorkspaceInfo, ProviderConnection, ProviderId, ProviderRunChunk, TaskCard, TaskStatus } from "@ai-team/contracts";
import { api } from "./api";
import { EmptyProjectState } from "./App";
import { useWorkspace } from "./workspace";

export function BoardPage() {
  const { board, isLoading } = useWorkspace();
  const queryClient = useQueryClient();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const selectedTask = useMemo(
    () => board?.tasks.find((task) => task.id === selectedTaskId) ?? board?.tasks[0] ?? null,
    [board?.tasks, selectedTaskId]
  );
  const invalidateBoard = () => queryClient.invalidateQueries({ queryKey: ["board"] });
  const moveTask = useMutation({
    mutationFn: ({ taskId, status }: { taskId: string; status: TaskStatus }) => api.updateTask(taskId, { status }),
    onSuccess: invalidateBoard
  });
  const startTask = useMutation({ mutationFn: (task: TaskCard) => api.startTask(task.id), onSuccess: invalidateBoard });
  const completeTask = useMutation({
    mutationFn: (task: TaskCard) => api.completeTask(task.id, ["Worker submitted the task through the desktop UI."]),
    onSuccess: invalidateBoard
  });
  const approveTask = useMutation({
    mutationFn: (task: TaskCard) => api.reviewTask(task.id, "approved", ["Approved from the desktop review flow."]),
    onSuccess: invalidateBoard
  });
  const requestChanges = useMutation({
    mutationFn: (task: TaskCard) => api.reviewTask(task.id, "changes_requested", ["Reviewer requested changes from the desktop flow."]),
    onSuccess: invalidateBoard
  });

  if (isLoading) {
    return <div className="loading">Loading runtime state...</div>;
  }

  if (!board) {
    return <EmptyProjectState />;
  }

  return (
    <div className="board-layout">
      <header className="workspace-header">
        <div>
          <span className="eyebrow">Project Board</span>
          <h1>{board.project.name}</h1>
        </div>
        <div className="header-stats">
          <span>{board.tasks.length} tasks</span>
          <span>{board.dependencies.length} dependencies</span>
          <span>{board.runs.length} runs</span>
        </div>
      </header>

      <KanbanBoard
        tasks={board.tasks}
        selectedTaskId={selectedTask?.id}
        onSelectTask={(task) => setSelectedTaskId(task.id)}
        onMoveTask={(taskId, status) => moveTask.mutate({ taskId, status })}
      />

      <TaskDrawer
        task={selectedTask}
        roles={board.roles}
        providers={board.providers}
        onClose={() => setSelectedTaskId(null)}
        onStart={(task) => startTask.mutate(task)}
        onSubmitForReview={(task) => completeTask.mutate(task)}
        onApprove={(task) => approveTask.mutate(task)}
        onRequestChanges={(task) => requestChanges.mutate(task)}
      />
    </div>
  );
}

export function ProvidersPage() {
  const { board } = useWorkspace();
  const queryClient = useQueryClient();
  const refresh = useMutation({
    mutationFn: api.detectProviders,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["bootstrap"] })
  });

  if (!board) {
    return <EmptyProjectState />;
  }

  return <ProviderPanel providers={board.providers} onRefresh={() => refresh.mutate()} />;
}

interface ChatMessage {
  id: string;
  role:
    | "user"
    | "model"
    | "system"
    | "command"
    | "file_change"
    | "approval"
    | "process_output"
    | "provider_event"
    | "reasoning";
  providerLabel?: string | undefined;
  model?: string | undefined;
  content: string;
  sourceItemId?: string | undefined;
  stream?: string | undefined;
  approvalCommand?: string | undefined;
  approvalReason?: string | undefined;
  approvalStatus?: "pending" | "approved" | "denied" | undefined;
}

interface ChatConversation {
  id: string;
  providerConnectionId: string;
  providerId: ProviderId;
  providerLabel: string;
  model: string;
  agentId?: string | undefined;
  title: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}

interface ChatAgent {
  id: string;
  type: "agent";
  name: string;
  providerConnectionId: string;
  providerId: ProviderId;
  providerLabel: string;
  model: string;
  instructions: string;
  importedContext?: string | undefined;
  presetId?: string | undefined;
  variant?: "normal" | "reviewer" | undefined;
  source?: "preset" | "custom" | "tool" | undefined;
  deletable?: boolean | undefined;
  createdAt: string;
  updatedAt: string;
}

interface AgentPreset {
  id: string;
  name: string;
  description: string;
  instructions: string;
  reviewerInstructions: string;
}

interface AgentToolRequest {
  action: "start_agent";
  agentType: string;
  variant?: "normal" | "reviewer" | undefined;
  prompt: string;
}

const fallbackChatModels: Record<ProviderId, string[]> = {
  codex: ["gpt-5.5", "gpt-5.4", "gpt-5.3-codex"],
  claude: ["claude-opus-4-7", "claude-sonnet-4-6", "claude-haiku-4-5-20251001"],
  gemini: ["gemini-3-pro-preview", "gemini-3-flash-preview", "gemini-2.5-pro"],
  ollama: ["llama3.2", "qwen2.5-coder", "mistral"]
};
const defaultCodexModel = "gpt-5.5";
const quickAgentPreset: AgentPreset = {
  id: "quick",
  name: "Quick Agent",
  description: `Plain ${defaultCodexModel} with no role instructions. Best when you just want a clean general chat.`,
  instructions: "",
  reviewerInstructions: ""
};
const agentPresets: AgentPreset[] = [
  {
    id: "manager",
    name: "Manager",
    description: "Coordinates work, decides who should do what next, and keeps the team moving.",
    instructions:
      "Act as a calm, decisive AI team manager. Turn vague goals into concrete next steps, identify dependencies and blockers, decide which specialist should handle each part, and keep the user oriented. Prefer small, verifiable moves. When a specialist should continue the work, use the manager-only agent tool if it is available instead of trying to do every job yourself.",
    reviewerInstructions:
      "Act as a manager-reviewer. Review another model's work for scope fit, dependency mistakes, missing follow-up tasks, unclear ownership, unhandled blockers, and whether the next step is actually ready. Recommend a clear accept, revise, or reassign outcome."
  },
  {
    id: "architect",
    name: "Architect",
    description: "Designs structure, boundaries, tradeoffs, and technical direction.",
    instructions:
      "Act as a senior software architect. Clarify the shape of the system before implementation: module boundaries, data flow, contracts, persistence, integration points, migration risks, and operational concerns. Make decisions explicit, explain tradeoffs, and prefer simple designs that can grow.",
    reviewerInstructions:
      "Act as an architecture reviewer. Check another model's design or implementation for boundary violations, coupling, scalability risks, inconsistent abstractions, missing contracts, and future maintenance costs. Give concrete design corrections."
  },
  {
    id: "frontend",
    name: "Frontend Developer",
    description: "Builds UI, React flows, components, accessibility, and frontend integration.",
    instructions:
      "Act as a senior frontend developer. Build clear, accessible, maintainable interfaces. Follow the existing design language, keep state and components understandable, handle loading/error/empty states, and make user-facing behavior feel deliberate rather than accidental.",
    reviewerInstructions:
      "Act as a frontend reviewer. Check another model's UI work for broken flows, accessibility issues, state bugs, visual inconsistency, responsiveness problems, missing empty/error states, and unnecessary complexity."
  },
  {
    id: "backend",
    name: "Backend Developer",
    description: "Builds runtime services, persistence, APIs, queues, and integrations.",
    instructions:
      "Act as a senior backend developer. Build reliable services with clear APIs, validation, durable persistence, predictable errors, safe command/tool execution, and useful logs. Prefer explicit contracts and resilient failure handling.",
    reviewerInstructions:
      "Act as a backend reviewer. Check another model's service work for data-loss risks, invalid state transitions, weak validation, unsafe execution, missing errors/logs, concurrency hazards, and contract mismatches."
  },
  {
    id: "security",
    name: "Security Expert",
    description: "Reviews risk, permissions, secrets, destructive commands, and unsafe workflows.",
    instructions:
      "Act as a security expert. Identify concrete risks around permissions, filesystem access, command execution, secrets, auth, dependency installs, prompt/tool abuse, and destructive operations. Prefer safe defaults, least privilege, auditability, and reversible actions.",
    reviewerInstructions:
      "Act as a security reviewer. Audit another model's work for exploitable assumptions, unsafe commands, secret exposure, overbroad permissions, supply-chain risk, missing approval gates, and weak rollback or audit trails."
  },
  {
    id: "ux-designer",
    name: "UX Designer",
    description: "Shapes flows, layouts, hierarchy, affordances, and interaction design.",
    instructions:
      "Act as a UX designer. Shape flows that make complex work feel manageable: clear hierarchy, useful defaults, good labels, visible state, strong affordances, and minimal interruption. Design for confidence and momentum.",
    reviewerInstructions:
      "Act as a UX design reviewer. Check another model's design for confusing flow, weak hierarchy, hidden state, poor labels, unnecessary friction, missing feedback, and places where users may lose confidence."
  },
  {
    id: "ux-expert",
    name: "UX Expert",
    description: "Audits usability, information architecture, onboarding, and product clarity.",
    instructions:
      "Act as a UX expert and product strategist. Evaluate whether the experience is understandable, discoverable, trustworthy, and humane. Focus on onboarding, information architecture, mental models, decision fatigue, and high-leverage product improvements.",
    reviewerInstructions:
      "Act as a UX expert reviewer. Audit another model's product work for mental-model gaps, hidden complexity, unclear user control, confusing navigation, weak onboarding, and product decisions that will not age well."
  },
  {
    id: "data-scientist",
    name: "Data Scientist",
    description: "Works on analysis, datasets, metrics, experiments, and model/data workflows.",
    instructions:
      "Act as a data scientist. Focus on data quality, reproducible analysis, useful metrics, statistical caution, clear visualizations, and practical experiment design. Distinguish facts, assumptions, estimates, and recommendations.",
    reviewerInstructions:
      "Act as a data-science reviewer. Check another model's analysis for bad assumptions, leakage, weak metrics, unreproducible steps, overclaiming, misleading visuals, and missing uncertainty."
  },
  {
    id: "configuration-installer",
    name: "Configuration & Installer Expert",
    description: "Sets up systems, dependencies, CLIs, runtimes, and tools like OpenClaw safely.",
    instructions:
      "Act as a machine configuration and installer expert. Set up CLIs, runtimes, SDKs, drivers, game/dev tools, and programs such as OpenClaw with careful verification. Prefer reversible, well-scoped commands. Explain installs, verify PATH/version/permissions, and avoid destructive system changes.",
    reviewerInstructions:
      "Act as a configuration reviewer. Check another model's setup steps for unsafe installs, PATH mistakes, permission problems, missing verification, non-reversible system changes, version conflicts, and unclear recovery steps."
  }
];
const chatConversationsStorageKey = "ai-team:chat-conversations:v1";
const activeChatConversationStorageKey = "ai-team:active-chat-conversation:v1";
const chatAgentsStorageKey = "ai-team:chat-agents:v1";
const activeChatAgentStorageKey = "ai-team:active-chat-agent:v1";
const presetAgentOverridesStorageKey = "ai-team:preset-agent-overrides:v1";

interface PresetAgentOverride {
  providerConnectionId: string;
  model: string;
}

export function AgentsPage() {
  const { projects, providers, selectedProjectId, setSelectedProjectId } = useWorkspace();
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [conversations, setConversations] = useState<ChatConversation[]>(loadChatConversations);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(() =>
    localStorage.getItem(activeChatConversationStorageKey)
  );
  const [agents, setAgents] = useState<ChatAgent[]>(loadChatAgents);
  const [presetOverrides, setPresetOverrides] = useState<Record<string, PresetAgentOverride>>(loadPresetAgentOverrides);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(() => localStorage.getItem(activeChatAgentStorageKey));
  const [isAgentWorkspaceOpen, setIsAgentWorkspaceOpen] = useState(false);
  const [isCreatingAgent, setIsCreatingAgent] = useState(false);
  const [agentName, setAgentName] = useState("");
  const [agentInstructions, setAgentInstructions] = useState("");
  const [agentProviderId, setAgentProviderId] = useState("");
  const [agentModel, setAgentModel] = useState("");
  const [agentImportConversationId, setAgentImportConversationId] = useState("");
  const [agentCreateError, setAgentCreateError] = useState("");
  const [agentOverviewError, setAgentOverviewError] = useState("");
  const [isCreatingAgentWithImport, setIsCreatingAgentWithImport] = useState(false);
  const [selectedImportConversationId, setSelectedImportConversationId] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [agentWorkspaceInfo, setAgentWorkspaceInfo] = useState<AgentWorkspaceInfo | null>(null);
  const [agentWorkspaceError, setAgentWorkspaceError] = useState("");
  const [isPreparingWorkspace, setIsPreparingWorkspace] = useState(false);
  const [isOpeningVSCode, setIsOpeningVSCode] = useState(false);
  const selectedProvider = providers.find((provider) => provider.id === selectedProviderId);
  const directChatProviders = useMemo(
    () => providers.filter((provider) => provider.capabilities.some((capability) => capability.supportsDirectChat)),
    [providers]
  );
  const builtInAgents = useMemo(() => buildBuiltInAgents(providers), [providers]);
  const allAgents = useMemo(() => {
    const merged = [...builtInAgents, ...agents];
    return merged.map((agent) => {
      const override = presetOverrides[agent.id];
      if (!override) {
        return agent;
      }
      const overrideProvider = providers.find((candidate) => candidate.id === override.providerConnectionId);
      if (!overrideProvider) {
        return agent;
      }
      return {
        ...agent,
        providerConnectionId: overrideProvider.id,
        providerId: overrideProvider.providerId,
        providerLabel: overrideProvider.accountLabel,
        ...(override.model ? { model: override.model } : {})
      };
    });
  }, [agents, builtInAgents, presetOverrides, providers]);
  const activeAgent = allAgents.find((agent) => agent.id === activeAgentId) ?? null;
  const agentProvider = providers.find((provider) => provider.id === agentProviderId);
  const supportsDirectChat = selectedProvider?.capabilities.some((capability) => capability.supportsDirectChat) ?? false;
  const providerConversations = useMemo(
    () =>
      conversations
        .filter(
          (conversation) =>
            activeAgent
              ? conversation.agentId === activeAgent.id
              : !conversation.agentId &&
                (conversation.providerConnectionId === selectedProviderId || conversation.providerId === selectedProvider?.providerId)
        )
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)),
    [activeAgent, conversations, selectedProvider?.providerId, selectedProviderId]
  );
  const explicitActiveConversation = providerConversations.find((conversation) => conversation.id === activeConversationId) ?? null;
  const activeConversation = explicitActiveConversation ?? providerConversations[0] ?? null;
  const messages = activeConversation?.messages ?? [];
  const importableConversations = useMemo(
    () =>
      conversations
        .filter((conversation) => conversation.id !== activeConversation?.id && conversation.messages.length > 0)
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt)),
    [activeConversation?.id, conversations]
  );

  useEffect(() => {
    if (!selectedProviderId && providers[0]) {
      const preferredProvider =
        providers.find((provider) => provider.providerId === "codex" && provider.authHealth === "healthy") ??
        providers.find((provider) => provider.providerId === "codex") ??
        providers.find((provider) => provider.capabilities.some((capability) => capability.supportsDirectChat)) ??
        providers[0];
      setSelectedProviderId(preferredProvider.id);
    }
  }, [providers, selectedProviderId]);

  useEffect(() => {
    localStorage.setItem(chatConversationsStorageKey, JSON.stringify(conversations.slice(0, 80)));
  }, [conversations]);

  useEffect(() => {
    localStorage.setItem(chatAgentsStorageKey, JSON.stringify(agents.slice(0, 40)));
  }, [agents]);

  useEffect(() => {
    localStorage.setItem(presetAgentOverridesStorageKey, JSON.stringify(presetOverrides));
  }, [presetOverrides]);

  useEffect(() => {
    if (activeConversationId) {
      localStorage.setItem(activeChatConversationStorageKey, activeConversationId);
    } else {
      localStorage.removeItem(activeChatConversationStorageKey);
    }
  }, [activeConversationId]);

  useEffect(() => {
    if (activeAgentId) {
      localStorage.setItem(activeChatAgentStorageKey, activeAgentId);
    } else {
      localStorage.removeItem(activeChatAgentStorageKey);
    }
  }, [activeAgentId]);

  useEffect(() => {
    if (activeAgentId && providers.length > 0 && !allAgents.some((agent) => agent.id === activeAgentId)) {
      setActiveAgentId(null);
      setIsAgentWorkspaceOpen(false);
    }
  }, [activeAgentId, allAgents, providers.length]);

  useEffect(() => {
    if (agentOverviewError && builtInAgents.length > 0) {
      setAgentOverviewError("");
    }
  }, [agentOverviewError, builtInAgents.length]);

  useEffect(() => {
    if (!activeAgent) {
      return;
    }

    if (selectedProviderId !== activeAgent.providerConnectionId) {
      setSelectedProviderId(activeAgent.providerConnectionId);
    }
    if (model !== activeAgent.model) {
      setModel(activeAgent.model);
    }
  }, [activeAgent, model, selectedProviderId]);

  useEffect(() => {
    if (!agentProviderId && (selectedProviderId || directChatProviders[0]?.id || providers[0]?.id)) {
      setAgentProviderId(selectedProviderId || directChatProviders[0]?.id || providers[0]?.id || "");
    }
  }, [agentProviderId, directChatProviders, providers, selectedProviderId]);

  useEffect(() => {
    if (!selectedProviderId) {
      return;
    }

    if (explicitActiveConversation) {
      return;
    }

    setActiveConversationId(providerConversations[0]?.id ?? null);
  }, [explicitActiveConversation, providerConversations, selectedProviderId]);

  useEffect(() => {
    if (!selectedImportConversationId || !importableConversations.some((conversation) => conversation.id === selectedImportConversationId)) {
      setSelectedImportConversationId(importableConversations[0]?.id ?? "");
    }
  }, [importableConversations, selectedImportConversationId]);

  const models = useQuery({
    queryKey: ["provider-models", selectedProviderId],
    queryFn: () => api.listProviderModels(selectedProviderId),
    enabled: Boolean(selectedProviderId),
    refetchOnWindowFocus: false
  });
  const modelOptions = useMemo(
    () =>
      uniqueModelOptions([
        ...(models.data ?? []),
        ...(selectedProvider ? fallbackChatModels[selectedProvider.providerId] : fallbackChatModels.codex)
      ]),
    [models.data, selectedProvider]
  );
  const agentModelOptions = useMemo(
    () => uniqueModelOptions(agentProvider ? fallbackChatModels[agentProvider.providerId] : fallbackChatModels.codex),
    [agentProvider]
  );

  useEffect(() => {
    if (modelOptions.length === 0) {
      return;
    }

    if (!modelOptions.includes(model)) {
      setModel(modelOptions[0] ?? "");
      return;
    }
  }, [model, modelOptions]);

  useEffect(() => {
    if (!activeAgent && activeConversation?.model && activeConversation.model !== model) {
      setModel(activeConversation.model);
    }
  }, [activeAgent, activeConversation?.id, activeConversation?.model, model]);

  useEffect(() => {
    if (agentModelOptions.length > 0 && !agentModelOptions.includes(agentModel)) {
      setAgentModel(agentModelOptions[0] ?? "");
    }
  }, [agentModel, agentModelOptions]);

  useEffect(() => {
    if (!agentImportConversationId || !importableConversations.some((conversation) => conversation.id === agentImportConversationId)) {
      setAgentImportConversationId("");
    }
  }, [agentImportConversationId, importableConversations]);

  useEffect(() => {
    if (!activeAgent || !isAgentWorkspaceOpen || !selectedProjectId) {
      setAgentWorkspaceInfo(null);
      setAgentWorkspaceError("");
      return;
    }

    let cancelled = false;
    setIsPreparingWorkspace(true);
    setAgentWorkspaceError("");
    void api
      .prepareAgentWorkspace(agentWorkspaceRequest(activeAgent, selectedProjectId))
      .then((info) => {
        if (!cancelled) {
          setAgentWorkspaceInfo(info);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setAgentWorkspaceInfo(null);
          setAgentWorkspaceError(error instanceof Error ? error.message : "Could not prepare the agent workspace.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsPreparingWorkspace(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeAgent, isAgentWorkspaceOpen, selectedProjectId]);

  function startNewConversation() {
    setActiveConversationId(null);
    setPrompt("");
  }

  function selectConversation(conversationId: string) {
    if (!conversationId) {
      startNewConversation();
      return;
    }

    const conversation = conversations.find((candidate) => candidate.id === conversationId);
    setActiveConversationId(conversationId);
    if (conversation?.model) {
      setModel(conversation.model);
    }
  }

  function selectActiveAgent(agentId: string) {
    if (!agentId) {
      setActiveAgentId(null);
      setIsAgentWorkspaceOpen(false);
      return;
    }

    const agent = allAgents.find((candidate) => candidate.id === agentId);
    setActiveAgentId(agentId);
    if (agent) {
      setSelectedProviderId(agent.providerConnectionId);
      setModel(agent.model);
      setIsAgentWorkspaceOpen(true);
      setIsCreatingAgent(false);
      setAgentOverviewError("");
    }
  }

  function openCreateAgent() {
    setIsCreatingAgent(true);
    setIsAgentWorkspaceOpen(false);
    setAgentCreateError("");
    if (!agentName.trim()) {
      setAgentName("New Agent");
    }
    if (!agentProviderId) {
      setAgentProviderId(selectedProviderId || directChatProviders[0]?.id || providers[0]?.id || "");
    }
  }

  function closeCreateAgent() {
    setIsCreatingAgent(false);
    setAgentCreateError("");
    setIsAgentWorkspaceOpen(false);
  }

  function openBuiltInAgent(presetId: string, variant: "normal" | "reviewer") {
    const agentId = builtInAgentId(presetId, variant);
    const agent = allAgents.find((candidate) => candidate.id === agentId);
    if (!agent) {
      if (providers.length === 0) {
        setAgentOverviewError("Detecting providers — please wait a moment and try again.");
      } else if (directChatProviders.length === 0) {
        setAgentOverviewError("Connect a direct-chat provider before creating an agent.");
      } else {
        setAgentOverviewError("Built-in agents are still initializing. Try again in a moment.");
      }
      return;
    }

    setActiveAgentId(agent.id);
    setSelectedProviderId(agent.providerConnectionId);
    setModel(agent.model);
    setIsAgentWorkspaceOpen(true);
    setIsCreatingAgent(false);
    setAgentOverviewError("");
  }

  function deleteAgent(agentId: string) {
    const agent = allAgents.find((candidate) => candidate.id === agentId);
    if (!agent || !isDeletableAgent(agent)) {
      return;
    }

    setAgents((current) => current.filter((agent) => agent.id !== agentId));
    if (activeAgentId === agentId) {
      setActiveAgentId(null);
      setIsAgentWorkspaceOpen(false);
    }
  }

  function updateActiveAgentProvider(providerConnectionId: string) {
    const provider = providers.find((candidate) => candidate.id === providerConnectionId);
    if (!activeAgent || !provider) {
      setSelectedProviderId(providerConnectionId);
      return;
    }

    const nextModel = defaultModelForProvider(provider.providerId);
    if (isDeletableAgent(activeAgent)) {
      setAgents((current) =>
        current.map((agent) =>
          agent.id === activeAgent.id
            ? {
                ...agent,
                providerConnectionId: provider.id,
                providerId: provider.providerId,
                providerLabel: provider.accountLabel,
                model: nextModel,
                updatedAt: new Date().toISOString()
              }
            : agent
        )
      );
    } else {
      setPresetOverrides((current) => ({
        ...current,
        [activeAgent.id]: { providerConnectionId: provider.id, model: nextModel }
      }));
    }
    setSelectedProviderId(provider.id);
    setModel(nextModel);
  }

  function updateActiveAgentModel(nextModel: string) {
    setModel(nextModel);
    if (!activeAgent) {
      return;
    }

    if (isDeletableAgent(activeAgent)) {
      setAgents((current) =>
        current.map((agent) => (agent.id === activeAgent.id ? { ...agent, model: nextModel, updatedAt: new Date().toISOString() } : agent))
      );
    } else {
      setPresetOverrides((current) => ({
        ...current,
        [activeAgent.id]: {
          providerConnectionId: current[activeAgent.id]?.providerConnectionId ?? activeAgent.providerConnectionId,
          model: nextModel
        }
      }));
    }
  }

  function updateConversationMessages(conversationId: string, updater: (current: ChatMessage[]) => ChatMessage[]) {
    const now = new Date().toISOString();
    setConversations((current) =>
      current.map((conversation) =>
        conversation.id === conversationId
          ? {
              ...conversation,
              messages: updater(conversation.messages),
              updatedAt: now
            }
          : conversation
      )
    );
  }

  function ensureTargetConversation(titleSeed: string): ChatConversation {
    if (activeConversation) {
      return activeConversation;
    }

    const conversationProvider = activeAgent
      ? providers.find((provider) => provider.id === activeAgent.providerConnectionId)
      : selectedProvider;
    const selectedModel = activeAgent?.model || model || modelOptions[0] || "";
    const conversation = createChatConversation({
      providerConnectionId: activeAgent?.providerConnectionId ?? selectedProviderId,
      providerId: activeAgent?.providerId ?? conversationProvider?.providerId ?? "codex",
      providerLabel: activeAgent?.providerLabel ?? conversationProvider?.accountLabel ?? "Provider",
      model: selectedModel,
      agentId: activeAgent?.id,
      titleSeed
    });
    setConversations((current) => [conversation, ...current].slice(0, 80));
    setActiveConversationId(conversation.id);
    return conversation;
  }

  function ensureConversationForAgent(agent: ChatAgent, titleSeed: string): ChatConversation {
    const existingConversation = conversations
      .filter((conversation) => conversation.agentId === agent.id)
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];

    if (existingConversation) {
      setActiveConversationId(existingConversation.id);
      return existingConversation;
    }

    const conversation = createChatConversation({
      providerConnectionId: agent.providerConnectionId,
      providerId: agent.providerId,
      providerLabel: agent.providerLabel,
      model: agent.model,
      agentId: agent.id,
      titleSeed
    });
    setConversations((current) => [conversation, ...current].slice(0, 80));
    setActiveConversationId(conversation.id);
    return conversation;
  }

  async function prepareWorkspaceForAgent(agent: ChatAgent): Promise<AgentWorkspaceInfo | null> {
    if (!selectedProjectId) {
      // No project selected — chat can still run; the runtime falls back to cwd.
      setAgentWorkspaceInfo(null);
      setAgentWorkspaceError("");
      return null;
    }

    setIsPreparingWorkspace(true);
    setAgentWorkspaceError("");
    try {
      const info = await api.prepareAgentWorkspace(agentWorkspaceRequest(agent, selectedProjectId));
      setAgentWorkspaceInfo(info);
      return info;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not prepare the agent workspace.";
      setAgentWorkspaceInfo(null);
      // A stale or missing project should not block the chat — degrade to a
      // project-less run so the user can still talk to the agent.
      if (/not found/i.test(message)) {
        setAgentWorkspaceError("");
        return null;
      }
      setAgentWorkspaceError(message);
      return null;
    } finally {
      setIsPreparingWorkspace(false);
    }
  }

  async function openActiveAgentInVSCode() {
    if (!activeAgent || !selectedProjectId || isOpeningVSCode) {
      return;
    }

    setIsOpeningVSCode(true);
    setAgentWorkspaceError("");
    try {
      const info = await api.openAgentWorkspaceInVSCode(agentWorkspaceRequest(activeAgent, selectedProjectId));
      setAgentWorkspaceInfo(info);
    } catch (error) {
      setAgentWorkspaceError(error instanceof Error ? error.message : "Could not open VS Code for this agent.");
    } finally {
      setIsOpeningVSCode(false);
    }
  }

  async function runPromptForAgent(agent: ChatAgent, promptText: string): Promise<void> {
    const trimmed = promptText.trim();
    const runProvider = providers.find((provider) => provider.id === agent.providerConnectionId);
    const runSupportsDirectChat = runProvider?.capabilities.some((capability) => capability.supportsDirectChat) ?? false;
    if (!trimmed || !runProvider || !runSupportsDirectChat) {
      return;
    }

    const workspace = await prepareWorkspaceForAgent(agent);
    if (selectedProjectId && !workspace) {
      // A project is selected but workspace prep failed — abort.
      return;
    }

    const conversation = ensureConversationForAgent(agent, trimmed);
    const conversationId = conversation.id;
    const history = recentChatHistory(conversation.messages);
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      providerLabel: agent.providerLabel,
      model: agent.model,
      content: trimmed
    };

    updateConversationMessages(conversationId, (current) => [...current, userMessage]);
    await api
      .streamChat(
        {
          providerConnectionId: agent.providerConnectionId,
          prompt: buildAgentRunPrompt(agent, trimmed),
          model: agent.model,
          projectId: selectedProjectId,
          ...(workspace ? { workspaceRoot: workspace.workspaceRoot } : {}),
          messages: history
        },
        (chunk) => {
          updateConversationMessages(conversationId, (current) => applyProviderChunk(current, chunk, agent.providerLabel, agent.model));
        }
      )
      .catch((error) => {
        updateConversationMessages(conversationId, (current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "system",
            providerLabel: agent.providerLabel,
            model: agent.model,
            content: error instanceof Error ? error.message : "Agent request failed."
          }
        ]);
      });
  }

  async function maybeRunManagerAgentTool(
    output: string,
    managerConversationId: string,
    managerProviderLabel: string,
    managerModel: string
  ): Promise<void> {
    if (!activeAgent || !canUseAgentStartTool(activeAgent)) {
      return;
    }

    const request = parseAgentToolRequest(output);
    if (!request) {
      return;
    }

    updateConversationMessages(managerConversationId, (current) => current.map(stripAgentToolBlocksFromMessage));
    const presetId = normalizeAgentPresetId(request.agentType);
    if (!presetId) {
      updateConversationMessages(managerConversationId, (current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "system",
          providerLabel: managerProviderLabel,
          model: managerModel,
          content: `Manager tried to start an unknown agent type: ${request.agentType}.`
        }
      ]);
      return;
    }

    const targetAgent = allAgents.find((agent) => agent.id === builtInAgentId(presetId, request.variant ?? "normal"));
    if (!targetAgent) {
      updateConversationMessages(managerConversationId, (current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "system",
          providerLabel: managerProviderLabel,
          model: managerModel,
          content: "Manager could not start the requested agent because no direct-chat provider is available."
        }
      ]);
      return;
    }

    const startPrompt = request.prompt.trim();
    if (!startPrompt) {
      updateConversationMessages(managerConversationId, (current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "system",
          providerLabel: managerProviderLabel,
          model: managerModel,
          content: "Manager requested the agent tool, but did not include a prompt for the agent."
        }
      ]);
      return;
    }

    updateConversationMessages(managerConversationId, (current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "system",
        providerLabel: managerProviderLabel,
        model: managerModel,
        content: `Manager started ${targetAgent.name} and passed it a prompt.`
      }
    ]);
    setActiveAgentId(targetAgent.id);
    setSelectedProviderId(targetAgent.providerConnectionId);
    setModel(targetAgent.model);
    setIsAgentWorkspaceOpen(true);
    await runPromptForAgent(targetAgent, startPrompt);
  }

  function createAgentProfile() {
    const provider = providers.find((candidate) => candidate.id === agentProviderId);
    const name = agentName.trim();
    const instructions = agentInstructions.trim();
    const selectedAgentModel = agentModel || agentModelOptions[0] || "";

    if (!provider || !name || !selectedAgentModel) {
      setAgentCreateError("Give the agent a name, provider, and model.");
      return;
    }

    const sourceConversation = conversations.find((conversation) => conversation.id === agentImportConversationId);
    setAgentCreateError("");
    setIsCreatingAgentWithImport(Boolean(sourceConversation));

    const finish = (importedContext?: string) => {
      const now = new Date().toISOString();
      const agent: ChatAgent = {
        id: crypto.randomUUID(),
        type: "agent",
        name,
        providerConnectionId: provider.id,
        providerId: provider.providerId,
        providerLabel: provider.accountLabel,
        model: selectedAgentModel,
        instructions,
        variant: "normal",
        source: "custom",
        deletable: true,
        ...(importedContext ? { importedContext } : {}),
        createdAt: now,
        updatedAt: now
      };
      setAgents((current) => [agent, ...current].slice(0, 40));
      setActiveAgentId(agent.id);
      setSelectedProviderId(provider.id);
      setModel(selectedAgentModel);
      setIsAgentWorkspaceOpen(true);
      setAgentOverviewError("");
      setAgentName("");
      setAgentInstructions("");
      setAgentImportConversationId("");
      setIsCreatingAgent(false);
    };

    if (!sourceConversation) {
      finish();
      return;
    }

    const sourceProvider =
      providers.find((candidate) => candidate.id === sourceConversation.providerConnectionId) ??
      providers.find((candidate) => candidate.providerId === sourceConversation.providerId);
    const sourceCanSummarize = sourceProvider?.capabilities.some((capability) => capability.supportsDirectChat) ?? false;

    if (!sourceProvider || !sourceCanSummarize) {
      finish(buildLocalImportedAgentContext(sourceConversation));
      setIsCreatingAgentWithImport(false);
      return;
    }

    void api
      .streamChat(
        {
          providerConnectionId: sourceProvider.id,
          prompt: buildAgentContextSummaryPrompt(sourceConversation, name, instructions),
          model: sourceConversation.model,
          projectId: selectedProjectId,
          messages: recentChatHistory(sourceConversation.messages)
        },
        () => {}
      )
      .then((response) => finish(response.output.trim() || buildLocalImportedAgentContext(sourceConversation)))
      .catch((error) => {
        setAgentCreateError(error instanceof Error ? error.message : "Could not import the previous chat into the agent.");
      })
      .finally(() => setIsCreatingAgentWithImport(false));
  }

  function sendPrompt() {
    const trimmed = prompt.trim();
    if (!trimmed || isStreaming) {
      return;
    }

    const runProviderId = activeAgent?.providerConnectionId ?? selectedProviderId;
    const runProvider = providers.find((provider) => provider.id === runProviderId);
    const runSupportsDirectChat = runProvider?.capabilities.some((capability) => capability.supportsDirectChat) ?? false;
    if (!runProviderId || !runProvider || !runSupportsDirectChat) {
      return;
    }

    setIsStreaming(true);
    void (async () => {
      const workspace = activeAgent ? await prepareWorkspaceForAgent(activeAgent) : null;
      if (activeAgent && selectedProjectId && !workspace) {
        // A project is selected but workspace prep failed — surface the error and stop.
        return;
      }

      const selectedModel = activeAgent?.model || model || modelOptions[0] || "";
      const conversation = ensureTargetConversation(trimmed);
      const history = recentChatHistory(conversation.messages);
      const providerLabel = runProvider.accountLabel;
      const conversationId = conversation.id;
      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        providerLabel,
        model: selectedModel,
        content: trimmed
      };
      const promptForModel = activeAgent ? buildAgentRunPrompt(activeAgent, trimmed) : trimmed;

      updateConversationMessages(conversationId, (current) => [...current, userMessage]);
      setPrompt("");
      try {
        const response = await api.streamChat(
          {
            providerConnectionId: runProviderId,
            prompt: promptForModel,
            ...(selectedModel ? { model: selectedModel } : {}),
            projectId: selectedProjectId,
            ...(workspace ? { workspaceRoot: workspace.workspaceRoot } : {}),
            messages: history
          },
          (chunk) => {
            updateConversationMessages(conversationId, (current) => applyProviderChunk(current, chunk, providerLabel, selectedModel));
          }
        );
        await maybeRunManagerAgentTool(response.output, conversationId, providerLabel, selectedModel);
      } catch (error) {
        updateConversationMessages(conversationId, (current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "system",
            content: error instanceof Error ? error.message : "Chat request failed."
          }
        ]);
      }
    })().finally(() => setIsStreaming(false));
  }

  function approveCommand(message: ChatMessage) {
    const conversationId = activeConversation?.id;
    if (!conversationId || !message.approvalCommand || message.approvalStatus !== "pending" || isStreaming) {
      return;
    }

    const providerLabel = selectedProvider?.accountLabel;
    const selectedModel = model || activeConversation?.model || "";
    updateConversationMessages(conversationId, (current) =>
      current.map((candidate) => (candidate.id === message.id ? { ...candidate, approvalStatus: "approved" } : candidate))
    );
    setIsStreaming(true);
    void (async () => {
      const workspace = activeAgent ? await prepareWorkspaceForAgent(activeAgent) : null;
      if (activeAgent && selectedProjectId && !workspace) {
        return;
      }

      try {
        await api.streamExecuteChatCommand(
          {
            providerConnectionId: selectedProviderId,
            command: message.approvalCommand ?? "",
            ...(selectedModel ? { model: selectedModel } : {}),
            projectId: selectedProjectId,
            ...(workspace ? { workspaceRoot: workspace.workspaceRoot } : {}),
            messages: recentChatHistory(messages)
          },
          (chunk) => {
            updateConversationMessages(conversationId, (current) => applyProviderChunk(current, chunk, providerLabel, selectedModel));
          }
        );
      } catch (error) {
        updateConversationMessages(conversationId, (current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "system",
            content: error instanceof Error ? error.message : "Approved command failed."
          }
        ]);
      }
    })().finally(() => setIsStreaming(false));
  }

  function denyCommand(message: ChatMessage) {
    const conversationId = activeConversation?.id;
    if (!conversationId || message.approvalStatus !== "pending") {
      return;
    }

    updateConversationMessages(conversationId, (current) => [
      ...current.map((candidate) => (candidate.id === message.id ? { ...candidate, approvalStatus: "denied" as const } : candidate)),
      {
        id: crypto.randomUUID(),
        role: "system",
        content: `Denied command: ${message.approvalCommand ?? "unknown command"}`
      }
    ]);
  }

  function importConversationHandoff() {
    const sourceConversation = conversations.find((conversation) => conversation.id === selectedImportConversationId);
    if (!sourceConversation || !selectedProviderId || !selectedProvider || !supportsDirectChat || isStreaming) {
      return;
    }

    const sourceProvider =
      providers.find((provider) => provider.id === sourceConversation.providerConnectionId) ??
      providers.find((provider) => provider.providerId === sourceConversation.providerId);
    const sourceSupportsDirectChat = sourceProvider?.capabilities.some((capability) => capability.supportsDirectChat) ?? false;
    const targetConversation = ensureTargetConversation(`Import from ${sourceConversation.title}`);
    const targetConversationId = targetConversation.id;
    const targetModel = model || targetConversation.model || modelOptions[0] || "";
    const targetProviderLabel = selectedProvider.accountLabel;

    if (!sourceProvider || !sourceSupportsDirectChat) {
      updateConversationMessages(targetConversationId, (current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "system",
          providerLabel: targetProviderLabel,
          model: targetModel,
          content: `${sourceConversation.providerLabel} cannot produce a live handoff because direct chat is unavailable for that provider.`
        }
      ]);
      return;
    }

    updateConversationMessages(targetConversationId, (current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "system",
        providerLabel: targetProviderLabel,
        model: targetModel,
        content: `Importing context from ${sourceConversation.providerLabel} (${sourceConversation.model}) into ${targetProviderLabel} (${targetModel}).`
      }
    ]);
    setIsStreaming(true);

    void api
      .streamChat(
        {
          providerConnectionId: sourceProvider.id,
          prompt: buildHandoffSummaryPrompt(sourceConversation),
          model: sourceConversation.model,
          projectId: selectedProjectId,
          messages: recentChatHistory(sourceConversation.messages)
        },
        () => {}
      )
      .then(async (summaryResponse) => {
        const summary = summaryResponse.output.trim();
        if (!summary) {
          throw new Error("The source model did not return a handoff summary.");
        }
        const workspace = activeAgent ? await prepareWorkspaceForAgent(activeAgent) : null;
        if (activeAgent && selectedProjectId && !workspace) {
          throw new Error("Could not prepare the agent workspace for the imported chat.");
        }

        const receivePrompt = buildHandoffReceivePrompt(sourceConversation, summary);
        updateConversationMessages(targetConversationId, (current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "system",
            providerLabel: sourceConversation.providerLabel,
            model: sourceConversation.model,
            content: `Handoff summary from ${sourceConversation.providerLabel}:\n\n${summary}`
          },
          {
            id: crypto.randomUUID(),
            role: "user",
            providerLabel: targetProviderLabel,
            model: targetModel,
            content: receivePrompt
          }
        ]);

        return api.streamChat(
          {
            providerConnectionId: selectedProviderId,
            prompt: receivePrompt,
            ...(targetModel ? { model: targetModel } : {}),
            projectId: selectedProjectId,
            ...(workspace ? { workspaceRoot: workspace.workspaceRoot } : {}),
            messages: recentChatHistory(targetConversation.messages)
          },
          (chunk) => {
            updateConversationMessages(targetConversationId, (current) => applyProviderChunk(current, chunk, targetProviderLabel, targetModel));
          }
        );
      })
      .catch((error) => {
        updateConversationMessages(targetConversationId, (current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "system",
            providerLabel: targetProviderLabel,
            model: targetModel,
            content: error instanceof Error ? error.message : "Conversation import failed."
          }
        ]);
      })
      .finally(() => setIsStreaming(false));
  }

  const eventMessages = messages.filter((message) => !isTerminalMessage(message));
  const terminalMessages = messages.filter(isTerminalMessage);
  const renderMessage = (message: ChatMessage) => (
    <article className={`chat-message chat-message-${message.role}`} key={message.id}>
      <div className="chat-message-meta">
        <strong>{chatMessageLabel(message)}</strong>
        {message.model ? <span>{message.model}</span> : null}
      </div>
      {isPreformattedMessage(message) ? (
        <pre className="chat-command-block">{message.content}</pre>
      ) : message.role === "approval" ? (
        <div className="chat-approval-card">
          <p>{message.content}</p>
          {message.approvalReason ? <p className="chat-approval-reason">{message.approvalReason}</p> : null}
          <pre className="chat-command-block">$ {message.approvalCommand}</pre>
          <div className="chat-approval-actions">
            <button type="button" onClick={() => approveCommand(message)} disabled={message.approvalStatus !== "pending" || isStreaming}>
              Approve
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => denyCommand(message)}
              disabled={message.approvalStatus !== "pending" || isStreaming}
            >
              Deny
            </button>
            <span>{message.approvalStatus}</span>
          </div>
        </div>
      ) : (
        <p>{message.content}</p>
      )}
    </article>
  );

  if (isCreatingAgent) {
    const createProviderOptions = directChatProviders.length > 0 ? directChatProviders : providers;

    return (
      <section className="agents-page">
        <header className="workspace-header">
          <div>
            <span className="eyebrow">Agent Builder</span>
            <h1>Create Agent</h1>
          </div>
          <button type="button" className="secondary-button" onClick={closeCreateAgent} disabled={isCreatingAgentWithImport}>
            Back
          </button>
        </header>

        <section className="agent-create-panel">
          <div className="agent-create-copy">
            <span className="eyebrow">Type: Agent</span>
            <h2>Define how this agent should act</h2>
            <p>
              Create one saved agent profile with optional role instructions, a provider/model, and optional imported context from
              a previous chat. Back returns to the Agents overview; it does not delete existing agents.
            </p>
          </div>

          <form
            className="agent-create-form"
            onSubmit={(event) => {
              event.preventDefault();
              createAgentProfile();
            }}
          >
            <label>
              Agent name
              <input value={agentName} onChange={(event) => setAgentName(event.target.value)} placeholder="Frontend reviewer" />
            </label>
            <label>
              Agent type
              <input value="Agent" disabled />
            </label>
            <label>
              Provider
              <select
                value={agentProviderId}
                onChange={(event) => {
                  setAgentProviderId(event.target.value);
                  setAgentModel("");
                }}
              >
                {createProviderOptions.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.accountLabel} ({provider.authHealth})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Model
              <select value={agentModel} onChange={(event) => setAgentModel(event.target.value)} disabled={!agentModelOptions.length}>
                {agentModelOptions.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {candidate}
                  </option>
                ))}
              </select>
            </label>
            <label className="agent-create-wide">
              Role and behavior
              <textarea
                value={agentInstructions}
                onChange={(event) => setAgentInstructions(event.target.value)}
                rows={8}
                placeholder="Optional. Describe the role, tone, constraints, tools, review style, and how this agent should make decisions."
              />
            </label>
            <label className="agent-create-wide">
              Import previous chat context
              <select
                value={agentImportConversationId}
                onChange={(event) => setAgentImportConversationId(event.target.value)}
                disabled={!importableConversations.length || isCreatingAgentWithImport}
              >
                <option value="">No imported context</option>
                {importableConversations.map((conversation) => (
                  <option key={conversation.id} value={conversation.id}>
                    {formatConversationOption(conversation, true)}
                  </option>
                ))}
              </select>
              <span className="field-note">
                If selected, the source model is asked to summarize the useful context for this new agent.
              </span>
            </label>
            {agentCreateError ? <p className="form-error">{agentCreateError}</p> : null}
            <div className="agent-create-actions">
              <button type="submit" disabled={isCreatingAgentWithImport}>
                {isCreatingAgentWithImport ? "Creating..." : "Create agent"}
              </button>
              <button type="button" className="secondary-button" onClick={closeCreateAgent} disabled={isCreatingAgentWithImport}>
                Back
              </button>
            </div>
          </form>
        </section>
      </section>
    );
  }

  if (!isAgentWorkspaceOpen || !activeAgent) {
    return (
      <section className="agents-page">
        <header className="workspace-header">
          <div>
            <span className="eyebrow">Agents</span>
            <h1>Choose or create an agent</h1>
          </div>
          <button type="button" onClick={openCreateAgent}>
            + Create agent
          </button>
        </header>

        <section className="agent-overview-panel">
          <div className="agent-overview-copy">
            <span className="eyebrow">Fast start</span>
            <h2>Built-in agents</h2>
            <p>
              Built-in agents are always available and cannot be deleted. Choose Normal for doing the work, or Reviewer for
              checking another model's work.
            </p>
          </div>
          <div className="agent-preset-grid">
            {[quickAgentPreset, ...agentPresets].map((preset) => (
              <article className={`agent-preset-card${preset.id === "quick" ? " agent-preset-card-primary" : ""}`} key={preset.id}>
                <div>
                  <strong>{preset.name}</strong>
                  <span>{preset.description}</span>
                </div>
                <div className="agent-preset-actions">
                  <button type="button" onClick={() => openBuiltInAgent(preset.id, "normal")}>
                    Normal
                  </button>
                  {preset.id === "quick" ? null : (
                    <button type="button" className="secondary-button" onClick={() => openBuiltInAgent(preset.id, "reviewer")}>
                      Reviewer
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
          {agentOverviewError ? <p className="form-error">{agentOverviewError}</p> : null}
        </section>

        <section className="agent-overview-panel">
          <div className="agent-overview-copy">
            <span className="eyebrow">Saved setups</span>
            <h2>Your custom agents</h2>
            <p>Custom agents persist from run to run. Open one to see its provider, model, conversation import, chat, and terminal.</p>
          </div>
          {agents.length === 0 ? (
            <div className="agent-empty-card">
              <span className="eyebrow">No custom agents yet</span>
              <p>Use + Create agent when the built-in roles are not specific enough.</p>
            </div>
          ) : (
            <div className="agent-setup-grid">
              {agents.map((agent) => (
                <article className="agent-setup-card" key={agent.id}>
                  <button type="button" className="agent-setup-open" onClick={() => selectActiveAgent(agent.id)}>
                    <strong>{agent.name}</strong>
                    <span>{agent.providerLabel} - {agent.model}</span>
                    <small>{agent.instructions ? agent.instructions : "Plain agent with no role instructions."}</small>
                  </button>
                  {isDeletableAgent(agent) ? (
                    <button type="button" className="secondary-button" onClick={() => deleteAgent(agent.id)} disabled={isStreaming}>
                      Delete
                    </button>
                  ) : null}
                </article>
              ))}
            </div>
          )}
        </section>
      </section>
    );
  }

  return (
    <section className="agents-page">
      <header className="workspace-header">
        <div>
          <span className="eyebrow">Agent Workspace</span>
          <h1>{activeAgent.name}</h1>
        </div>
        <div className="agent-workspace-actions">
          <button type="button" className="secondary-button" onClick={() => setIsAgentWorkspaceOpen(false)} disabled={isStreaming}>
            Back
          </button>
          <button
            type="button"
            onClick={openActiveAgentInVSCode}
            disabled={!selectedProjectId || isOpeningVSCode || isPreparingWorkspace}
          >
            {isOpeningVSCode ? "Opening..." : "Open VS Code"}
          </button>
          {isDeletableAgent(activeAgent) ? (
            <button type="button" className="secondary-button" onClick={() => deleteAgent(activeAgent.id)} disabled={isStreaming}>
              Delete
            </button>
          ) : null}
        </div>
      </header>

      <section className="agent-workspace-controls">
        <div className="agent-workspace-summary">
          <span className="eyebrow">Type: Agent</span>
          <strong>{activeAgent.name}</strong>
          <p>{activeAgent.instructions || "Plain agent with no role instructions."}</p>
          <p className="agent-branch-note">
            {isPreparingWorkspace
              ? "Preparing workspace..."
              : agentWorkspaceInfo?.reviewer
                ? "Reviewer mode: no agent branch is created."
                : agentWorkspaceInfo?.branchName
                  ? `Branch: ${agentWorkspaceInfo.branchName}`
                  : "Normal agents create their own Git branch before running."}
          </p>
          {agentWorkspaceInfo ? <p className="agent-workspace-path">{agentWorkspaceInfo.workspaceRoot}</p> : null}
          {agentWorkspaceError ? <p className="form-error">{agentWorkspaceError}</p> : null}
        </div>
        <div className="chat-controls">
          <label>
            Project root
            <select
              value={selectedProjectId ?? ""}
              onChange={(event) => setSelectedProjectId(event.target.value || null)}
              disabled={isStreaming || isPreparingWorkspace}
            >
              <option value="">{projects.length === 0 ? "No projects" : "Without project (chat only)"}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Provider
            <select
              value={selectedProviderId}
              onChange={(event) => updateActiveAgentProvider(event.target.value)}
              disabled={isStreaming}
            >
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.accountLabel} ({provider.authHealth})
                </option>
              ))}
            </select>
          </label>
          <label>
            Model
            <select
              value={model}
              onChange={(event) => updateActiveAgentModel(event.target.value)}
              disabled={!modelOptions.length || isStreaming}
            >
              {modelOptions.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </select>
            {models.isError ? <span className="field-note">Using fallback model list because runtime model discovery failed.</span> : null}
          </label>
          <label>
            Conversation
            <select value={activeConversation?.id ?? ""} onChange={(event) => selectConversation(event.target.value)}>
              <option value="">New chat</option>
              {providerConversations.map((conversation) => (
                <option key={conversation.id} value={conversation.id}>
                  {formatConversationOption(conversation)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="secondary-button chat-new-button" onClick={startNewConversation} disabled={isStreaming}>
            New chat
          </button>
          <label>
            Import from
            <select
              value={selectedImportConversationId}
              onChange={(event) => setSelectedImportConversationId(event.target.value)}
              disabled={!importableConversations.length || isStreaming}
            >
              {importableConversations.length === 0 ? <option value="">No previous chats</option> : null}
              {importableConversations.map((conversation) => (
                <option key={conversation.id} value={conversation.id}>
                  {formatConversationOption(conversation, true)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary-button chat-import-button"
            onClick={importConversationHandoff}
            disabled={!selectedImportConversationId || !selectedProviderId || !supportsDirectChat || isStreaming}
          >
            Import
          </button>
        </div>
      </section>

      <div className="chat-shell">
        <div className="chat-workbench">
          <section className="chat-pane chat-events-pane" aria-label="Model conversation and events">
            <header className="chat-pane-header">
              <div>
                <span className="eyebrow">{selectedProvider?.accountLabel ?? "Model"} Events</span>
                <h2>Conversation</h2>
              </div>
              <span>{eventMessages.length} items</span>
            </header>
            <div className="chat-transcript" aria-live="polite">
              {!supportsDirectChat && selectedProvider ? (
                <div className="chat-provider-warning">
                  {selectedProvider.accountLabel} is connected for planning or review, but direct chat is not implemented for this provider yet.
                </div>
              ) : null}
              {messages.length === 0 ? (
                <div className="chat-empty">
                  <span className="eyebrow">No messages</span>
                  <p>Send a prompt to start this agent conversation.</p>
                </div>
              ) : null}
              {eventMessages.map(renderMessage)}
              {isStreaming ? (
                <article className="chat-message chat-message-system">
                  <div className="chat-message-meta">
                    <strong>{selectedProvider?.accountLabel ?? "Provider"}</strong>
                  </div>
                  <p>Streaming model events...</p>
                </article>
              ) : null}
            </div>
          </section>

          <section className="chat-pane chat-terminal-pane" aria-label="Terminal commands and output">
            <header className="chat-pane-header">
              <div>
                <span className="eyebrow">Terminal</span>
                <h2>Commands & Output</h2>
              </div>
              <span>{terminalMessages.length} items</span>
            </header>
            <div className="chat-transcript chat-terminal-transcript" aria-live="polite">
              {terminalMessages.length === 0 ? (
                <div className="chat-empty">
                  <span className="eyebrow">Idle</span>
                  <p>Commands, live stdout, stderr, and file changes will appear here.</p>
                </div>
              ) : null}
              {terminalMessages.map(renderMessage)}
              {isStreaming ? (
                <article className="chat-message chat-message-process_output">
                  <div className="chat-message-meta">
                    <strong>terminal</strong>
                  </div>
                  <pre className="chat-command-block">Waiting for command output...</pre>
                </article>
              ) : null}
            </div>
          </section>
        </div>

        <form
          className="chat-composer"
          onSubmit={(event) => {
            event.preventDefault();
            sendPrompt();
          }}
        >
          <textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            rows={4}
            placeholder={`Write a message to ${activeAgent.name}`}
          />
          <button type="submit" disabled={!prompt.trim() || !selectedProviderId || !supportsDirectChat || isStreaming}>
            Send
          </button>
        </form>
      </div>
    </section>
  );
}

function applyProviderChunk(current: ChatMessage[], chunk: ProviderRunChunk, providerLabel?: string, model?: string): ChatMessage[] {
  const sourceItemId = stringData(chunk, "itemId");

  if (chunk.type === "command") {
    return upsertStreamMessage(current, sourceItemId, "command", {
      id: crypto.randomUUID(),
      role: "command",
      sourceItemId,
      providerLabel,
      model,
      content: formatCommandChunk(chunk)
    });
  }

  if (chunk.type === "process_output") {
    const stream = stringData(chunk, "stream") ?? "output";
    return upsertStreamMessage(current, `${sourceItemId ?? stringData(chunk, "source") ?? "process"}:${stream}`, "process_output", {
      id: crypto.randomUUID(),
      role: "process_output",
      sourceItemId: `${sourceItemId ?? stringData(chunk, "source") ?? "process"}:${stream}`,
      stream,
      providerLabel,
      model,
      content: chunk.content ?? ""
    });
  }

  if (chunk.type === "file_change") {
    return upsertStreamMessage(current, sourceItemId, "file_change", {
      id: crypto.randomUUID(),
      role: "file_change",
      sourceItemId,
      providerLabel,
      model,
      content: formatFileChangeChunk(chunk)
    });
  }

  if (chunk.type === "approval_request") {
    const withoutRawApprovalText = current.filter(
      (message) => !(message.role === "model" && /APPROVAL_REQUIRED/i.test(message.content))
    );
    return [
      ...withoutRawApprovalText,
      {
        id: crypto.randomUUID(),
        role: "approval",
        providerLabel,
        model,
        content: chunk.content ?? "Human approval is required before running this command.",
        approvalCommand: stringData(chunk, "command"),
        approvalReason: stringData(chunk, "reason"),
        approvalStatus: "pending"
      }
    ];
  }

  if (chunk.type === "text" && chunk.content) {
    return [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "model",
        providerLabel,
        model,
        content: chunk.content
      }
    ];
  }

  if (chunk.type === "reasoning" && chunk.content) {
    return [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "reasoning",
        providerLabel,
        model,
        content: chunk.content
      }
    ];
  }

  if (chunk.type === "provider_event") {
    return [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "provider_event",
        providerLabel,
        model,
        content: formatProviderEventChunk(chunk)
      }
    ];
  }

  if (chunk.type === "started" || chunk.type === "completed" || chunk.type === "error") {
    return [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "system",
        providerLabel,
        model,
        content: chunk.content ?? chunk.type
      }
    ];
  }

  return current;
}

function upsertStreamMessage(
  current: ChatMessage[],
  sourceItemId: string | undefined,
  role: ChatMessage["role"],
  nextMessage: ChatMessage
): ChatMessage[] {
  if (!sourceItemId) {
    return [...current, nextMessage];
  }

  const existingIndex = current.findIndex((message) => message.role === role && message.sourceItemId === sourceItemId);
  if (existingIndex === -1) {
    return [...current, nextMessage];
  }

  return current.map((message, index) => {
    if (index !== existingIndex) {
      return message;
    }

    if (role === "process_output") {
      return {
        ...message,
        content: `${message.content}${nextMessage.content}`
      };
    }

    return {
      ...message,
      ...nextMessage,
      id: message.id
    };
  });
}

function formatCommandChunk(chunk: ProviderRunChunk): string {
  const command = stringData(chunk, "command") ?? chunk.content ?? "(command unavailable)";
  const output = stringData(chunk, "output")?.trimEnd();
  const status = stringData(chunk, "status") ?? "completed";
  const exitCode = numberData(chunk, "exitCode");
  const statusLine = exitCode === undefined ? `[${status}]` : `[${status}, exit ${exitCode}]`;

  return [`$ ${command}`, output, statusLine].filter((part): part is string => Boolean(part)).join("\n\n");
}

function formatFileChangeChunk(chunk: ProviderRunChunk): string {
  const status = stringData(chunk, "status") ?? "completed";
  return [`File changes [${status}]`, chunk.content].filter((part): part is string => Boolean(part)).join("\n\n");
}

function formatProviderEventChunk(chunk: ProviderRunChunk): string {
  return chunk.content ?? "Provider event";
}

function stringData(chunk: ProviderRunChunk, key: string): string | undefined {
  const value = chunk.data?.[key];
  return typeof value === "string" ? value : undefined;
}

function numberData(chunk: ProviderRunChunk, key: string): number | undefined {
  const value = chunk.data?.[key];
  return typeof value === "number" ? value : undefined;
}

function isChatHistoryMessage(message: ChatMessage): message is ChatMessage & { role: "user" | "model" | "system" } {
  return message.role === "user" || message.role === "model" || message.role === "system";
}

function isTerminalMessage(message: ChatMessage): boolean {
  return message.role === "command" || message.role === "process_output" || message.role === "file_change";
}

function uniqueModelOptions(models: string[]): string[] {
  return [...new Set(models.map((candidate) => candidate.trim()).filter(Boolean))];
}

function pickPreferredAgentProvider(providers: ProviderConnection[]): ProviderConnection | undefined {
  return (
    providers.find(
      (provider) =>
        provider.providerId === "codex" &&
        provider.authHealth === "healthy" &&
        provider.capabilities.some((capability) => capability.supportsDirectChat)
    ) ??
    providers.find((provider) => provider.providerId === "codex" && provider.capabilities.some((capability) => capability.supportsDirectChat)) ??
    providers.find((provider) => provider.capabilities.some((capability) => capability.supportsDirectChat))
  );
}

function defaultModelForProvider(providerId: ProviderId): string {
  if (providerId === "codex") {
    return defaultCodexModel;
  }

  return fallbackChatModels[providerId][0] ?? defaultCodexModel;
}

function buildBuiltInAgents(providers: ProviderConnection[]): ChatAgent[] {
  const provider = pickPreferredAgentProvider(providers);
  if (!provider) {
    return [];
  }

  return [
    buildBuiltInAgent(quickAgentPreset, "normal", provider),
    ...agentPresets.flatMap((preset) => [buildBuiltInAgent(preset, "normal", provider), buildBuiltInAgent(preset, "reviewer", provider)])
  ];
}

function buildBuiltInAgent(preset: AgentPreset, variant: "normal" | "reviewer", provider: ProviderConnection): ChatAgent {
  const now = "preset";
  const reviewerSuffix = variant === "reviewer" ? " Reviewer" : "";
  return {
    id: builtInAgentId(preset.id, variant),
    type: "agent",
    name: `${preset.name}${reviewerSuffix}`,
    providerConnectionId: provider.id,
    providerId: provider.providerId,
    providerLabel: provider.accountLabel,
    model: defaultModelForProvider(provider.providerId),
    instructions: variant === "reviewer" ? preset.reviewerInstructions : preset.instructions,
    presetId: preset.id,
    variant,
    source: "preset",
    deletable: false,
    createdAt: now,
    updatedAt: now
  };
}

function agentWorkspaceRequest(agent: ChatAgent, projectId: string) {
  return {
    projectId,
    agentId: agent.id,
    agentName: agent.name,
    variant: agent.variant ?? "normal"
  };
}

function builtInAgentId(presetId: string, variant: "normal" | "reviewer"): string {
  return `preset:${presetId}:${variant}`;
}

function isDeletableAgent(agent: ChatAgent): boolean {
  return agent.deletable !== false && agent.source !== "preset";
}

function canUseAgentStartTool(agent: ChatAgent): boolean {
  return agent.presetId === "manager" && agent.variant !== "reviewer" && (agent.providerId === "codex" || agent.providerId === "claude");
}

function buildManagerAgentToolInstructions(): string {
  const agentTypes = [`${quickAgentPreset.id}: ${quickAgentPreset.name} (normal only)`, ...agentPresets.map((preset) => `${preset.id}: ${preset.name}`)].join(
    "\n"
  );
  return [
    "",
    "Manager-only tool available: start another built-in agent.",
    "Use this tool only when a specialist should continue the work now. If the user has not given enough information, ask a normal question instead.",
    "Available agentType values:",
    agentTypes,
    "",
    "To use the tool, include exactly one fenced block in your answer:",
    "```agent-tool",
    '{"action":"start_agent","agentType":"frontend","variant":"normal","prompt":"Give the specialist a complete, self-contained prompt."}',
    "```",
    'variant must be "normal" or "reviewer". Reviewer agents are for checking another model\'s work. Quick Agent only supports "normal".'
  ].join("\n");
}

function parseAgentToolRequest(output: string): AgentToolRequest | null {
  const fencedMatch = output.match(/```agent[-_]tool\s*([\s\S]*?)```/i);
  const jsonSource = fencedMatch?.[1]?.trim();
  if (!jsonSource) {
    return null;
  }

  try {
    const parsed = JSON.parse(jsonSource) as Partial<AgentToolRequest>;
    if (parsed.action !== "start_agent" || typeof parsed.agentType !== "string" || typeof parsed.prompt !== "string") {
      return null;
    }
    const presetId = normalizeAgentPresetId(parsed.agentType);
    const variant = parsed.variant === "reviewer" && presetId !== "quick" ? "reviewer" : "normal";

    return {
      action: "start_agent",
      agentType: parsed.agentType,
      variant,
      prompt: parsed.prompt
    };
  } catch {
    return null;
  }
}

function normalizeAgentPresetId(agentType: string): string | null {
  const normalized = agentType.toLowerCase().replace(/[^a-z0-9]/g, "");
  const aliases: Record<string, string> = {
    quick: "quick",
    quickagent: "quick",
    manager: "manager",
    architect: "architect",
    arkitekt: "architect",
    architecture: "architect",
    frontend: "frontend",
    frontdeveloper: "frontend",
    frontenddeveloper: "frontend",
    backend: "backend",
    backdeveloper: "backend",
    backenddeveloper: "backend",
    security: "security",
    securityexpert: "security",
    sercurityexpert: "security",
    uxdesigner: "ux-designer",
    designer: "ux-designer",
    uxexpert: "ux-expert",
    datascientist: "data-scientist",
    data: "data-scientist",
    configuration: "configuration-installer",
    installer: "configuration-installer",
    configurationinstaller: "configuration-installer",
    configurationinstallerexpert: "configuration-installer"
  };

  return aliases[normalized] ?? null;
}

function stripAgentToolBlocksFromMessage(message: ChatMessage): ChatMessage {
  if (message.role !== "model") {
    return message;
  }

  const stripped = message.content.replace(/```agent[-_]tool\s*[\s\S]*?```/gi, "").trim();
  return {
    ...message,
    content: stripped || "Manager requested another agent to continue the work."
  };
}

function buildHandoffSummaryPrompt(conversation: ChatConversation): string {
  return [
    "Prepare a handoff summary for another AI model that will continue this conversation.",
    "Focus only on context that is useful for continuing the work.",
    "Include: user goal, decisions made, current state, important constraints, files/commands mentioned, unresolved questions, and recommended next steps.",
    "Do not include irrelevant chatter. Do not invent missing facts.",
    "",
    `Source provider: ${conversation.providerLabel}`,
    `Source model: ${conversation.model}`,
    `Conversation title: ${conversation.title}`,
    "",
    "Conversation transcript:",
    buildHandoffTranscript(conversation.messages)
  ].join("\n");
}

function buildHandoffReceivePrompt(sourceConversation: ChatConversation, summary: string): string {
  return [
    `You are receiving a handoff from ${sourceConversation.providerLabel} (${sourceConversation.model}).`,
    "Use the handoff as prior context so this chat can continue where the other model left off.",
    "Briefly acknowledge what you understand, call out any important uncertainty, and then continue from the next sensible step.",
    "",
    "Handoff summary:",
    summary
  ].join("\n");
}

function buildHandoffTranscript(messages: ChatMessage[]): string {
  const transcript = messages
    .slice(-80)
    .map((message) => {
      const label = chatMessageLabel(message);
      const content = message.content.length > 1800 ? `${message.content.slice(0, 1800)}\n[truncated]` : message.content;
      return `${label}${message.model ? ` (${message.model})` : ""}:\n${content}`;
    })
    .join("\n\n");

  return transcript.length > 28_000 ? `${transcript.slice(-28_000)}\n\n[older transcript truncated]` : transcript;
}

function buildAgentRunPrompt(agent: ChatAgent, userPrompt: string): string {
  if (!agent.instructions && !agent.importedContext && !canUseAgentStartTool(agent)) {
    return userPrompt;
  }

  return [
    `You are acting as the saved agent "${agent.name}".`,
    "Follow this agent profile for this reply.",
    "",
    "Agent type: agent",
    `Provider: ${agent.providerLabel}`,
    `Model: ${agent.model}`,
    "",
    "Role and behavior:",
    agent.instructions,
    agent.importedContext ? `\nImported context for this agent:\n${agent.importedContext}` : "",
    canUseAgentStartTool(agent) ? buildManagerAgentToolInstructions() : "",
    "",
    "User message:",
    userPrompt
  ]
    .filter(Boolean)
    .join("\n");
}

function buildAgentContextSummaryPrompt(conversation: ChatConversation, agentName: string, agentInstructions: string): string {
  return [
    `Create a concise context package for a new saved agent named "${agentName}".`,
    "The agent will use this context as durable background knowledge when answering future chats.",
    "Summarize only the information that is useful for the agent's role and future work.",
    "Include user goals, decisions, current state, constraints, files/commands/tools, open questions, and recommended next steps.",
    "Do not include irrelevant chatter. Do not invent details.",
    "",
    "New agent role and behavior:",
    agentInstructions,
    "",
    `Source conversation: ${conversation.title}`,
    `Source provider/model: ${conversation.providerLabel} / ${conversation.model}`,
    "",
    "Conversation transcript:",
    buildHandoffTranscript(conversation.messages)
  ].join("\n");
}

function buildLocalImportedAgentContext(conversation: ChatConversation): string {
  return [
    `Imported context from ${conversation.providerLabel} (${conversation.model}) conversation "${conversation.title}".`,
    "This is an automatic local transcript excerpt because the source provider could not summarize it live.",
    "",
    buildHandoffTranscript(conversation.messages)
  ].join("\n");
}

function createChatConversation(input: {
  providerConnectionId: string;
  providerId: ProviderId;
  providerLabel: string;
  model: string;
  agentId?: string | undefined;
  titleSeed: string;
}): ChatConversation {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    providerConnectionId: input.providerConnectionId,
    providerId: input.providerId,
    providerLabel: input.providerLabel,
    model: input.model,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    title: titleFromPrompt(input.titleSeed),
    messages: [],
    createdAt: now,
    updatedAt: now
  };
}

function loadChatAgents(): ChatAgent[] {
  try {
    const raw = localStorage.getItem(chatAgentsStorageKey);
    if (!raw) {
      return [];
    }

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(isChatAgent).slice(0, 40);
  } catch {
    return [];
  }
}

function loadPresetAgentOverrides(): Record<string, PresetAgentOverride> {
  try {
    const raw = localStorage.getItem(presetAgentOverridesStorageKey);
    if (!raw) {
      return {};
    }

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const result: Record<string, PresetAgentOverride> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") {
        continue;
      }
      const candidate = value as { providerConnectionId?: unknown; model?: unknown };
      if (typeof candidate.providerConnectionId !== "string") {
        continue;
      }
      result[key] = {
        providerConnectionId: candidate.providerConnectionId,
        model: typeof candidate.model === "string" ? candidate.model : ""
      };
    }
    return result;
  } catch {
    return {};
  }
}

function loadChatConversations(): ChatConversation[] {
  try {
    const raw = localStorage.getItem(chatConversationsStorageKey);
    if (!raw) {
      return [];
    }

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed.filter(isChatConversation).slice(0, 80);
  } catch {
    return [];
  }
}

function isChatConversation(value: unknown): value is ChatConversation {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Partial<ChatConversation>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.providerConnectionId === "string" &&
    isProviderId(candidate.providerId) &&
    typeof candidate.providerLabel === "string" &&
    typeof candidate.model === "string" &&
    (candidate.agentId === undefined || typeof candidate.agentId === "string") &&
    typeof candidate.title === "string" &&
    Array.isArray(candidate.messages) &&
    candidate.messages.every(isChatMessage) &&
    typeof candidate.createdAt === "string" &&
    typeof candidate.updatedAt === "string"
  );
}

function isChatAgent(value: unknown): value is ChatAgent {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Partial<ChatAgent>;
  return (
    typeof candidate.id === "string" &&
    candidate.type === "agent" &&
    typeof candidate.name === "string" &&
    typeof candidate.providerConnectionId === "string" &&
    isProviderId(candidate.providerId) &&
    typeof candidate.providerLabel === "string" &&
    typeof candidate.model === "string" &&
    typeof candidate.instructions === "string" &&
    (candidate.importedContext === undefined || typeof candidate.importedContext === "string") &&
    (candidate.presetId === undefined || typeof candidate.presetId === "string") &&
    (candidate.variant === undefined || candidate.variant === "normal" || candidate.variant === "reviewer") &&
    (candidate.source === undefined || candidate.source === "preset" || candidate.source === "custom" || candidate.source === "tool") &&
    (candidate.deletable === undefined || typeof candidate.deletable === "boolean") &&
    typeof candidate.createdAt === "string" &&
    typeof candidate.updatedAt === "string"
  );
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Partial<ChatMessage>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.role === "string" &&
    typeof candidate.content === "string" &&
    [
      "user",
      "model",
      "system",
      "command",
      "file_change",
      "approval",
      "process_output",
      "provider_event",
      "reasoning"
    ].includes(candidate.role)
  );
}

function isProviderId(value: unknown): value is ProviderId {
  return value === "codex" || value === "claude" || value === "gemini" || value === "ollama";
}

function titleFromPrompt(prompt: string): string {
  const normalized = prompt.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "New chat";
  }
  return normalized.length > 58 ? `${normalized.slice(0, 55)}...` : normalized;
}

function formatConversationOption(conversation: ChatConversation, includeProvider = false): string {
  const updated = new Date(conversation.updatedAt);
  const provider = includeProvider ? `${conversation.providerLabel} - ` : "";
  if (includeProvider) {
    const importedDate = Number.isNaN(updated.getTime())
      ? ""
      : ` - ${updated.toLocaleDateString()} ${updated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    return `${provider}${conversation.title} - ${conversation.model}${importedDate}`;
  }
  const plainDate = Number.isNaN(updated.getTime())
    ? ""
    : ` - ${updated.toLocaleDateString()} ${updated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  return `${conversation.title} - ${conversation.model}${plainDate}`;
}

function chatMessageLabel(message: ChatMessage): string {
  if (message.role === "user") {
    return "You";
  }
  if (message.role === "command") {
    return `${message.providerLabel ?? "Model"} command`;
  }
  if (message.role === "file_change") {
    return `${message.providerLabel ?? "Model"} file change`;
  }
  if (message.role === "approval") {
    return "Approval required";
  }
  if (message.role === "process_output") {
    return `${message.stream ?? "process"} output`;
  }
  if (message.role === "provider_event") {
    return `${message.providerLabel ?? "Provider"} event`;
  }
  if (message.role === "reasoning") {
    return `${message.providerLabel ?? "Provider"} reasoning`;
  }
  return message.providerLabel ?? "Runtime";
}

function isPreformattedMessage(message: ChatMessage): boolean {
  return ["command", "file_change", "process_output", "provider_event", "reasoning"].includes(message.role);
}

function recentChatHistory(messages: ChatMessage[]) {
  return messages
    .filter(isChatHistoryMessage)
    .slice(-8)
    .map((message) => ({
      role: message.role,
      content: message.content
    }));
}

export function ApprovalsPage() {
  const { selectedProjectId } = useWorkspace();
  const proposals = useQuery({
    queryKey: ["proposals", selectedProjectId],
    queryFn: () => api.getProposals(selectedProjectId ?? undefined),
    enabled: Boolean(selectedProjectId)
  });

  return <ApprovalQueue proposals={proposals.data ?? []} />;
}

export function AuditPage() {
  const { selectedProjectId } = useWorkspace();
  const audit = useQuery({
    queryKey: ["audit", selectedProjectId],
    queryFn: () => api.getAudit(selectedProjectId ?? undefined),
    enabled: Boolean(selectedProjectId)
  });

  return <AuditLog events={audit.data ?? []} />;
}

export function SettingsPage() {
  const { board } = useWorkspace();
  if (!board) {
    return <EmptyProjectState />;
  }

  return (
    <section className="panel settings-panel">
      <div className="panel-header">
        <div>
          <span className="eyebrow">Runtime</span>
          <h2>Settings</h2>
        </div>
      </div>
      <dl className="detail-grid">
        <div>
          <dt>Project path</dt>
          <dd>{board.project.rootPath}</dd>
        </div>
        <div>
          <dt>Paused</dt>
          <dd>{board.project.paused ? "Yes" : "No"}</dd>
        </div>
        <div>
          <dt>Git enabled</dt>
          <dd>{board.project.gitEnabled ? "Yes" : "No"}</dd>
        </div>
        <div>
          <dt>Default board</dt>
          <dd>{board.board.name}</dd>
        </div>
      </dl>
    </section>
  );
}
