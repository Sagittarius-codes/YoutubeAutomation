import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../core/config.ts";
import { log } from "../core/logger.ts";
import { fetchWithRetry } from "../core/retry.ts";

const TOKEN_FILE = path.join(DATA_DIR, "youtube-token.json");
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?part=snippet,status";
const API = "https://www.googleapis.com/youtube/v3";

type Token = { access_token: string; refresh_token?: string; expires_at?: number };

function loadToken(): Token | null {
  if (!existsSync(TOKEN_FILE)) return null;
  return JSON.parse(readFileSync(TOKEN_FILE, "utf8")) as Token;
}

async function accessToken(): Promise<string> {
  const token = loadToken();
  if (!token) throw new Error(`YouTube OAuth token missing at ${TOKEN_FILE}; run "engine auth youtube"`);
  if (token.expires_at && token.expires_at > Date.now() + 60_000) return token.access_token;
  const clientId = process.env.YT_CLIENT_ID;
  const secret = process.env.YT_CLIENT_SECRET;
  if (!clientId || !secret || !token.refresh_token) throw new Error("YouTube OAuth refresh credentials are incomplete");
  const res = await fetchWithRetry(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      refresh_token: token.refresh_token,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`YouTube token refresh ${res.status}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  return json.access_token;
}

export type UploadInput = {
  file: string;
  title: string;
  description: string;
  tags: string[];
  publishAt: string;
  madeForKids?: boolean;
  syntheticMedia?: boolean;
};

/** Resumable upload as private with publishAt (API mode only, after the Google audit). */
export async function uploadVideo(input: UploadInput): Promise<string> {
  const token = await accessToken();
  const size = readFileSync(input.file).length;
  const init = await fetchWithRetry(
    `${UPLOAD_URL}&uploadType=resumable`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-upload-content-length": String(size),
        "x-upload-content-type": "video/mp4",
      },
      body: JSON.stringify({
        snippet: { title: input.title.slice(0, 100), description: input.description, tags: input.tags, categoryId: "28" },
        status: {
          privacyStatus: "private",
          publishAt: input.publishAt,
          selfDeclaredMadeForKids: input.madeForKids ?? false,
          ...(input.syntheticMedia ? { containsSyntheticMedia: true } : {}),
        },
      }),
    },
  );
  if (!init.ok) throw new Error(`YouTube upload init ${init.status}: ${(await init.text()).slice(0, 200)}`);
  const location = init.headers.get("location");
  if (!location) throw new Error("YouTube upload returned no resumable location");

  const upload = await fetch(location, {
    method: "PUT",
    headers: { "content-type": "video/mp4", "content-length": String(size) },
    body: readFileSync(input.file),
  });
  if (!upload.ok) throw new Error(`YouTube upload ${upload.status}: ${(await upload.text()).slice(0, 200)}`);
  const json = (await upload.json()) as { id?: string };
  if (!json.id) throw new Error("YouTube upload returned no video id");
  log.info({ videoId: json.id }, "uploaded to YouTube");
  return json.id;
}

export async function setThumbnail(videoId: string, coverPath: string): Promise<void> {
  const token = await accessToken();
  const res = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${videoId}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "image/jpeg" },
    body: readFileSync(coverPath),
  });
  if (!res.ok) throw new Error(`Thumbnail upload ${res.status}`);
}

export async function postComment(videoId: string, text: string): Promise<void> {
  const token = await accessToken();
  const res = await fetch(`${API}/commentThreads?part=snippet`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } } }),
  });
  if (!res.ok) throw new Error(`Comment post ${res.status}`);
}

export async function videoAnalytics(videoId: string, startDate: string, endDate: string) {
  const token = await accessToken();
  const url = `${API}/reports?ids=channel==MINE&startDate=${startDate}&endDate=${endDate}&metrics=views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,comments,shares,subscribersGained&dimensions=video&filters=video==${videoId}`;
  const res = await fetchWithRetry(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`YouTube analytics ${res.status}`);
  return (await res.json()) as { rows?: (string | number)[][] };
}

export function hasToken(): boolean {
  return existsSync(TOKEN_FILE);
}
