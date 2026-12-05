import { chatJSON } from "./llm.ts";
import { MetadataSchema, type Metadata, type Script, type Topic } from "./schemas.ts";
import { log } from "./log.ts";

/**
 * Shorts discovery runs on three levers, in this order of importance:
 *   1. the first 40 characters of the title (what the feed actually shows)
 *   2. the first two lines of the description (the visible snippet)
 *   3. the spoken words themselves, which YouTube transcribes and indexes
 * Hashtags help ranking only mildly and are capped at 3 in a Shorts title area; more
 * than 15 anywhere makes the video look spammy and can suppress it.
 */

const SYSTEM = `You write YouTube Shorts metadata for LogicWeird, a channel about hidden mechanisms behind everyday things.

TITLE
- Under 60 characters, ideally 40-55 so nothing is truncated in the feed.
- Lead with the payoff or the surprise, not the topic name.
- No clickbait that the video does not deliver, no ALL CAPS, no emoji spam, no "you won't believe".

DESCRIPTION
- Line 1: one sentence that restates the hook and contains the main search phrase naturally.
- Line 2: blank, then a 2-3 sentence expansion a curious viewer would keep reading.
- Then a line "Sources:" listing 1-3 plain domain names you are confident published this.
- End with a short question that invites comments.
- 300-800 characters total. No hashtags inside the body.

TAGS
- 8-14 tags, lowercase, 1-3 words each.
- Mix: 3 broad (e.g. "how it works"), 4 specific to this topic, 3 long-tail phrasings a
  real person would type into search. No single-word generic tags like "facts".

HASHTAGS
- Exactly 3, each starting with #, the most specific ones for this video.

Return JSON only:
{"title":"...","description":"...","tags":["..."],"hashtags":["#...","#...","#..."]}`;

export type Seo = Metadata & { hashtags: string[] };

export async function writeMetadata(topic: Topic, script: Script): Promise<Seo> {
  const body = script.lines.map((line) => line.text.replace(/\*/g, "")).join(" ");

  const result = await chatJSON({
    tier: "fast",
    system: SYSTEM,
    user: [
      `Topic: ${topic.topic}`,
      `Angle: ${topic.angle}`,
      `Working title: ${script.title}`,
      `Hook: ${script.hook.replace(/\*/g, "")}`,
      `Spoken script:\n${body}`,
    ].join("\n"),
    schema: MetadataSchema,
    maxTokens: 1400,
    label: "metadata",
  });

  return normalise(result, script);
}

/**
 * Enforces platform limits the model cannot be trusted with: title truncation, hashtag
 * count, and tag hygiene. Getting these wrong is the difference between a clean upload
 * and one that reads as spam.
 */
function normalise(meta: Metadata, script: Script): Seo {
  let title = meta.title.replace(/\s+/g, " ").trim();
  if (title.length > 95) title = `${title.slice(0, 92).trimEnd()}…`;

  const tags = Array.from(
    new Set(
      meta.tags
        .map((tag) => tag.toLowerCase().replace(/^#/, "").replace(/\s+/g, " ").trim())
        .filter((tag) => tag.length > 1 && tag.length <= 40),
    ),
  ).slice(0, 14);

  const raw = (meta as unknown as { hashtags?: unknown }).hashtags;
  const supplied = Array.isArray(raw) ? raw.map(String) : [];
  const hashtags = Array.from(
    new Set(
      supplied
        .map((tag) => tag.trim().replace(/^#+/, ""))
        .filter((tag) => tag.length > 1)
        .map((tag) => `#${tag.replace(/\s+/g, "")}`),
    ),
  ).slice(0, 3);

  // Fall back to topic-derived tags if the model returned too few.
  const finalTags = tags.length >= 3 ? tags : [...tags, ...deriveTags(script.title)].slice(0, 14);
  const finalHashtags = hashtags.length === 3 ? hashtags : [...hashtags, ...deriveTags(script.title).map((t) => `#${t.replace(/\s+/g, "")}`)].slice(0, 3);

  if (finalHashtags.length < 3) log.warn("seo: fewer than 3 hashtags could be derived");

  return {
    title,
    description: meta.description.trim(),
    tags: finalTags,
    hashtags: finalHashtags,
  };
}

function deriveTags(title: string): string[] {
  const words = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 3);
  return Array.from(new Set(words)).slice(0, 6);
}

/** The full description as it should be pasted into YouTube. */
export function descriptionWithHashtags(seo: Seo): string {
  const body = seo.description.trim();
  // A hashtag repeated in the body and the tag block reads as spam to YouTube's
  // classifier, so the block only carries tags the body does not already have.
  const present = new Set((body.match(/#[\p{L}\p{N}_]+/gu) ?? []).map((tag) => tag.toLowerCase()));
  const tags = seo.hashtags.filter((tag) => !present.has(tag.toLowerCase()));
  return tags.length ? `${body}\n\n${tags.join(" ")}` : body;
}

/** The first 100 characters, which is all the feed shows under the title. */
export function visibleSnippet(seo: Seo): string {
  const firstLine = seo.description.split("\n").find((line) => line.trim().length > 0) ?? "";
  return firstLine.slice(0, 100);
}
