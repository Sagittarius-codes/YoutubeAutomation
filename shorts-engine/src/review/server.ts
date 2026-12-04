import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { ROOT } from "../core/config.ts";
import { all, get, nowIso, run } from "../core/db.ts";
import { spendForVideo } from "../core/ledger.ts";
import { budgetStatus } from "../orchestrator/budget.ts";
import { toUtcIso } from "../publish/slots.ts";
import type { Axes } from "../orchestrator/variation.ts";

const UI_FILE = path.join(ROOT, "src", "review", "ui", "index.html");
const CODE = /^e\d{3,4}$/;

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function videoPayload(code: string) {
  const video = get<{
    id: number;
    code: string;
    state: string;
    series_id: string;
    structure_id: string;
    hook_type: string;
    voice: string;
    length_bucket: string;
    skin: string;
    axes_json: string | null;
    title: string | null;
    description: string | null;
    tags: string | null;
    pinned_comment: string | null;
    video_path: string | null;
    cover_path: string | null;
    contact_path: string | null;
    publish_at: string | null;
    error: string | null;
    hook_text: string | null;
    originality_note: string | null;
    word_count: number | null;
    length_s: number | null;
  }>("SELECT * FROM videos WHERE code = ?", code);
  if (!video) return null;

  const script = get<{ lines_json: string; beats_json: string; judge_json: string | null }>(
    "SELECT lines_json, beats_json, judge_json FROM script_versions WHERE video_id = ? ORDER BY version DESC LIMIT 1",
    video.id,
  );
  const claims = all<{ line_index: number; text: string; verdict: string; severity: string; evidence_json: string }>(
    "SELECT line_index, text, verdict, severity, evidence_json FROM claims WHERE video_id = ? ORDER BY line_index",
    video.id,
  );
  const qc = get<{ passed: number; report_json: string }>("SELECT passed, report_json FROM qc_results WHERE video_id = ? ORDER BY id DESC LIMIT 1", video.id);

  return {
    code: video.code,
    state: video.state,
    series: video.series_id,
    structure: video.structure_id,
    axes: video.axes_json ? (JSON.parse(video.axes_json) as Axes) : null,
    title: video.title,
    description: video.description,
    tags: video.tags ? (JSON.parse(video.tags) as string[]) : [],
    pinnedComment: video.pinned_comment,
    publishAt: video.publish_at,
    hook: video.hook_text,
    originalityNote: video.originality_note,
    wordCount: video.word_count,
    seconds: video.length_s,
    cost: spendForVideo(video.id),
    error: video.error,
    script: script
      ? {
          lines: (JSON.parse(script.lines_json) as string[]).map((line, index) => ({
            index,
            text: line,
            beat: (JSON.parse(script.beats_json) as string[])[index] ?? "",
          })),
          judge: script.judge_json ? JSON.parse(script.judge_json) : null,
        }
      : null,
    claims: claims.map((claim) => ({
      line: claim.line_index,
      text: claim.text,
      verdict: claim.verdict,
      severity: claim.severity,
      evidence: JSON.parse(claim.evidence_json) as { url?: string; passage?: string },
    })),
    qc: qc ? { passed: qc.passed === 1, report: JSON.parse(qc.report_json) } : null,
    media: {
      video: video.video_path ? `/media/${code}/video` : null,
      cover: video.cover_path ? `/media/${code}/cover` : null,
      contact: video.contact_path ? `/media/${code}/contact` : null,
    },
  };
}

