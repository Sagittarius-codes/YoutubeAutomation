# LogicWeird v3 — Reels Automation Guide

v3 makes vertical Shorts (1080×1920, 30 fps, ~35–45 s) end to end on your own machine:

> pick a topic → write a hook → write the script → fact-check it → edit it → plan shots →
> generate stills → synthesise the voice → synthesise music and SFX → mix and master →
> render → QC the file → write the title, description and tags → burn a thumbnail

It is **cheap on purpose**. The measured cost of a finished video is roughly **$0.003–0.01**
of LLM tokens; images, voice, music and rendering are all local or free. The hard caps in
`config.yaml` exist because v2's retry storm cost about a dollar a video.

---

## 1. One-time setup

### Requirements

| Thing | Version | Why |
|---|---|---|
| Node.js | 22 or newer | v3 uses `node:sqlite`, which ships inside Node 22+ |
| Disk | ~2 GB free | first run downloads the Kokoro voice model (~90 MB) |
| Network | yes | Fireworks (text), Pollinations (images), Tavily (fact-check) |

### Install

```powershell
cd v3
npm install
```

If npm prints `install-scripts ... not yet covered by allowScripts`, approve them — three
packages need their post-install step to place a native binary:

```powershell
npm install-scripts approve ffmpeg-static sharp onnxruntime-node
npm rebuild ffmpeg-static sharp onnxruntime-node
```

(If `npm install-scripts` is not a command in your npm version, `npm rebuild` alone is
enough. Check with `npx tsx src/main.ts doctor` — it fails loudly if a binary is missing.)

### Credentials

v3 reads the **repo-root** `.env` (one level above `v3/`). Only two keys matter:

```ini
FIREWORKS_API_KEY=fw_...        # text models — required
TAVILY_API_KEY=tvly-...         # fact-checking — optional
```

`LLM_API_KEY` is accepted as an alias for `FIREWORKS_API_KEY`. Without a Tavily key the
fact-check stage still runs, but every claim is marked *unverifiable* instead of being
checked — the video still ships.

### Verify the whole chain

```powershell
cd v3
npm run doctor
```

This makes one real call to each service and checks the local binaries. You want:

```
✓ node / ✓ ffmpeg / ✓ ffprobe
✓ api key / ✓ live text call
✓ image generation
✓ voice synthesis
```

---

## 2. Making videos

### One video

```powershell
cd v3
npm run make
```

You get `v3/data/e006/e006.mp4` plus a thumbnail and the upload metadata. The video code
(`e006`) is allocated automatically and never reused.

### Your own topic instead of a picked one

```powershell
npm run make -- --topic "why bridges have expansion joints"
```

The model sharpens your subject into one narrow, visual, checkable topic. It will not
swap it for something else.

### Five videos — the daily command

```powershell
npm run daily
```

This is what the automation runs. It differs from a plain loop in three ways that matter:

- **It targets a quota, not a count.** If today already produced 5, it exits immediately.
  Run it twice and you still get 5, not 10.
- **One failure never stops the rest.** If video 2 hits a bad model reply, videos 3–5
  still get made. The run reports what succeeded and exits non-zero only if the quota
  was missed.
- **It resumes.** A video that died mid-way (say, a rate-limited image) is picked up from
  its last finished stage instead of re-paying for the script.

```powershell
npm run daily -- --count 3     # a different quota for today
```

### Resuming or re-running a specific video

Every stage writes its result to `v3/data/<code>/<stage>.json`, so a run is resumable.

```powershell
npm run make -- --code e004                    # resume e004 from its last finished stage
npm run make -- --code e004 --from render      # force a re-render only
npm run make -- --code e004 --from qc          # re-check the file, no re-encode
npm run make -- --code e004 --from seo         # rewrite title/description/tags
```

Valid stages, in order:

```
topic → script → verify → shots → images → voice → music → mix → render → qc → seo
```

To change a script before it renders, edit `v3/data/<code>/script.json` (or
`verified.json`) and re-run `--from verify`.

---

## 3. Automating it — five reels every day

### Install the scheduled task

```powershell
cd v3
npm run schedule
```

This registers a Windows Task Scheduler job named **"LogicWeird v3 Daily"** that runs
`v3 daily --count 5` every day at **06:00**, appending to `v3/data/daily.log`.

