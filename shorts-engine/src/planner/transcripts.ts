import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { log } from "../core/logger.ts";

export function ytDlpAvailable(): boolean {
  const probe = spawnSync("yt-dlp", ["--version"], { encoding: "utf8", timeout: 8000, windowsHide: true });
  return probe.status === 0;
}

/** Fetches the first 15 seconds of auto-captions. Returns "" when yt-dlp is unavailable. */
export function fetchTranscript(videoId: string): string {
  let dir: string;
  try {
    dir = mkdtempSync(path.join(tmpdir(), "lw-caption-"));
  } catch (error) {
    log.warn({ videoId, err: error instanceof Error ? error.message : String(error) }, "could not create temp dir for transcript");
    return "";
  }
  try {
    const result = spawnSync(
      "yt-dlp",
      ["--skip-download", "--write-auto-subs", "--sub-langs", "en", "--sub-format", "vtt", "-o", "%(id)s.%(ext)s", videoId],
      { cwd: dir, encoding: "utf8", timeout: 45_000, windowsHide: true },
    );
    if (result.status !== 0) return "";
    const file = readdirSync(dir).find((name) => name.endsWith(".vtt"));
    if (!file) return "";
    const raw = readFileSync(path.join(dir, file), "utf8");
    const lines = raw
      .split(/\r?\n/)
      .filter((line) => line && !line.startsWith("WEBVTT") && !line.includes("-->") && !/^\d+$/.test(line))
      .map((line) => line.replace(/<[^>]+>/g, "").trim())
      .filter(Boolean);
    const deduped: string[] = [];
    for (const line of lines) if (deduped[deduped.length - 1] !== line) deduped.push(line);
    return deduped.join(" ").split(/\s+/).slice(0, 45).join(" ");
  } catch (error) {
    log.warn({ videoId, err: error instanceof Error ? error.message : String(error) }, "transcript fetch failed");
    return "";
  } finally {
    try {
      rmSync(dir!, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}
