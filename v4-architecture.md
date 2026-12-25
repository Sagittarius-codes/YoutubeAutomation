# LogicWeird v4 — Long-Form Animation Pipeline Architecture & Phase Spec

**Status:** Design Specification (ready to implement)  
**Date:** December 26, 2026  
**Location:** `v4/` (coexists alongside read-only `v3/`, `shorts-engine/`, and root v1 files)  
**Target Output:** 8–12 minute YouTube explainers · `1920×1080` (16:9) · `30 fps` · H.264 `yuv420p` · stereo 48 kHz AAC · `-14 LUFS`

---

## 1. Design Principles

1. **One source of truth (`facts.json`):** Both narration scripts and animated diagram props reference verified `factIds` so on-screen visuals never contradict the voiceover.
2. **Audio is the master clock (`timing.json`):** Every scene renders for the exact duration measured from actual decoded WAV files. Scene lengths are never guessed from word counts.
3. **Templates over raw codegen:** Instead of asking an LLM to write 400 lines of raw HTML/CSS per scene, v4 ships 10 reusable HyperFrames-style HTML/CSS/SVG/GSAP templates. The LLM outputs only compact, Zod-validated JSON props—cutting token spend dramatically and preventing most overlap/layout bugs.
4. **Halt-and-notify (zero paid retry burn):** No autonomous LLM retry loops for schema, fact, or visual QA failures. On error, the pipeline halts immediately, writes a diagnostic `failed.json`, alerts you, and prints the exact resume/fix command for that single stage or scene.
5. **Human gates where leverage is highest:** Automate synthesis, codegen, alignment, rendering, QC, and assembly; keep human sign-off on **facts/script/packaging** (before rendering) and **final video** (before publishing).
6. **Hardware-aware compute split:** Keep orchestration, FFmpeg mastering, thumbnails, and lightweight rendering local on your **Lenovo Core Ultra 7 225H (8 GB DDR5, no CUDA GPU)**. Offload `Kokoro-82M` + `WhisperX` (and optional heavy renders) to a **$0 Google Colab T4** notebook via Google Drive.

---

## 2. High-Level Architecture

```mermaid
flowchart LR
    A["01. Research<br/>facts.json"] --> B["02. Script<br/>script.json"]
    B --> G1{"Human Gate 1<br/>approval_script"}
    G1 --> C["03. Packaging & SEO<br/>packaging.json<br/>5 titles · 3 thumbs"]
    C --> D["04. Audio Export<br/>audio_job.json → Drive"]
    D --> E["05. Colab T4 Worker<br/>Kokoro-82M + WhisperX"]
    E --> F["06. Audio Import<br/>WAVs + timing.json"]
    F --> H["07. Scene Gen<br/>JSON props + __seek()"]
    H --> I["08. Visual QA<br/>DOM checks + PNG sheets"]
    I -- "Fail: Halt & Notify" --> X["failed.json<br/>fix --scene NN"]
    X -. "Re-run 1 scene" .-> H
    I -- "Pass" --> J["09. FFmpeg Compile<br/>Duck · -14 LUFS · ASS"]
    J --> G2{"Human Gate 2<br/>approval_final"}
    G2 --> K["10. YouTube Publish<br/>Streamed resumable API"]
```

---

## 3. Target Environment & Budget Controls

### Hardware & Runtime
- **OS / Runtime:** Windows 11, Node.js 26+ (compatible with Node 22+), TypeScript run via `tsx`
- **Database:** Built-in `node:sqlite` (`DatabaseSync`, WAL mode — avoids `better-sqlite3` native build issues)
- **Browser capture:** Playwright / Chromium at **`concurrency = 1`**, reusing a **single browser instance** across scenes (prevents RAM pressure and orphaned Chromium processes on 8 GB DDR5)
- **Media:** `ffmpeg-static`, `ffprobe-static` (verify `libass` enabled), `sharp`
- **Fonts:** Local/system fonts in `theme.css` so headless Chromium never hangs waiting on external Google Fonts requests

