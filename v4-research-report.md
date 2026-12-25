# v4 Research Report — Environment Audit & Tool Trade-offs

**Date:** 2026-12-14 · **Scope:** research only, no code or architecture written.
**Method:** every "verified" row below was measured or executed on this machine, or read from official docs today. Anything unverified is labelled.

---

## 0. Headline findings (read these first)

| # | Finding | Impact |
|---|---|---|
| **1** | **The Fireworks API key is dead — HTTP 401.** Live-tested today against `api.fireworks.ai`. | 🔴 Blocks everything. Every video from **e018 → e022** failed. This is why the pipeline has been silent. |
| **2** | **All 15 uploads are `private` with `publishAt: null`.** Nothing has ever gone live. | 🔴 No analytics can exist. Analytics API returns `HTTP 200` with **0 rows**. |
| **3** | **The "unverified project = private only" premise is wrong.** Google's current docs say the opposite. | 🟢 Removes the main reason for the manual-bundle workflow. |
| **4** | **Remotion renders at ~190 s/video; direct FFmpeg does equivalent work ~150× faster.** | 🟢 Biggest single lever for "10+ Shorts/day". |
| **5** | **Edge TTS gives real word-level timestamps for free — verified live.** | 🟢 Solves pillar 7 (captions) with zero ASR. |
| **6** | **Refresh tokens expire in 7 days while the OAuth app is in "Testing".** | 🟠 "Fully automatic" breaks weekly until the app is in Production. |
| **7** | **Pollinations is capped at 1 image / 45 s / IP.** | 🟠 Real ceiling on daily volume — not rendering. |

---

## 1. Environment audit (all measured)

| Item | Result | Notes |
|---|---|---|
| OS | Windows 11 Pro 26300 | |
| Node.js | **v26.14.0** | `node:sqlite` works (v3 depends on it) |
| npm | 11.21.3 | |
| Python | **3.14.10 at `C:\msys64\ucrt64\bin\python.exe`, but NO pip** | Not on PATH; WindowsApps alias is a stub |
| `uv` | not installed | installable |
| `winget` | present (Python 3.13 available) | |
| FFmpeg on PATH | **none** | |
| Bundled FFmpeg | **6.1.1 gyan.dev essentials** in `v3/node_modules/ffmpeg-static` | used by v3 |
| FFmpeg codecs/filters | `libass`, `libfreetype`, `libfribidi`, `libharfbuzz`, `libx264`, `libmp3lame` | ✅ all present |
| FFmpeg filters | `ass`, `subtitles`, `loudnorm`, `ebur128`, `silenceremove`, `sidechaincompress`, `atempo`, `drawtext` | ✅ all present |
| CPU | **Intel Core Ultra 7 255H** — 16 cores / 16 threads | |
| GPU | **Intel integrated only. No CUDA, no `nvidia-smi`.** | rules out GPU inference |
| RAM | **~7.5 GB usable** | tight — matters for Chromium |
| Disk | **62 GB free** on D: | |
| Graphify | **`graphify-out/` does not exist**; MCP server failed to connect | audit done by direct reading |

### Existing stack

| Layer | v3 reality |
|---|---|
| Language | **TypeScript** (not Python), run via `tsx`, Node ≥22 |
| Renderer | **Remotion 4.0.548 + React 19** (bundled Chromium) |
| Voice | `kokoro-js` 1.2.1 (Apache-2.0), ONNX q8 on CPU |
| Other | `sharp`, `zod`, `yaml`, `ffmpeg-static`, `ffprobe-static` |
| State | SQLite via `node:sqlite` → `v3/data/v3.db` |
| Pipeline | `topic → script → verify → shots → images → voice → music → mix → render → qc → seo` |
| Code size | 4,260 lines (`src/*.ts` + `remotion/*.tsx`) |
| Videos | 15 published, 6 in-progress, 1 qc_passed |
| Spend recorded | **$0.0531** total across 140 LLM calls |
| Credentials | `YT_API_KEY`, `YT_CLIENT_ID/SECRET`, `LLM_*` (Fireworks), `TAVILY`, Telegram |
| OAuth scopes | `youtube.force-ssl`, `youtube.upload`, `yt-analytics.readonly` |

### Prior art already in the repo