Pick a different time or quota:

```powershell
npm run schedule -- --time 07:30 --count 5
```

Confirm it exists, or run it right now to test:

```powershell
schtasks /Query /TN "LogicWeird v3 Daily"
schtasks /Run   /TN "LogicWeird v3 Daily"
```

Remove it:

```powershell
npm run unschedule
```

### What the schedule actually needs

- **The PC must be on at the scheduled time.** Task Scheduler does not wake a sleeping
  machine unless you enable *"Wake the computer to run this task"* in the task's
  properties.
- **The task runs whether or not you are logged in**, but Pollinations and Fireworks both
  need network access — so a laptop on a metered hotspot will fail.
- **Each video takes ~10–12 minutes** (most of it is Pollinations' free-tier pacing of
  one image per 45 s, plus a ~4 min render). Five videos is roughly **50–60 minutes**.
  Set the time accordingly; do not schedule it for 06:00 if you shut the machine down at 07:00.
- **A missed day is not backfilled.** If the PC was off, that day simply has no videos.

### The daily log

`v3/data/daily.log` is appended to on every run. When a morning produced fewer videos than
expected, this is the file to read:

```powershell
Get-Content v3\data\daily.log -Tail 60
```

---

## 4. Checking what you have

```powershell
cd v3
npm run status          # every video, its state, and what it cost
npm run cost            # spend broken down by video and stage
```

States you will see:

| State | Meaning |
|---|---|
| `in_progress` | started, not finished — re-run it to resume |
| `qc_passed` | rendered and passed every file check (not yet uploaded) |
| `needs_edit` | rendered, but QC found a problem (usually a short/long duration) |
| `published` | uploaded to YouTube — `publish.json` has the video id and URL |

### The upload pack

For any finished video:

```powershell
npm run v3 -- pack e006
```

It prints the video path, the cover, the thumbnail, the title (with its character count),
the visible snippet, the description, the tags and the hashtags — everything you paste
into YouTube Studio. The description is also written to
`v3/data/e006/description.txt` already ending in the hashtags, so that file is the one to
copy.

| File | Use |
|---|---|
| `e006.mp4` | the video |
| `thumbnail.jpg` | the click image, 1080×1920, title burned on |
| `cover.jpg` | the hero frame without text |
| `description.txt` | description + hashtags, ready to paste |
| `metadata.json` | title, description, tags, hashtags as structured data |

Auto-upload replaces this section — see **4b. Publishing to YouTube** below. Use the pack
when you want to post by hand, or to check what will be uploaded before it goes.

---

## 4b. Publishing to YouTube

v3 can upload for you. It reuses the YouTube login the v2 agent already stored at
`data/youtube-token.json`, so there is no second sign-in.

### One-time check

```powershell
cd v3
node --input-type=module -e "const t=JSON.parse(require('fs').readFileSync('../data/youtube-token.json','utf8')); console.log(t.refresh_token ? 'login ok' : 'no refresh token')"
```

If there is no token, sign in once from the repo root:

```powershell
node agent.mjs login
```

### Upload one reel

```powershell
npm run v3 -- publish e016
```

It uploads the video, sets the title, description (hashtags already appended), tags and
thumbnail, and records the result in `v3/data/e016/publish.json`.

### Upload everything not yet posted

```powershell
npm run v3 -- publish
```

Every reel still in the `qc_passed` state goes up. This is how you clear a backlog. A
successful upload flips the reel to `published`, so running it twice never double-posts.

### Publish automatically every day

```powershell
npm run schedule -- --time 22:00 --count 5
```

`schedule` includes publishing by default. The generated `run-daily.cmd` runs
`daily --count 5 --publish --privacy private`, so the 10 PM task makes five reels *and*
uploads them. Add `--no-publish` to schedule production only.

### Privacy

| Flag | Result |
|---|---|
| *(default)* `--privacy private` | uploaded, visible only to you |
| `--privacy unlisted` | anyone with the link |
| `--privacy public` | visible to everyone |

Find a video's idea for a title before it goes: `npm run v3 -- pack e016`.

### Schedule instead of posting now