### Budget & Model Tiering (Fireworks Credits)
- **Provider-agnostic client:** Reads `LLM_BASE_URL` (default `https://api.fireworks.ai/inference/v1/chat/completions`) and `FIREWORKS_API_KEY` / `LLM_API_KEY` from repo-root `.env`.
- **`fast` tier (`accounts/fireworks/models/glm-5p3-flash` — $0.15 in / $0.50 out per Mtok):** Claim extraction, fact-checking, scene JSON props, packaging variants, chapter generation, SEO metadata.
- **`strong` tier (`accounts/fireworks/models/glm-5p3` — $1.40 in / $4.40 out per Mtok):** Strictly **1–2 calls per video** (final narration script + optional final hook/title polish).
- **Hard persisted caps in SQLite (`v4/data/v4.db`):**
  - `max_usd_per_video: 0.25`
  - `daily_cap_usd: 1.00`
  - `max_llm_calls_per_video: 16`
- **Pre-flight estimate:** Print estimated token/USD cost before every real (non-mock) LLM run.
- **Target cost per 10-minute video:** **~$0.05–$0.15** LLM tokens · **$0.00** audio, alignment, rendering, FFmpeg, upload.

---

## 4. Lessons Inherited from `v3/`

| Reuse Pattern from `v3/` | Bug from `v3/` — Do NOT Repeat in `v4/` |
| :--- | :--- |
| `v3/src/db.ts` — `localDay()` via SQLite `localtime` | Never track `callsThisVideo` in memory only (persist in SQLite) |
| `v3/src/audio.ts` — FFmpeg probe/loudness helpers | Never overwrite `shots.json` / `scenes.json` on transient failures |
| `v3/src/config.ts` — reading repo-root `.env` | Never call `readFileSync()` on a full MP4 during YouTube upload (stream it) |
| `ffmpeg-static` / `ffprobe-static` bundling | Never couple OAuth to root `../data/youtube-token.json` (store in `v4/data/`) |
| Per-stage JSON artifacts for resumability | Never blindly fall back to `reasoning_content` when parsing LLM JSON |

**Explicitly banned in `v4/`:** Remotion, React, MoviePy, multi-GB local ML models, paid LLM auto-retry loops, and any edits to `v3/`, `shorts-engine/`, or root v1 files.

---

## 5. Planned Folder Layout

```text
v4/
├── package.json
├── tsconfig.json
├── config.yaml
├── colab_worker.ipynb          # Free T4 GPU worker: Kokoro-82M + WhisperX
├── src/
│   ├── cli.ts                  # doctor | status | cost | run | resume | fix | audio-export | audio-import | login
│   ├── config.ts               # YAML + repo-root .env loader
│   ├── db.ts                   # node:sqlite WAL schema + persisted caps
│   ├── schemas.ts              # Zod contracts for all stage JSON files
│   ├── llm.ts                  # OpenAI-compatible tiered client, 0 auto-retries, cost logger
│   ├── notify.ts               # Telegram / console halt alerts
│   ├── facts.ts                # Phase 2: research & claim verification
│   ├── script.ts               # Phase 2: retention-structured narration
│   ├── packaging.ts            # Phase 2: titles, thumbnails (1280px + 160px), description, chapters
│   ├── audio.ts                # Phase 3: Colab export/import + sample-accurate timing math
│   ├── scenes.ts               # Phase 4: compact JSON prop generation per scene
│   ├── render.ts               # Phase 4: single-browser Playwright deterministic capture
│   ├── qa.ts                   # Phase 4: DOM checks + contact sheet PNGs
│   ├── compile.ts              # Phase 5: FFmpeg filter_complex, ducking, -14 LUFS, ASS, ffprobe QC
│   └── publish.ts              # Phase 5: standalone OAuth login + streamed resumable upload
├── templates/
│   ├── theme.css               # Shared tokens, offline fonts, 16:9 safe margins, min font floors
│   ├── clock.js                # window.__seek(timeSec) GSAP controller
│   ├── title_hook.html
│   ├── stat_hero.html
│   ├── bar_chart.html
│   ├── timeline.html
│   ├── node_flow.html
│   ├── compare_split.html
│   ├── code_focus.html
│   ├── quote_callout.html
│   ├── image_kenburns.html     # Optional B-roll / Google Flow clip slot
│   └── manim_slot.html         # Optional external Manim CE 2D MP4 slot
├── fixtures/                   # Zero-spend --mock JSON fixtures
├── tests/                      # Vitest unit tests (caps, halt, schemas, offset math)
└── data/                       # Gitignored runtime state & outputs
    ├── v4.db
    ├── youtube-token.json      # Standalone v4 OAuth token
    └── e001/
        ├── facts.json
        ├── script.json
        ├── packaging.json
        ├── failed.json         # Written only when halted
        ├── audio_job.json
        ├── audio/s01.wav ...
        ├── timing.json
        ├── scenes/s01.props.json, s01.mp4 ...
        ├── qa/s01.png ...
        ├── thumbs/t1.png, t2.png, t3.png, mobile_preview.png
        └── final.mp4
```

