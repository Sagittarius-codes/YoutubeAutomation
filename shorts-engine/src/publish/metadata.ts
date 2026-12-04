import { readFileSync } from "node:fs";
import path from "node:path";
import { all, nowIso, run } from "../core/db.ts";
import { RENDER_DIR, loadEngineConfig } from "../core/config.ts";
import { formatList, promptParts } from "../core/prompts.ts";
import { MetadataResponseSchema } from "../core/schemas.ts";
import { lintMetadata } from "../qc/policy.ts";
import type { VideoRow, Context } from "../orchestrator/machine.ts";

/** Generates and lints title, description, tags and pinned comment, then saves them. */
export async function generateMetadata(video: VideoRow, ctx: Context, script: { lines: string[]; beats: string[] }) {
  const claims = all<{ evidence_json: string }>("SELECT evidence_json FROM claims WHERE video_id = ?", video.id);
  const sources = [
    ...new Set(
      claims
        .map((claim) => (JSON.parse(claim.evidence_json) as { url?: string }).url)
        .filter((url): url is string => !!url),
    ),
  ];
  const recentTitles = all<{ title: string | null }>("SELECT title FROM videos WHERE title IS NOT NULL ORDER BY id DESC LIMIT 100").map(
    (row) => row.title!,
  );
  const payload = JSON.parse(readFileSync(path.join(RENDER_DIR, video.code, "timings.json"), "utf8")) as { attribution: string };
  const parts = promptParts("metadata", {
    channel: loadEngineConfig().channel.name,
    title_question: script.lines[0] ?? "",
    script: script.lines.join("\n"),
    sources: formatList(sources),
    attribution: payload.attribution,
    recent_titles: formatList(recentTitles.slice(0, 20)),
  });

  const mockMeta = {
    title: (script.lines[0] ?? "One hidden mechanism").slice(0, 55),
    description: `${script.lines[1] ?? script.lines[0]}\n${script.lines[2] ?? ""}\n\nSources:\n${sources
      .slice(0, 3)
      .join("\n")}\n\n#science #engineering\n\n${payload.attribution}`.trim(),
    tags: [
      "science explained",
      "how it works",
      "engineering shorts",
      "physics explained",
      "science facts",
      "mechanism explained",
      "curiosity",
      "science shorts",
    ],
    pinned_comment: "What detail surprised you most?",
  };

  const metadata = await ctx.llm.complete({
    stage: "metadata",
    tier: "fast",
    system: parts.system,
    user: parts.user,
    schema: MetadataResponseSchema,
    temperature: 0.7,
    mockKey: "metadata",
    mockOverride: mockMeta,
  });

  const issues = lintMetadata(metadata, video.code);
  if (issues.length) throw new Error(`metadata lint: ${issues.map((issue) => issue.message).join("; ")}`);

  run(
    "UPDATE videos SET title = ?, description = ?, tags = ?, pinned_comment = ?, updated_at = ? WHERE id = ?",
    metadata.title,
    metadata.description,
    JSON.stringify(metadata.tags),
    metadata.pinned_comment,
    nowIso(),
    video.id,
  );
  return metadata;
}
