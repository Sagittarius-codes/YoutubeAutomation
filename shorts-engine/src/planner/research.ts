import { run } from "../core/db.ts";
import { loadNiche } from "../core/config.ts";
import { log } from "../core/logger.ts";
import { fetchWithRetry } from "../core/retry.ts";
import { fetchTranscript, ytDlpAvailable } from "./transcripts.ts";

export type Outlier = {
  week: string;
  channel: string;
  videoId: string;
  title: string;
  views: number;
  channelMedian: number;
  multiple: number;
  transcript: string;
  topicTags: string;
};

const API = "https://www.googleapis.com/youtube/v3";

function isoDurationToSeconds(iso: string): number {
  const match = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(iso);
  if (!match) return 0;
  return Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

function mockOutliers(week: string): Outlier[] {
  const seeds = loadNiche().seed_channels;
  const titles = [
    "Why glass can bend light without a mirror",
    "The 40 millisecond delay hiding in your phone call",
    "This rock formed before the Sun existed",
    "How a microwave heats water and not the plate",
    "The cable that carries a city under the sea",
    "Why ice floats when every other solid sinks",
  ];
  return titles.map((title, i) => {
    const channel = seeds[i % seeds.length] ?? "seed";
    const channelMedian = 120_000 + i * 15_000;
    const multiple = 3.4 - i * 0.2;
    return {
      week,
      channel,
      videoId: `mock-${week}-${i}`,
      title,
      views: Math.round(channelMedian * multiple),
      channelMedian,
      multiple: Number(multiple.toFixed(2)),
      transcript: "",
      topicTags: title.toLowerCase().split(/\s+/).slice(0, 4).join(","),
    };
  });
}

async function getJson<T>(url: string, key: string): Promise<T> {
  const res = await fetchWithRetry(`${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`YouTube ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

async function channelOutliers(handle: string, week: string, key: string): Promise<Outlier[]> {
  const channelRes = await getJson<{ items?: { id: string; contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] }>(
    `${API}/channels?part=contentDetails&forHandle=${encodeURIComponent(handle.startsWith("@") ? handle : `@${handle}`)}`,
    key,
  );
  const uploads = channelRes.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [];

  const playlist = await getJson<{ items?: { contentDetails?: { videoId?: string } }[] }>(
    `${API}/playlistItems?part=contentDetails&maxResults=30&playlistId=${uploads}`,
    key,
  );
  const ids = (playlist.items ?? []).map((item) => item.contentDetails?.videoId).filter((id): id is string => !!id);
  if (!ids.length) return [];

  const videos = await getJson<{
    items?: {
      id: string;
      snippet?: { title?: string; tags?: string[]; description?: string };
      statistics?: { viewCount?: string };
      contentDetails?: { duration?: string };
    }[];
  }>(`${API}/videos?part=snippet,statistics,contentDetails&id=${ids.join(",")}`, key);

  const shorts = (videos.items ?? []).filter((item) => {
    const seconds = isoDurationToSeconds(item.contentDetails?.duration ?? "");
    return seconds > 0 && seconds <= 65;
  });
  const channelMedian = median(shorts.map((item) => Number(item.statistics?.viewCount ?? 0)));
  if (!channelMedian) return [];

  return shorts
    .map((item) => {
      const views = Number(item.statistics?.viewCount ?? 0);
      const multiple = views / channelMedian;
      return {
        week,
        channel: handle,
        videoId: item.id,
        title: item.snippet?.title ?? "",
        views,
        channelMedian,
        multiple: Number(multiple.toFixed(2)),
        transcript: "",
        topicTags: (item.snippet?.tags ?? []).slice(0, 5).join(",").toLowerCase(),
      };
    })
    .filter((item) => item.multiple >= 2.5);
}

export async function researchOutliers(week: string, mock: boolean): Promise<Outlier[]> {
  if (mock) return mockOutliers(week);
  const key = process.env.YT_API_KEY;
  if (!key) throw new Error("YT_API_KEY is required for research (or run with --mock)");
  const apiKey: string = key;

  const channels = loadNiche().seed_channels;
  const found: Outlier[] = [];
  const limit = 2;
  let cursor = 0;

  async function worker() {
    while (cursor < channels.length) {
      const handle: string = channels[cursor++] ?? "";
      if (!handle) continue;
      try {
        found.push(...(await channelOutliers(handle, week, apiKey)));
      } catch (error) {
        log.warn({ handle, err: error instanceof Error ? error.message : String(error) }, "channel research failed");
      }
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));

  found.sort((a, b) => b.multiple - a.multiple);
  const top = found.slice(0, 40);

  if (ytDlpAvailable()) {
    for (const item of top.slice(0, 20)) {
      item.transcript = fetchTranscript(item.videoId);
    }
  } else {
    log.warn({}, "yt-dlp not installed: outlier transcripts will be empty");
  }

  for (const item of found) {
    run(
      `INSERT INTO outliers (week, channel, video_id, title, views, channel_median, multiple, transcript, topic_tags)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      item.week,
      item.channel,
      item.videoId,
      item.title,
      item.views,
      item.channelMedian,
      item.multiple,
      item.transcript,
      item.topicTags,
    );
  }
  return found;
}