---

## 6. SQLite Schema (`v4/data/v4.db`)

- **`episodes`:** `code TEXT PK`, `topic TEXT`, `title TEXT`, `stage TEXT`, `status TEXT` (`in_progress | awaiting_approval | halted | ready | published`), `error TEXT`, `created_at TEXT`, `updated_at TEXT`
- **`stages`:** `episode TEXT`, `stage TEXT`, `status TEXT`, `artifact_path TEXT`, `updated_at TEXT` (`PRIMARY KEY (episode, stage)`)
- **`scenes`:** `episode TEXT`, `scene_id TEXT`, `template TEXT`, `status TEXT`, `duration_sec REAL`, `qa_passed INTEGER`, `error TEXT`, `updated_at TEXT` (`PRIMARY KEY (episode, scene_id)`)
- **`costs`:** `id INTEGER PK`, `episode TEXT`, `stage TEXT`, `provider TEXT`, `model TEXT`, `tokens_in INTEGER`, `tokens_out INTEGER`, `usd REAL`, `at TEXT`

All USD and call-count guards query `costs` and `episodes` directly so caps survive crashes and restarts.

---

## 7. Stage JSON Contracts (`zod` in `schemas.ts`)

### `facts.json`
```json
{
  "topic": "string",
  "sources": [{ "id": "src_1", "title": "string", "url": "https://..." }],
  "claims": [
    {
      "id": "f01",
      "statement": "string",
      "verdict": "verified | uncertain | rejected",
      "sourceIds": ["src_1"],
      "numberOrDate": "optional string"
    }
  ]
}
```

### `script.json`
```json
{
  "title": "string",
  "hook": "string",
  "estimatedSeconds": 600,
  "scenes": [
    {
      "id": "s01",
      "section": "hook | setup | mechanism | escalation | payoff | outro",
      "narration": "string",
      "factIds": ["f01"],
      "visualType": "title_hook | stat_hero | bar_chart | timeline | node_flow | compare_split | code_focus | quote_callout | image_kenburns | manim_slot",
      "pauseAfterSec": 0.25
    }
  ]
}
```

### `timing.json` (Master Clock)
```json
{
  "sampleRate": 48000,
  "totalDurationSec": 612.42,
  "scenes": [
    {
      "id": "s01",
      "wavFile": "audio/s01.wav",
      "startSec": 0.0,
      "durationSec": 8.64,
      "words": [{ "word": "Every", "startSec": 0.04, "endSec": 0.31 }]
    }
  ]
}
```

### `packaging.json`
```json
{
  "titles": [{ "angle": "contrarian | mechanism | stakes | mystery | payoff", "text": "<= 58 chars" }],
  "thumbnails": [{ "id": "t1", "headline": "2-4 words", "focalVisual": "string", "file1280": "thumbs/t1.png", "file160": "thumbs/mobile_preview.png" }],
  "payoffCheck": { "openingLineMatches": true, "note": "string" },
  "description": "Natural 2-line hook + core topic keywords + source URLs from facts.json",
  "chapters": [{ "timeSec": 0, "title": "Intro" }],
  "pinnedComment": "Single genuine question for viewers"
}
```

### `failed.json` (Written on Any Halt)
```json
{
  "episode": "e001",
  "stage": "qa",
  "sceneId": "s14",
  "error": "text overflow detected in #label-3 (1940px > 1800px safe width)",
  "usdSoFar": 0.0842,
  "callsSoFar": 9,
  "previewPath": "v4/data/e001/qa/s14.png",
  "recovery": "npm run v4 -- fix e001 --scene 14 \"shorten label-3 to <= 4 words\""
}
```

---

## 8. State Machine & Halt-and-Notify Rules

```text
facts -> script -> approval_script -> packaging -> audio_export -> audio_import -> scenes -> qa -> compile -> approval_final -> publish
```