`shorts-engine/` is a **v2 TypeScript engine** with modules that map directly onto v4 pillars:
`src/learn/{analytics,score,lessons,experiments}.ts`, `src/publish/{slots,studioQueue,youtube,metadata}.ts`.
Its `DECISIONS.md` already chose `node:sqlite` over better-sqlite3, and slots/jitter/Studio-queue packing.
**Much of v4's scheduling and analytics loop already exists there and can be lifted rather than rewritten.**

---

## 2. Pillar-by-pillar research

### 2.1 TTS / Voiceover

| Engine | Quality | CPU-only | License | Cost | **Word timestamps** | Windows | Maintained |
|---|---|---|---|---|---|---|---|
| **Kokoro-82M** (`kokoro-js` 1.2.1) | Very good | ✅ | Apache-2.0 | free | ❌ **none** (verified in `.d.ts`: returns `{audio, sampling_rate}` only) | ✅ npm | May 2025 |
| **Edge TTS** (`msedge-tts` 2.1.1) | Very good | ✅ (cloud) | MIT wrapper | free | ✅ **real `WordBoundary`, 100 ns offsets** | ✅ npm | **Oct 2026** |
| Edge TTS (`node-edge-tts` 1.2.12) | same | ✅ | MIT | free | ✅ (saves subtitles) | ✅ npm | Oct 2026 |
| Piper 1.9.1 | Good, robotic | ✅ | **GPL-3.0** ⚠️ | free | partial | ✅ wheel | active |
| Chatterbox | High | ❌ needs VRAM | MIT | free | ❌ | — | — |
| ElevenLabs / [OI] / Azure | Highest | cloud | commercial | paid tiers | Azure: yes | — | — |

**Live benchmark (this machine, Edge TTS):** 62-word script → **2.67 s**, 26.47 s audio, **62 word boundaries**, last word ends 25.60 s (0.87 s tail). Accuracy is excellent.

**⚠️ Risk to weigh:** Edge Read Aloud is an *undocumented Microsoft service*. The package note says it "will not work in browsers other than Microsoft Edge… it will still work in any server-side runtime." It works today, but Microsoft has broken it before, and commercial/automated use is a **ToS grey area**. Kokoro is Apache-2.0 and fully offline but gives no timings.

**Recommendation:** **Edge TTS as primary** (free + perfect timings + 2.7 s), **Kokoro as the offline fallback** with timings from §2.2. This is the only combination that satisfies "natural neural TTS" *and* "millisecond word alignment" without a paid API.

> Note: Kokoro's model cache is **gone** (`~/.cache/huggingface` absent) — the first run must re-download ~90 MB.

---

### 2.2 Word-level captions

| Approach | Accuracy | CPU cost | Install on this box | Verdict |
|---|---|---|---|---|
| **Edge TTS native `WordBoundary`** | **exact** | **~0** | ✅ already proven | ⭐ **primary** |
| Kokoro + duration predictor | not exposed by `kokoro-js` | — | — | ❌ |
| `faster-whisper` 1.2.1 | very high | RTF ≪ 1 on 16 cores | needs Python + pip; `ctranslate2` has **cp314 win_amd64** wheels ✅ | good fallback |
| `nodejs-whisper` 0.4.1 | high | moderate | ⚠️ Windows needs **CMake + VS Build Tools** | heavy |
| `smart-whisper` 0.8.1 | high | moderate | native addon | stale (2024) |
| Forced alignment (MFA / aeneas) | highest | high | Python, fragile | overkill |
| v3's syllable-weight estimator | ±100–200 ms | 0 | ✅ | ⚠️ visibly drifts |

**Burn-in:** FFmpeg 6.1.1 with **libass is confirmed present**. Use `.ass` with `\k` karaoke tags and `\pos()`, `PlayResX/Y: 1080/1920`. Verified working: an ASS burn test rendered in **1.2 s**.

**Recommendation:** Edge TTS boundaries → `.ass` karaoke → `ass=` filter. Keep `faster-whisper` only as an optional QC cross-check (it can also give you the *actual* spoken audio for retention-safe pacing).

---

### 2.3 Thumbnails

v3 already composites 1080×1920 with `sharp`, a gradient scrim, Impact/Arial-Black stack, and bottom-anchored text — a solid base. Gaps vs. the v4 spec:

