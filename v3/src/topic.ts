import { all } from "./db.ts";
import { chatJSON } from "./llm.ts";
import { TopicSchema, type Topic } from "./schemas.ts";

const SYSTEM = `You are the topic scout for LogicWeird, a Shorts channel about hidden mechanisms of everyday systems: why things work the way they do, counterintuitive engineering, economics, biology, and design.

Pick ONE specific, factual, surprising topic a viewer would not already know. It must be:
- Verifiable from public sources (encyclopedias, science reporting, official documentation).
- Concrete and visual — it can be shown, not just discussed.
- Narrow. "The steering wheel of a cruise ship" beats "how ships work".

Return JSON only:
{"topic":"...","angle":"...","why_curious":"...","mood":"dark|curious|uplift|epic"}`;

const SEEDS = [
  "a safety mechanism that caused accidents",
  "a measurement unit that is secretly arbitrary",
  "a design detail everyone sees but never notices",
  "a system that works because of an invisible constraint",
  "a number that seems wrong until you see why",
  "a technology that replaced something better and why",
  "a failure mode engineers design around",
  "an everyday object with a hidden second purpose",
  "a rule that exists for a reason nobody guesses",
  "a thing that got worse when it got faster",
  "a common belief that is backwards",
  "a small decision with an outsized consequence",
];

/** Topics already produced, so the channel never repeats itself. */
export function recentTopics(limit = 40): string[] {
  const rows = all<{ topic: string | null }>(
    "SELECT topic FROM videos WHERE topic IS NOT NULL ORDER BY created_at DESC LIMIT ?",
    limit,
  );
  return rows.map((row) => (row.topic ?? "").toLowerCase()).filter(Boolean);
}

export async function chooseTopic(hint?: string): Promise<Topic> {
  const used = recentTopics();
  const seed = SEEDS[Math.floor(Math.random() * SEEDS.length)]!;
  const avoid = used.length ? `\n\nAlready used — do NOT repeat these or close variants:\n${used.map((t) => `- ${t}`).join("\n")}` : "";

  // A hint is the channel owner's own idea. It overrides the random seed entirely,
  // because a person who names a topic wants that topic, not a variation on it.
  const direction = hint
    ? `The channel owner wants this specific subject: "${hint}". Sharpen it into one narrow, visual, checkable topic in the same spirit — do not swap it for something else.${avoid}`
    : `Creative direction for this pick: ${seed}.${avoid}`;

  return chatJSON({
    tier: "fast",
    system: SYSTEM,
    user: `${direction}\n\nReturn one topic.`,
    schema: TopicSchema,
    maxTokens: 600,
    label: "topic",
  });
}
