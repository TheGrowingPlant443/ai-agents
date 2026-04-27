import { describe, expect, it } from "vitest";
import { fallbackProviderModels, topProviderModels } from "../src/modelCatalog";

describe("provider model catalog", () => {
  it("keeps three fallback models for every provider", () => {
    expect(fallbackProviderModels.codex).toEqual(["gpt-5.5", "gpt-5.4", "gpt-5.3-codex"]);
    expect(fallbackProviderModels.claude).toEqual([
      "claude-opus-4-7",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001"
    ]);
    expect(fallbackProviderModels.gemini).toEqual(["gemini-3-pro-preview", "gemini-3-flash-preview", "gemini-2.5-pro"]);
    expect(fallbackProviderModels.ollama).toHaveLength(3);
  });

  it("dedupes preferred models and limits the dropdown to three", () => {
    expect(topProviderModels("codex", "gpt-5.5")).toEqual(["gpt-5.5", "gpt-5.4", "gpt-5.3-codex"]);
  });
});
