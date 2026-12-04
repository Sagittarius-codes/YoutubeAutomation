# LogicWeird Engine v2

Production pipeline for up to five YouTube Shorts per day from one channel: weekly planning,
retention-edited scripts, claim-level fact-checking, generated imagery and stock, local voice,
Remotion composition, automated QC, batch review, scheduled publishing and a learning loop.

Runs on Windows 10/11, macOS or Linux, Node 22+, CPU only. It lives in `shorts-engine/`; the v1
files at the repository root are untouched until v2 passes the Phase 5 acceptance.

## Quick start (Windows)

```powershell
cd shorts-engine
npm install
copy .env.example .env      # then fill in the keys you have
npm run engine -- doctor    # what works and what is missing
npm run engine -- plan --mock
npm run engine -- produce -n 1 --mock
npm run engine -- review    # http://127.0.0.1:4177
```

`npm run engine -- <command>` is the same as `npx tsx src/core/cli.ts <command>`.

`--mock` uses fixtures, synthetic voice, procedural stills and costs nothing. Rendering still uses
Remotion, so the produced MP4, audio and QC checks are real.

## Commands

| Command | What it does |
| --- | --- |
| `engine doctor` | Node, ffmpeg, Remotion, keys, channel handle, OAuth |
| `engine status` | videos by state, open briefs, spend |
| `engine cost` | spend per stage, per video, per day, projection |
| `engine plan [--mock]` | weekly research, hook bank, 35 briefs |
| `engine produce -n 2 [--stage script] [--mock]` | plan if needed, then produce to review |
| `engine step <stage> <code> [--mock]` | re-run one stage for a video |
| `engine review [--port 4177]` | local batch review UI |
| `engine publish` | fill slots and write Studio queue packs (or upload in API mode) |
| `engine learn [--report] [--mock]` | snapshots, scores, experiments, lessons |
| `engine learn --import <csv>` | import a YouTube Studio CSV |
| `engine experiment <variable> <armA> <armB>` | one-variable experiment |
| `engine find <code\|yt-id\|title>` | look up a video |
| `engine daemon [--mock]` | production, publishing and learning loops |

Stages: `script`, `factcheck`, `director`, `assets`, `render`, `qc`.

## Configuration

- `config/engine.yaml` — channel, models, prices, budget, video, publish slots, variation, learning.
  Every value can be overridden with `ENGINE_<PATH>__<KEY>`, for example
  `ENGINE_BUDGET__DAILY_CAP_USD=2`.
- `config/niche.yaml` — niche, four series, seed channels, blocked topics, banned phrases.
- `config/skins/*.yaml` — palette, type, captions, overlays, safe areas, music/SFX palettes.
- `config/structures/*.yaml` — S1–S5 beat orders with word shares.
- `prompts/*.md` — versioned prompts with `## SYSTEM` and `## USER` blocks.
- `assets-library/music/music.json`, `assets-library/sfx/sfx.json` — licensed libraries. Empty
  libraries fall back to in-house CC0 synthesis (see `DECISIONS.md`).

Keys live in `.env` (never committed): `FIREWORKS_API_KEY`, `PEXELS_API_KEY`, `SEARCH_API_KEY`,
`SEARCH_PROVIDER`, `YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_API_KEY`, `NOTIFY_WEBHOOK_URL`.
If `FIREWORKS_API_KEY` is absent, the loader falls back to the repository-root `.env` and its
`LLM_API_KEY`.

## Pipeline

```
weekly  planner: API outliers + yt-dlp transcripts -> hook bank -> 35 briefs -> slots
daily   writer: angle -> 3 hooks -> judge -> script -> judge (<=2 rewrites) -> originality gate
        factcheck: claims -> search -> verdicts (fail closed, cut or rewrite)
        director: shot list with rule enforcement (heroes, stock cap, motion, transitions)
        assets: FLUX / Pexels (licence records) / Kokoro per-line chain / music / SFX / mix
        render: Remotion 1080x1920 30fps, loudness -14 LUFS / -1 dBTP, contact sheet
        qc: duration, streams, loudness, silence, black/frozen, captions, hook, similarity,
            variation, factcheck, internal code, metadata, safe area
        review: localhost batch UI (approve / reject / edit / approve-all)
publish slots -> data/queue/<date>/<code>/ + schedule.csv (Studio) or YouTube API
learn   24h/72h/7d/28d snapshots -> composite score -> UCB1 bandit -> experiments -> lessons
```

State lives in SQLite (`data/engine.db`), WAL mode, with per-video scripts, claims, shots, QC and
cost ledger. Stages are idempotent and resumable; a crash leaves the video in its last completed
state. `data/` is gitignored.

## Tests

```bash
npm test                       # unit + mock integration (fast-ish, no render)
RENDER_TEST=1 npm test         # adds the 3 second golden Remotion render
npm run typecheck
```

Coverage: similarity, variation rules, bandit, scoring, slots/time zones, word budgets, policy
lint, manifest schema, SFX, brand scan, a full mock production line to ASSETS_READY, and score
computation from a 7-day snapshot.

## Owner tasks before real production

1. Confirm the channel handle in `config/engine.yaml` (`channel.handle`) and that you own it.
2. Add Fireworks, Pexels and search API keys to `.env`; confirm model ids and prices (VERIFY).
3. Install `yt-dlp` and put it on `PATH` for real outlier transcripts (optional).
4. Curate 15–30 seed channels in `config/niche.yaml`.
5. Add at least 12 licensed tracks per mood with licence records in `music.json`, plus SFX.
6. Set the audience time zone and review the five slots.
7. Start the YouTube API audit request; until it passes, keep `publish.mode: studio_queue`.

## Verified so far

- `tsc --noEmit` clean; 16 unit/integration tests pass; golden Remotion render passes.
- One video (`e001`) produced end to end in mock mode: 32.5 s, 1080x1920 h264 + stereo AAC,
  -14.1 LUFS / -1.4 dBTP, all 14 QC checks passing, review UI and queue pack exercised.
- Not yet verified: real Fireworks/Pexels/search calls, real Kokoro voice listening test, licensed
  music library, yt-dlp transcripts, YouTube upload (needs audit), and the owner's visual/quality
  review of a real (non-mock) render.
- Mock-mode drills now also verified: publish (queue pack + schedule.csv), learn (snapshots + score
  + experiments), and daemon startup.