- **Zero automatic paid LLM retries.** Only transient zero-token errors (network resets, HTTP `429`/`503`) get exponential backoff.
- **Any logic/schema/fact/QA/render failure halts immediately:** writes `failed.json`, sets `episodes.status = 'halted'`, sends Telegram alert (or clear console box if Telegram unset), and prints the exact recovery command.
- **Surgical scene edits:** `npm run v4 -- fix <ep> --scene <NN> "<instruction>"` re-generates props, re-renders, and re-runs QA **only for scene `NN`**, leaving all other scenes and audio untouched.

---

## 9. Phase-by-Phase Implementation Plan

### Phase 1 — Foundation & Guardrails
- **Build:** `package.json`, `tsconfig.json`, `config.yaml`, `schemas.ts`, `config.ts`, `db.ts`, `llm.ts`, `notify.ts`, `cli.ts`, `tests/`.
- **CLI commands:** `doctor`, `status`, `cost`, `resume`, `fix`.
- **Verification gate:**
  - `npm run typecheck` passes cleanly.
  - `npm test` verifies: SQLite caps persist across DB reopen, zero-retry halt writes `failed.json`, Zod schemas reject malformed stage files, `localDay()` uses local timezone.
  - `npm run v4 -- doctor` confirms Node version, `ffmpeg`/`ffprobe` (`libass`), API key presence, and directory permissions.
- **Estimated LLM cost:** **$0.00**.

### Phase 2 — Research, Script & YouTube Packaging
- **Build:** `facts.ts`, `script.ts`, `packaging.ts`, plus zero-spend `fixtures/` for `--mock`.
- **Behavior:**
  - `facts.ts` extracts verifiable atomic claims (optional Tavily web check) into `facts.json`.
  - `script.ts` uses `strong` (`glm-5p3`, 1 call) to write the 8–12 min narration linked to `factIds`, opening directly on the hook (no logo stings) with structural re-engagement beats near minutes 3 and 6.
  - `packaging.ts` runs **before rendering**: generates 5 title angles (`<= 58 chars`), 3 thumbnail concepts (`2–4 words`, complementing not repeating title) rendered via HTML/`sharp` plus a **160 px wide mobile legibility sheet**, verifies first-15s payoff alignment, drafts the SEO description with **source citations from `facts.json`**, and writes 1 pinned comment question.
- **Human gate:** Stops at `approval_script` so you approve facts, script, and winning title/thumbnail before spending render time.
- **Estimated LLM cost:** **~$0.04–$0.10** per real video (**$0.00** in `--mock`).

### Phase 3 — Google Colab Audio & Word-Alignment Worker
- **Build:** `colab_worker.ipynb`, `audio.ts`, `audio-export` and `audio-import` CLI commands, offset-math tests.
- **Behavior:**
  - `audio-export <ep>` writes `audio_job.json` ready to drop into `Drive/v4-queue/<ep>/`.
  - `colab_worker.ipynb` checks `torch.cuda.is_available()`, synthesizes each scene with **Kokoro-82M**, runs **WhisperX** forced phoneme alignment for exact millisecond word timestamps, and writes `out/s01.wav..sNN.wav` + `out/timing.json`.
  - `audio-import <ep> <dir>` verifies every WAV exists, measures exact decoded sample durations, accumulates cumulative offsets (zero drift over 10–15 min), and writes `timing.json`.
- **Note on Colab limits:** Consumer Colab is interactive (no scheduled cron runs); free tier disconnects on idle (~90 min, 12 hr max). Treat it as a one-click batch helper. Optional upgrade later: Pay As You Go ($9.99 / 100 compute units, ~80–93 hrs on T4).
- **Estimated cost:** **$0.00**.

### Phase 4 — Scene Templates, Deterministic Renderer & Visual QA
- **Build:** `templates/theme.css`, `templates/clock.js`, 10 HTML/CSS/SVG/GSAP templates, `scenes.ts`, `render.ts`, `qa.ts`.
- **Deterministic clock contract:** Every template exposes `window.__seek(timeSec)` which pauses and seeks its GSAP master timeline to exact `frameIndex / 30` so captures never drop frames or drift.
- **Templates:**

