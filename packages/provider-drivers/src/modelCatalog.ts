import type { ProviderId } from "@ai-team/contracts";

export const fallbackProviderModels: Record<ProviderId, string[]> = {
  codex: ["gpt-5.5", "gpt-5.4", "gpt-5.3-codex"],
  claude: ["claude-opus-4-7", "claude-sonnet-4-6", "claude-haiku-4-5-20251001"],
  gemini: ["gemini-3-pro-preview", "gemini-3-flash-preview", "gemini-2.5-pro"],
  ollama: ["llama3.2", "qwen2.5-coder", "mistral"]
};

export function topProviderModels(providerId: ProviderId, preferredModel?: string | undefined): string[] {
  return uniqueModels([preferredModel, ...fallbackProviderModels[providerId]]).slice(0, 3);
}

export function uniqueModels(models: Array<string | undefined>): string[] {
  return [...new Set(models.filter((model): model is string => Boolean(model?.trim())).map((model) => model.trim()))];
}