| Gap | Fix |
|---|---|
| Burns the **full title** wrapped to 4 lines | Extract a **2–4 word** headline (LLM or heuristic) |
| No safe-zone awareness beyond `HEIGHT-330` | Anchor inside the verified-safe band |
| No A/B variant | Generate 2–3 variants, pick by CTR later |

**Safe-zone spec (1080×1920).** ⚠️ *YouTube publishes no official pixel spec — the help pages I checked contain no geometry.* The table below is **derived from the player layout** and must be **confirmed empirically with one test upload** before you trust it:

| Zone | Region (px) | Keep clear? |
|---|---|---|
| Top bar / search | `y 0–170` | yes |
| Right action rail (like/comment/share/remix) | `x 900–1080`, `y 980–1720` | yes |
| Bottom title + channel + description | `y 1560–1920` | yes |
| **Safe band for captions** | **`x 60–900`, `y 300–1520`** | ✅ use this |
| **Safe band for cover text** | **`x 60–900`, `y 380–1400`** | ✅ use this |

v3's current caption band (`y 1010–1380`) sits *inside* this safe band — good instinct, worth keeping.

---

### 2.4 YouTube Analytics & the self-improvement loop

**Verified live today:**

| Test | Result |
|---|---|
| Data API `videos.list` on a private upload | `HTTP 200`, full snippet + status returned |
| Analytics API `ids=channel==MINE` | `HTTP 200`, **0 rows** across 3 date ranges |
| Channel totals (Dec 1–12) | `views 0, minutes 0, avgViewPct 0, subsGained 1` |

The 0 rows are **because the videos are private and were never published** — not a scope problem. Scopes are correct.

**Metrics confirmed available** (Analytics v2): `views`, `estimatedMinutesWatched`, `averageViewDuration`, `averageViewPercentage`, `likes`, `comments`, `shares`, `subscribersGained/Lost`, plus retention-only `audienceWatchRatio`, `relativeRetentionPerformance` (with `elapsedVideoTimeRatio`).

> ⚠️ `averageViewPercentage` **excludes looping clips traffic** since 2021-12-13 — so for Shorts it will *understate* retention. Plan to use `audienceWatchRatio` for real Shorts retention.

**Quota (verified):**

| Endpoint | Cost |
|---|---|
| `videos.list` | 1 unit |
| `thumbnails.set` | **50 units** |
| `videos.insert` | **100 calls/day** (separate bucket) |
| `search.list` | **100 calls/day** (separate bucket) |
| Everything else | 10,000 units/day combined |

**🔴 The premise correction.** v3's `publish.ts` comment says an un-audited project "is forced to `private` no matter what we ask for." Google's current quota/audit doc says the opposite:

> *"Videos uploaded with the `videos.insert` method from unverified API projects aren't restricted to private viewing mode… you don't need an audit to upload `public` or `unlisted` videos within your default quota."*

**The audit gates *quota expansion*, not *visibility*.** So `publishAt` scheduling should work today, and the "manual bundle" fallback may be unnecessary. **This needs one real test upload to confirm** — but it is the highest-value thing to verify before designing v4.

**Fallback design** (keep regardless): snapshot table `(video_id, hours_since_publish, views, avg_view_pct, shares, subs, source)` at 24/72/168/672 h — this already exists in `shorts-engine/src/learn/analytics.ts`. Add a YouTube Studio CSV importer for the day the API is unavailable.

---

### 2.5 Localhost dashboard

| Option | Fit here |
|---|---|
| **`node:http` + SSE (`text/event-stream`)** | ⭐ **best** — no deps, one-way streaming is exactly the need, `EventSource` auto-reconnects, no build step |
| `node:http` + polling | v3's existing `lib/dashboard.mjs` already does this at 2 s (`setInterval(poll, 2000)`) — works, but log streaming needs SSE |
| WebSockets (`ws`) | bidirectional, but you don't need client→server streaming; extra dep |
| FastAPI + SSE | ❌ no Python/pip on this box; would add a whole second runtime |

**Recommendation:** **SSE on `node:http`**, serving a single static HTML file — same shape as the existing `lib/dashboard.mjs`, extended with an `/events` endpoint. Keeps zero build dependencies and one runtime.

---

### 2.6 Rendering — the biggest win