| Template | Purpose | Typical Props |
| :--- | :--- | :--- |
| `title_hook` | Opening payoff frame (no logo sting) | `headline`, `sub`, `accentTag` |
| `stat_hero` | Single large figure + context | `value`, `unit`, `label`, `factId` |
| `bar_chart` | Animated horizontal/vertical SVG bars | `title`, `bars[]`, `unit`, `factIds[]` |
| `timeline` | Horizontal dated milestones | `title`, `events[]`, `factIds[]` |
| `node_flow` | Box-and-arrow system/mechanism diagram | `nodes[]`, `edges[]`, `highlight` |
| `compare_split` | 2-column vs/tradeoff layout | `leftTitle`, `rightTitle`, `rows[]` |
| `code_focus` | Code block + line highlight + callout | `lang`, `code`, `highlightLines[]` |
| `quote_callout` | Key rule or attributed quote | `quote`, `attribution` |
| `image_kenburns` | Optional B-roll or Google Flow clip slot | `assetPath`, `zoomDir`, `caption` |
| `manim_slot` | Optional external Manim CE 2D MP4 clip | `clipPath`, `label` |

- **QA gate (`qa.ts`):** Checks DOM bounding boxes at 25%, 50%, and 75% of each scene for overflow, viewport clipping, sibling overlap, font sizes below floor (`24 px` body / `18 px` label), and blank/solid frames. Outputs `qa/sNN.png` contact sheets. Optional `--vlm-qa` flag (off by default).
- **Estimated LLM cost:** **~$0.01–$0.04** per video (`fast` tier JSON props only); render cost **$0.00**.

### Phase 5 — FFmpeg Compile, Master & YouTube Publish
- **Build:** `compile.ts`, `publish.ts`, standalone `login` CLI command.
- **Compile & master (`compile.ts`):**
  - Verifies `libass` exists in `ffmpeg-static`.
  - Concatenates scene clips using `filter_complex` with **explicit `-map` flags**.
  - Normalizes audio to `fltp`, 48 kHz, stereo -> `asplit=2` on narration -> `sidechaincompress` with **music as input 1, voice as input 2** -> `loudnorm=I=-14:TP=-1.5`.
  - Optional `.ass` karaoke subtitles using the `ass` filter (not `subtitles`) with cumulative `{\k<cs>}` tags.
  - Updates `packaging.json` with **6–10 auto-generated YouTube chapters** (3–8 min each) from exact `timing.json` timestamps.
  - Final `ffprobe` QC: `1920×1080`, `30 fps`, H.264, stereo audio, duration drift `< 0.5 s`.
- **YouTube publish (`publish.ts`):**
  - Standalone `npm run v4 -- login` saving `v4/data/youtube-token.json`.
  - **Streamed** resumable `videos.insert` (chunks >= 256 KB, never `readFileSync` entire MP4).
  - Supports `publishAt` scheduling, prints a clear reminder on `403` custom-thumbnail rejection (phone-verify channel in YouTube Studio), and clear reminder on `invalid_grant` (move OAuth consent screen to **Production** to eliminate 7-day expiry).
- **Human gate:** Stops at `approval_final` before calling `videos.insert`.
- **Estimated cost:** **$0.00**.

---

## 10. YouTube Strategy & Policy Checklist

- **YPP threshold shift:** New Partner Program applicants need **8,000 watch hours** (up from 4,000) or 20M Shorts views starting **February 1, 2027**. Focus on fewer, deeper, high-retention videos rather than volume.
- **Monetization safety:** Original animated explainers with verified facts and unique scripts pass YouTube's "inauthentic content" rules (which target mass-produced templates, shock stitches, and AI personas giving health/legal/financial/political advice).
- **AI disclosure:** YouTube explicitly exempts clearly animated videos and AI production assistance (outlines, scripts, thumbnails, infographics) from mandatory altered/synthetic content labels.
- **Google Flow role:** Keep Flow optional and manual for 1–3 atmospheric B-roll clips via `image_kenburns`. Do not rely on Flow for diagrams, numbers, or formulas, and avoid fragile web-UI automation.
- **Pre-launch account checklist:**
  1. Phone-verify your YouTube channel in Studio (fixes `thumbnails.set` HTTP `403`).
  2. Switch Google Cloud OAuth consent screen from **Testing** to **Production** (fixes 7-day `invalid_grant` expiry).
  3. Test one `public` or `publishAt` upload (current Google docs state unverified API projects are not locked to `private`—audits gate quota expansion, not visibility).
