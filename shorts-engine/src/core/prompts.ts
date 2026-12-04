import { readPrompt } from "./config.ts";

export type PromptParts = { system: string; user: string };

/** Prompt files contain a `## SYSTEM` block and a `## USER` block, with {{vars}}. */
export function promptParts(name: string, vars: Record<string, string | number> = {}): PromptParts {
  const text = readPrompt(name, vars);
  const sysIndex = text.indexOf("## SYSTEM");
  const userIndex = text.indexOf("## USER");
  if (sysIndex === -1 || userIndex === -1) {
    throw new Error(`Prompt ${name}.md is missing ## SYSTEM or ## USER`);
  }
  return {
    system: text.slice(sysIndex + "## SYSTEM".length, userIndex).trim(),
    user: text.slice(userIndex + "## USER".length).trim(),
  };
}

export function formatList(items: string[], fallback = "(none yet)"): string {
  return items.length ? items.map((item) => `- ${item}`).join("\n") : fallback;
}