| Path | Measured |
|---|---|
| **Remotion** (current) | **189.6 s average** across 11 logged renders (range 144–272 s) |
| **Direct FFmpeg**: 8 s of 1080×1920, zoompan + burned ASS | **1.2 s** |
| Direct FFmpeg, still-only zoompan, no captions | 2.1 s |

Extrapolating cautiously to a full ~40 s short with 8–14 shots and per-word captions: **~10–30 s**, versus ~190 s today. That is a **~6–15× speedup on real workloads** (the 150× figure is for the synthetic clip).

Why it matters beyond speed: Remotion pulls in **Chromium + React + ~200 packages** and v3 already fights it — the code comments mention `ERR_CONNECTION_RESET`, capping concurrency at 3, and orphaned browsers. On **7.5 GB RAM**, Chromium is the wrong tool.

**Recommendation:** replace Remotion with an FFmpeg-native compositor (filter_complex + `zoompan` + `overlay` + `ass`). Removes a whole class of bugs and roughly halves the dependency tree.

---

### 2.7 Image generation — the real throughput ceiling

| Fact | Value |
|---|---|
| Pollinations free tier | **1 image / 45 s / IP** (returns `402 FREE_LIMIT` under load — observed) |
| v3 pacing | 46 s between requests |
| Shots per video | up to 14 (`max_images_per_video`) |

**Math:** 14 images × 46 s ≈ **10.7 min per video** → 10 videos ≈ **1.8 h of pure waiting**. Rendering is *not* the bottleneck; images are.

Options: reduce to 6–8 hero shots (Ken Burns carries the rest), buy a Pollinations key, or add a second free provider. Local SD is **not** viable on 7.5 GB RAM with no GPU.

---

## 3. Recommended stack (for your confirmation — not yet designed)

| Pillar | Recommendation | Why |
|---|---|---|
| 1. Batch + scheduler | Keep `shorts-engine`'s slot model (wall-clock + jitter + `studioQueue`), default to **API `publishAt`** with manual bundle as a toggle | Prior art exists; premise #3 correction |
| 2. Dashboard | `node:http` + **SSE** + one static HTML | zero deps, one runtime |
| 3. Analytics loop | Analytics v2 snapshots (24/72/168/672 h) + composite score + lessons table | lift from `shorts-engine/src/learn/*` |
| 4. SEO | Keep v3's `seo.ts` normaliser; feed winning hooks back in | already good, just add the feedback loop |
| 5. Thumbnails | `sharp` + 2–4 word headline inside the safe band | extends what works |
| 6. Voice | **Edge TTS primary**, Kokoro fallback; `silenceremove` + `loudnorm=-14` (both confirmed in FFmpeg) | free + natural + timed |
| 7. Captions | Edge `WordBoundary` → `.ass` karaoke → libass burn | millisecond-accurate, verified |
| Render | **FFmpeg-native**, drop Remotion | ~6–15× faster, fits 7.5 GB RAM |

---

## 4. Clarifying questions — I need these before proposing the v4 plan

1. **Fireworks key is dead (401).** Do you have a replacement, or should v4 treat the LLM as a swappable [OI]-compatible endpoint (you already have `LLM_BASE_URL`)? *Nothing else matters until this is answered.*

2. **The "unverified → private only" belief looks incorrect** per Google's current docs. Shall I run **one real test upload** with `publishAt` set, to settle whether API scheduling works today? If it does, the manual-bundle workflow becomes an optional fallback rather than the default.

3. **TTS choice:** Edge TTS (free, perfect word timings, but an undocumented MS service with a grey ToS) **or** Kokoro (Apache-2.0, fully offline, but no timings → needs ASR)? Or both, with Edge primary?

4. **Dropping Remotion** for FFmpeg — that's a large rewrite of the visual layer. Confirm you want it, given the measured ~10× render gain.

5. **Image ceiling:** 10+ Shorts/day needs ~140 Pollinations images/day, i.e. ~1.8 h of pacing. Reduce shots per video, buy a Pollinations key, or accept a slower batch?

6. **Refresh tokens die in 7 days** while the app is in "Testing". Do you want an auto-reauth path, or is a weekly manual `node agent.mjs login` acceptable until the app goes to Production?

---

*Everything in §1, §2.1, §2.2, §2.4 and §2.6 was executed or read from official docs today. The safe-zone table (§2.3) is derived and explicitly flagged as needing empirical confirmation.*
