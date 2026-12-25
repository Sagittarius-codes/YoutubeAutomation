import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT, loadEnv } from "./config.ts";
import { get, run } from "./db.ts";
import { log } from "./log.ts";

/**
 * Publishing to YouTube, fully automatic.
 *
 * The pipeline stops at the upload-ready pack by default; this module is what turns
 * that pack into a real video on the channel. It reuses the OAuth token the v2 agent
 * already wrote (data/youtube-token.json), so no second sign-in is needed.
 *
 * Scope note: an upload from a Google Cloud project that has not passed YouTube's API
 * audit is forced to `private` no matter what we ask for. That is a Google-side policy,
 * not something this code can work around — so the default is `private` and a scheduled
 * publish is attempted only when the operator explicitly asks for it.
 */

const TOKEN = path.join(ROOT, "..", "data", "youtube-token.json");

type Token = {
  access_token?: string;
  refresh_token?: string;
  expires_at?: number;
  scope?: string;
};

export function hasOAuth(): boolean {
  if (!existsSync(TOKEN)) return false;
  try {
    return Boolean((JSON.parse(readFileSync(TOKEN, "utf8")) as Token).refresh_token);
  } catch {
    return false;
  }
}

/** Returns a usable access token, refreshing it when the stored one has expired. */
async function accessToken(): Promise<string> {
  loadEnv();
  if (!existsSync(TOKEN)) {
    throw new Error(
      `publish: no YouTube login at ${TOKEN}. Run  node agent.mjs login  once from the repo root.`,
    );
  }
  const token = JSON.parse(readFileSync(TOKEN, "utf8")) as Token;
  if (!token.refresh_token) {
    throw new Error(`publish: ${TOKEN} has no refresh_token. Run  node agent.mjs login  again.`);
  }
  if (token.access_token && (token.expires_at ?? 0) > Date.now() + 60_000) return token.access_token;

  const clientId = process.env.YT_CLIENT_ID;
  const clientSecret = process.env.YT_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("publish: YT_CLIENT_ID / YT_CLIENT_SECRET missing from .env");
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      refresh_token: token.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: "refresh_token",
    }),
  });
  const fresh = (await res.json()) as Token & { expires_in?: number; error?: string };
  if (!fresh.access_token) {
    // invalid_grant means the refresh token was revoked or the account changed; a
    // second login is the only fix, so say so rather than retrying.
    throw new Error(
      `publish: token refresh failed (${fresh.error ?? "no access_token"}). ` +
        `Run  node agent.mjs login  from the repo root to sign in again.`,
    );
  }
  writeFileSync(
    TOKEN,
    JSON.stringify({ ...token, access_token: fresh.access_token, expires_at: Date.now() + (fresh.expires_in ?? 3600) * 1000 }, null, 2),
    "utf8",
  );
  return fresh.access_token;
}

export type PublishInput = {
  code: string;
  videoFile: string;
  thumbnailFile: string | null;
  title: string;
  description: string;
  tags: string[];
  /** "private" | "unlisted" | "public" — YouTube may downgrade to private pre-audit. */
  privacy: "private" | "unlisted" | "public";
  /** ISO timestamp; when set the video is scheduled instead of published now. */
  publishAt?: string;
};

export type PublishResult = { videoId: string; url: string; privacy: string; thumbnailSet: boolean };

/** Uploads one finished reel, sets its thumbnail, and records the id in the database. */
export async function publish(input: PublishInput): Promise<PublishResult> {
  const token = await accessToken();

  const status: Record<string, unknown> = {
    privacyStatus: input.privacy,
    selfDeclaredMadeForKids: false,
  };
  if (input.publishAt) {
    // A scheduled video must start private; YouTube flips it at publishAt.
    status.privacyStatus = "private";
    status.publishAt = input.publishAt;
  }

  const init = await fetch(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-upload-content-type": "video/mp4",
      },
      body: JSON.stringify({
        snippet: {
          title: input.title.slice(0, 100),
          description: input.description.slice(0, 5000),
          tags: input.tags.slice(0, 15),
          categoryId: "28",
        },
        status,
      }),
    },
  );
  if (!init.ok) {
    throw new Error(`publish: upload init failed ${init.status} — ${(await init.text()).slice(0, 300)}`);
  }
  const location = init.headers.get("location");
  if (!location) throw new Error("publish: YouTube returned no upload URL");

  const video = readFileSync(input.videoFile);
  const upload = await fetch(location, {
    method: "PUT",
    headers: { "content-type": "video/mp4" },
    body: video,
  });
  const body = (await upload.json()) as { id?: string; error?: { message?: string }; status?: { privacyStatus?: string } };
  if (!upload.ok || !body.id) {
    throw new Error(`publish: upload failed ${upload.status} — ${body.error?.message ?? "no id returned"}`);
  }

  let thumbnailSet = false;
  if (input.thumbnailFile && existsSync(input.thumbnailFile)) {
    const thumb = await fetch(
      `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${body.id}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "image/jpeg" },
        body: readFileSync(input.thumbnailFile),
      },
    );
    thumbnailSet = thumb.ok;
    if (!thumb.ok) log.warn(`publish: ${input.code} thumbnail rejected (${thumb.status}) — video still uploaded`);
  }

  const actualPrivacy = body.status?.privacyStatus ?? input.privacy;
  run(
    "UPDATE videos SET state = ?, error = NULL, updated_at = datetime('now') WHERE code = ?",
    "published",
    input.code,
  );
  writeFileSync(
    path.join(ROOT, "data", input.code, "publish.json"),
    JSON.stringify({ videoId: body.id, url: `https://youtube.com/shorts/${body.id}`, privacy: actualPrivacy, publishAt: input.publishAt ?? null, thumbnailSet, at: new Date().toISOString() }, null, 2),
    "utf8",
  );

  return {
    videoId: body.id,
    url: `https://youtube.com/shorts/${body.id}`,
    privacy: actualPrivacy,
    thumbnailSet,
  };
}

/** True when the channel already has this code recorded as published. */
export function alreadyPublished(code: string): boolean {
  const row = get<{ state: string }>("SELECT state FROM videos WHERE code = ?", code);
  return row?.state === "published";
}
