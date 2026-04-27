export * from "./base";
export * from "./codex";
export * from "./claude";
export * from "./gemini";
export * from "./modelCatalog";
export * from "./ollama";

import type { ProviderDriver, ProviderId } from "@ai-team/contracts";
import { ClaudeDriver } from "./claude";
import { CodexDriver } from "./codex";
import { GeminiDriver } from "./gemini";
import { OllamaDriver } from "./ollama";

export function createProviderDrivers(): Record<ProviderId, ProviderDriver> {
  return {
    codex: new CodexDriver(),
    claude: new ClaudeDriver(),
    gemini: new GeminiDriver(),
    ollama: new OllamaDriver()
  };
}
