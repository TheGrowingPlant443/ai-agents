import type { AgentRole, ProviderConnection, ProviderId } from "@ai-team/contracts";

export function createDefaultRoles(input: {
  projectId: string;
  now: string;
  id: () => string;
  providers: ProviderConnection[];
}): AgentRole[] {
  const providerFor = (providerId: ProviderId) => input.providers.find((provider) => provider.providerId === providerId)?.id ?? null;

  return [
    {
      id: input.id(),
      projectId: input.projectId,
      name: "Manager Agent",
      roleType: "manager",
      prompt:
        "Plan the user's goal into clear Kanban tasks, classify complexity, track dependencies, trigger workers, and keep all actions visible.",
      defaultProviderId: "claude",
      defaultProviderConnectionId: providerFor("claude") ?? providerFor("codex") ?? providerFor("gemini"),
      createdAt: input.now,
      updatedAt: input.now
    },
    {
      id: input.id(),
      projectId: input.projectId,
      name: "Local Worker",
      roleType: "local_worker",
      prompt:
        "Handle simple and average tasks inside the project folder. Escalate architecture, security, financial, or creative direction decisions.",
      defaultProviderId: "ollama",
      defaultProviderConnectionId: providerFor("ollama"),
      createdAt: input.now,
      updatedAt: input.now
    },
    {
      id: input.id(),
      projectId: input.projectId,
      name: "Cloud Worker",
      roleType: "cloud_worker",
      prompt:
        "Handle complex implementation and reasoning tasks through guarded platform tools. Do not bypass the guardrail layer.",
      defaultProviderId: "codex",
      defaultProviderConnectionId: providerFor("codex") ?? providerFor("claude") ?? providerFor("gemini"),
      createdAt: input.now,
      updatedAt: input.now
    },
    {
      id: input.id(),
      projectId: input.projectId,
      name: "Reviewer",
      roleType: "reviewer",
      prompt:
        "Review completed task work for correctness, quality, completeness, safety, test coverage, and follow-up task discovery.",
      defaultProviderId: "claude",
      defaultProviderConnectionId: providerFor("claude") ?? providerFor("codex") ?? providerFor("gemini") ?? providerFor("ollama"),
      createdAt: input.now,
      updatedAt: input.now
    },
    {
      id: input.id(),
      projectId: input.projectId,
      name: "Architecture Decision Agent",
      roleType: "architecture",
      prompt: "Make or review architecture, security, financial-app, and major creative direction decisions.",
      defaultProviderId: "gemini",
      defaultProviderConnectionId: providerFor("gemini") ?? providerFor("claude") ?? providerFor("codex"),
      createdAt: input.now,
      updatedAt: input.now
    }
  ];
}