function handleAction(body: { code?: string; action?: string; reason?: string; date?: string; time?: string }) {
  const code = body.code ?? "";
  if (!CODE.test(code)) return { ok: false, error: "invalid code" };
  const video = get<{ id: number; state: string }>("SELECT id, state FROM videos WHERE code = ?", code);
  if (!video) return { ok: false, error: "not found" };

  if (body.action === "approve" || body.action === "bulk-approve") {
    run("UPDATE videos SET state = 'APPROVED', error = NULL, updated_at = ? WHERE id = ?", nowIso(), video.id);
    return { ok: true };
  }
  if (body.action === "reject") {
    run("UPDATE videos SET state = 'REJECTED', error = ?, updated_at = ? WHERE id = ?", body.reason ?? "rejected in review", nowIso(), video.id);
    if (body.reason) {
      run(
        "INSERT INTO lessons (text, evidence_json, confidence, active, expires_at, created_at) VALUES (?, ?, 0.2, 1, ?, ?)",
        `Avoid: ${body.reason}`,
        JSON.stringify({ source: "review", code }),
        new Date(Date.now() + 60 * 86_400_000).toISOString(),
        nowIso(),
      );
    }
    return { ok: true };
  }
  if (body.action === "edit") {
    run("UPDATE videos SET state = 'NEEDS_EDIT', error = ?, updated_at = ? WHERE id = ?", body.reason ?? "requested edit", nowIso(), video.id);
    return { ok: true };
  }
  if (body.action === "slot") {
    if (!body.date || !body.time) return { ok: false, error: "date and time required" };
    const publishAt = toUtcIso(body.date, body.time);
    run("UPDATE videos SET publish_at = ?, updated_at = ? WHERE id = ?", publishAt, nowIso(), video.id);
    return { ok: true };
  }
  return { ok: false, error: "unknown action" };
}

function serveFile(res: http.ServerResponse, file: string) {
  if (!existsSync(file)) {
    res.writeHead(404).end("not found");
    return;
  }
  const stat = statSync(file);
  const type = file.endsWith(".mp4")
    ? "video/mp4"
    : file.endsWith(".jpg") || file.endsWith(".jpeg")
      ? "image/jpeg"
      : "application/octet-stream";
  res.writeHead(200, { "content-type": type, "content-length": stat.size, "cache-control": "no-store" });
  createReadStream(file).pipe(res);
}

export function startReviewServer(port = 4177): http.Server {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);

    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(readFileSync(UI_FILE, "utf8"));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/budget") {
      json(res, 200, budgetStatus());
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/videos") {
      const state = url.searchParams.get("state") ?? "AWAITING_REVIEW";
      const codes = all<{ code: string }>("SELECT code FROM videos WHERE state = ? ORDER BY publish_at, id", state).map((row) => row.code);
      json(res, 200, { videos: codes.map((code) => videoPayload(code)).filter(Boolean), budget: budgetStatus() });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/video/")) {
      const code = url.pathname.split("/").pop() ?? "";
      const payload = CODE.test(code) ? videoPayload(code) : null;
      if (!payload) json(res, 404, { error: "not found" });
      else json(res, 200, payload);
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/media/")) {
      const parts = url.pathname.split("/");
      const code = parts[2] ?? "";
      const kind = parts[3] ?? "";
      if (!CODE.test(code)) {
        res.writeHead(400).end("bad code");
        return;
      }
      const row = get<{ video_path: string | null; cover_path: string | null; contact_path: string | null }>(
        "SELECT video_path, cover_path, contact_path FROM videos WHERE code = ?",
        code,
      );
      const file = kind === "video" ? row?.video_path : kind === "cover" ? row?.cover_path : kind === "contact" ? row?.contact_path : null;
      if (!file) {
        res.writeHead(404).end("not found");
        return;
      }
      serveFile(res, file);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/action") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      try {
        json(res, 200, handleAction(JSON.parse(raw || "{}") as Record<string, string>));
      } catch (error) {
        json(res, 400, { ok: false, error: error instanceof Error ? error.message : "bad request" });
      }
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/approve-all") {
      const codes = all<{ code: string }>("SELECT code FROM videos WHERE state = 'AWAITING_REVIEW'").map((row) => row.code);
      let approved = 0;
      for (const code of codes) {
        const qc = get<{ passed: number }>(
          "SELECT passed FROM qc_results WHERE video_id = (SELECT id FROM videos WHERE code = ?) ORDER BY id DESC LIMIT 1",
          code,
        );
        if (qc?.passed === 1 && handleAction({ code, action: "approve" }).ok) approved++;
      }
      json(res, 200, { ok: true, approved });
      return;
    }
    res.writeHead(404).end("not found");
  });

  server.listen(port, "127.0.0.1", () => {
    console.log(`LogicWeird Review on http://127.0.0.1:${port}`);
  });
  return server;
}