```powershell
npm run v3 -- publish e016 --at "2026-12-09T18:00:00Z"
```

> **The API-audit limit is the one thing that can still surprise you.** A Google Cloud
> project that has not passed YouTube's API audit cannot publish public or scheduled
> videos: YouTube forces the upload to **private** and ignores `publishAt`. v3 reports the
> privacy YouTube actually returned, so if you asked for public and the log says private,
> that is why — not a bug. Request the audit at
> https://support.google.com/youtube/contact/yt_api_form, or flip each video to Public in
> Studio until it clears.

---

## 5. Tuning it

Everything lives in `v3/config.yaml`.

### Cost and volume

```yaml
budget:
  credits_usd: 20.00          # total ceiling across all videos
  daily_cap_usd: 0.50         # hard stop for one calendar day
  max_llm_calls_per_video: 10
  max_usd_per_video: 0.12
  max_images_per_video: 14
```

These are **hard stops, not warnings**. When the daily cap is hit the run halts cleanly and
the scheduler's log says so. `daily_cap_usd: 0.50` is roughly 50–150 videos' worth of
tokens at the measured rate, so the cap is there to catch a pathological loop, not normal
use.

### Length and pacing

```yaml
video:
  target_seconds: 35
  min_seconds: 28
  max_seconds: 48
  words_per_second: 2.8
```

The word budget is derived from these: `min_seconds × wps` to `target_seconds × wps`.
Raise `words_per_second` if the voice sounds rushed at your chosen speed.

### Voice

```yaml
voice:
  speed: 0.98
  default_voice: af_heart
```

Hear a voice before committing to it:

```powershell
npm run v3 -- preview voice af_heart af_bella am_michael --text "Your sample line here."
```

The samples land in `v3/data/voice-preview/`. Play them and change `default_voice`.

### Images

```yaml
images:
  provider: pollinations
  min_seconds_between: 46      # free tier: 1 image / 45 s / IP
  crop_bottom_fraction: 0.08   # crops Pollinations' watermark band
```

Pollinations is free but paced. If you have a paid image provider, this is the file to
change (`v3/src/images.ts`); keep the `provider` string honest, because the QC stage
refuses to pass any asset whose provider looks like a mock.

---

## 6. How the pipeline stays honest

These are the guarantees built into v3, and the reason to trust a `qc_passed` file:

- **No mock assets can reach a video.** `assertNoMockAssets` throws if any image's provider
  is `mock`, `fallback` or `placeholder`. v2 shipped a mock voice generator that silently
  replaced real speech; it is deleted and must not come back.
- **Every stage is bounded.** At most 10 LLM calls per video, one repair per JSON parse,
  no stage-level retry loops.
- **QC decodes the actual file.** Resolution, fps, codec, audio track, duration drift,
  loudness to ±2 LUFS, true peak, and frame-to-frame motion are all measured from the MP4,
  not assumed.
- **The thumbnail is designed, not a frame.** The title is burned on at a size fitted to
  the frame, above the bottom third where YouTube's UI covers it.

---

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `No Fireworks key` | `.env` missing or in the wrong place | It goes at the repo root, one level above `v3/` |
| `doctor` fails on ffmpeg/ffprobe | install scripts were blocked | `npm rebuild ffmpeg-static sharp onnxruntime-node` |
| `Daily cap reached` | the hard budget stop | Wait for tomorrow, or raise `budget.daily_cap_usd` |
| `LLM call cap reached for this video` | a stage looped | Check the log; raise `max_llm_calls_per_video` only if you trust the cause |
| Images crawl | Pollinations free tier is 1/45 s | Expected. Fewer photo shots, or a paid provider |
| Video is `needs_edit` | QC duration drift > 1.5 s | Usually a script far off the word budget; check `script.json` |
| Scheduled task made nothing | PC asleep/off, or no network | Check `v3/data/daily.log`, then `schtasks /Run` to test |
| `--count must be a whole number` | typo in the flag | Use `--count 5` |

### A clean restart

```powershell
Remove-Item v3\data\e006 -Recurse -Force   # one video
Remove-Item v3\data\v3.db                  # the whole ledger (spend history included)
```

Deleting `v3.db` resets the daily spend accounting, so only do it if you mean to.
