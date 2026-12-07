<div align="center">

![Bitsnlogic Content Agent](assets/banner.svg)

<br/>

[![Typing SVG](https://readme-typing-svg.demolab.com?font=Fira+Code&weight=600&size=18&duration=3000&pause=1000&color=38BDF8&center=true&vCenter=true&width=760&lines=Research+Outliers+in+Any+Genre+%E2%86%92+Tag+the+Genre;Write+on+a+Retention+Skeleton+%E2%86%92+Critique+Every+Line;Design+Each+Shot+%E2%86%92+Mix+Voice+Music+SFX;Approve+on+the+Dashboard+%E2%86%92+Schedule+%E2%86%92+Learn+by+Genre)](https://git.io/typing-svg)

<br/>

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)
![LLM](https://img.shields.io/badge/LLM-Fireworks_|_OpenAI_compatible-FF6B00?style=for-the-badge)
![Playwright MCP](https://img.shields.io/badge/Playwright-MCP_Browser-2EAD33?style=for-the-badge&logo=playwright&logoColor=white)
![YouTube API](https://img.shields.io/badge/YouTube-Data_%26_Analytics_API-FF0000?style=for-the-badge&logo=youtube&logoColor=white)
![Approval](https://img.shields.io/badge/Approval-Local_Dashboard-38BDF8?style=for-the-badge)

</div>

---

## Overview

**Bitsnlogic Content Agent** is an end-to-end, autonomous YouTube Shorts / Reel creation pipeline with three jobs done properly:

1. **Find what is actually viral** — in any genre, not just tech. Twelve genre packs (psychology, money, survival, history, science, health, space, animals, tech, food, geography, business) are searched every run; each outlier is tagged with its genre, and the strategy agent is free to switch to whichever genre is hot that week.
2. **Write for retention, then critique it** — every script is built on a fixed retention skeleton (hook → stakes → escalation → pattern interrupt → mechanism → payoff → twist → loop). A separate retention editor then scores hook, retention, payoff, rewatch and share, and rewrites only the weak lines (never adding facts).
3. **Make it look and sound produced** — four art-directed looks, six-to-ten designed shots per video with micro-cuts and karaoke word timing at 30 fps, plus a real soundtrack: neural voice, a synthesised music bed ducked under it, SFX on every cut and payoff, and a mastered stereo mix at -14 LUFS.

Then it shows the video on a local dashboard for one-tap approval, schedules the YouTube upload, replies to comments, and evaluates performance 3 days later — feeding both the lesson bank and the genre engine.

> **Full Setup Manual:** See [`WORKFLOW_SETUP_GUIDE.pdf`](WORKFLOW_SETUP_GUIDE.pdf) or [`SETUP.md`](SETUP.md) for step-by-step instructions.
>
> **v3 Reels pipeline:** [`v3/GUIDE.md`](v3/GUIDE.md) — the lean, cheap Shorts engine, including how to run five reels a day automatically.

---

## Entire Workflow Diagram

```mermaid
flowchart TD
    Start(["Daily Trigger (06:00) or node agent.mjs run"]) --> R1

    subgraph Discovery ["1. Research & Strategy"]
        R1["1. Research Agent<br/>Browser (Chrome MCP) or YouTube Data API<br/>Searches every watched genre<br/>Tags each outlier with its genre"]
        R2["2. Hook Agent<br/>Extracts the mechanic, not the words<br/>into data/hook-bank.json"]
        R3["3. Strategy Agent<br/>Picks genre + topic + format<br/>by real outlier strength"]
        R1 --> R2 --> R3
    end

    subgraph Writing ["2. Script, Verification & Critique"]
        S1["4. Script Agent<br/>Retention skeleton, 9-14 lines<br/>beat map for the renderer"]
        S2["5. Fact Check Agent<br/>Web-searches every factual claim"]
        S3{"Major flag?"}
        S4["6. Critique Agent<br/>Scores hook / retention / payoff<br/>rewatch / share; rewrites weak lines"]
        S5{"Score >= 7?"}
        S1 --> S2 --> S3
        S3 -- "Yes (up to 2 rewrites)" --> S1
        S3 -- "No / Passed" --> S4 --> S5
        S5 -- "No (up to 2 rounds)" --> S4
        S5 -- "Yes" --> ST["7. Style Agent<br/>Picks the look this genre performs in"]
    end

    R3 --> S1

    subgraph Production ["3. Video Production & QA"]
        V1["8. Video Agent<br/>Word-timed scenes, micro-cuts, 30 fps<br/>+ synthesised music and SFX mix"]
        V2["9. Frame Check Agent<br/>Decodes the MP4, checks streams,<br/>duration and stereo audio"]
        V3["10. Cover & Caption Agent<br/>Title, description, tags,<br/>pinned comment & cover frame"]
        V1 --> V2 --> V3
    end

    ST --> V1

    subgraph Gate ["4. Human Approval & Publish"]
        A1["11. Approval Agent<br/>Shows video/cover on the local dashboard"]
        A2{"Creator Decision"}
        A3["Apply Edit & Re-render MP4"]
        P1["12. Publish Agent<br/>Uploads & schedules on YouTube"]
        A1 --> A2
        A2 -- "Edit requested" --> A3 --> A1
        A2 -- "Approved (ok)" --> P1
    end

    V3 --> A1

    subgraph Feedback ["5. Post-Publish Loop (30-min Tick)"]
        T1["13. Reply Agent<br/>Drafts/posts replies in your voice"]
        T2["14. Analytics Agent (Day +3)<br/>Views, likes, shares, subs<br/>vs channel normal, per genre"]
        T3{"Performance?"}
        T4["15a. Remix Agent (Hit >= 3x)<br/>3 new hooks & a queued remake"]
        T5["15b. Lesson Agent (Flop <= 0.5x)<br/>Saves a rule to data/lessons.json"]
        P1 --> T1
        P1 --> T2 --> T3
        T3 -- "Hit" --> T4 --> R3
        T3 -- "Flop" --> T5 --> R3
    end
```

---

## Pipeline Stages

| # | Agent | What It Does | Requirement |
|---|-------|--------------|-------------|
| 1 | **Research** | Opens YouTube in Chrome (or uses `YT_API_KEY`) and finds Shorts outliers (`views >= 2.5x` channel median, at least 250k views). Searches every genre in the rotation plus the explorer genres, tags each outlier with the genre pack it matches, and drops things this pipeline cannot make (vlogs, gameplay, music, news). | Chrome (or `YT_API_KEY`) |
| 2 | **Hooks** | Extracts the *mechanic* behind each opening (information gap, threat to viewer, status reversal, impossible number) into a reusable, genre-agnostic `data/hook-bank.json`. | LLM API key |
| 3 | **Strategy** | Picks today's genre, topic, format and hook type using real outlier strength, our own performance and the genre leaderboard. Genres are no longer fixed. | LLM API key |
| 4 | **Script** | Writes a 9–14 line, 88–112 word script (~34 s) on the retention skeleton. Returns a beat map (`hook`, `stakes`, `escalate`, `interrupt`, `mechanism`, `payoff`, `twist`, `loop`) that drives layouts and audio. | LLM API key |
| 5 | **Fact Check** | Web-searches every claim; a major flag sends the script back for up to 2 rewrites. | LLM API key |
| 6 | **Critique** | A ruthless retention editor scores hook, retention, payoff, rewatch and share out of 10, then rewrites only the weak lines. It may not add facts or grow the word budget; up to 2 rounds. | LLM API key |
| 7 | **Style** | Rotates the four looks (`neon-noir`, `data-grid`, `cinema-warm`, `paper-ink`) and prefers the ones the chosen genre performs in. | `config.json` |
| 8 | **Video** | Renders in-repo: per-line Kokoro voice → word-level timing → designed shots with micro-cuts drawn at 30 fps → H.264 segments → synthesised music bed + SFX, ducked and mastered to -14 LUFS, muxed as stereo AAC. | Chrome + ffmpeg |
| 9 | **Frame Check** | Decodes the MP4 and verifies H.264, stereo AAC, duration and file size. | nothing |
| 10 | **Cover & Caption** | Creates the title, description, tags, pinned comment and a cover frame from the best line. | LLM API key |
| 11 | **Approval** | Shows the video/cover on the local dashboard with **Approve / Edit** (state in `data/approvals/<ep>.txt`). | Nothing extra |
| 12 | **Publish** | Uploads the Short scheduled for `publish.postTime`. | YouTube OAuth |
| 13 | **Reply** | Drafts (or auto-posts) replies in your voice; keyword comments get your `guideLink`. | YouTube OAuth |
| 14 | **Analytics** | Evaluates views, likes, shares and subs gained 3 days after posting vs. your channel normal, and records the result against that video's genre. | YouTube OAuth |
| 15 | **Lesson / Remix** | Hits (`>= 3x`) generate 3 remix hooks; flops (`<= 0.5x`) write a rule to `data/lessons.json`. | LLM API key |

---

## Genres

`config.json` → `genres.packs` is the catalogue. Each pack carries its own niche, audience, tone, voice, music mood, preferred looks, formats, hook styles, searches and topic keywords.

```jsonc
"genres": {
  "mode": "rotate",          // rotate | score | fixed
  "weightByPerformance": true,
  "fixed": "",               // used when mode is "fixed"
  "order": ["psychology", "money", "survival", "history", "..."],
  "explore": 2               // extra genres researched each run
}
```

- **rotate** — cycle the order. A run's genre is the next one after the last video we published.
- **score** — pick the genre with the best measured average multiple, with forced exploration so a new genre is not starved.
- **fixed** — always the same pack.

Research tags every outlier with its genre via the pack keywords, so a psychology video that is exploding can win the day even when it is a money week. Analytics writes each result into `data/genre-performance.json`, and `node agent.mjs status` plus the strategy prompt read that leaderboard.

To add a genre, copy a pack in `config.json`, change `id`, `label`, `niche`, `searches`, `keywords`, `voice`, `mood` and `looks`, and add the id to `genres.order`. `blockKeywords` in `research` is the permanent "we cannot make this" list.

---

## Video & Audio

**Visuals** (`lib/scene.mjs`)
- Four looks with their own palettes, textures and type treatment.
- A 30+ prop library covering every genre (brain, heart, dna, money, scales, mask, rocket, flame, bomb, leaf, map, clock…), chosen from the line's words.
- Layouts that add information instead of repeating the caption: **hero**, **big number** (animated count-up), **split** (two contrasting props with a BUT/VS badge) and **quote**.
- Micro-cuts inside a line (wide → macro → pan) that land on word boundaries, whip streaks between shots, and a payoff shock ring behind the art.
- Karaoke captions: the spoken word lights up in the accent colour, said words stay bright, upcoming words are dimmed. Emphasis words get the second accent.
- Progress bar, beat chip ("THE TWIST", "THE ANSWER") and safe-area-respecting text block.

**Audio** (`lib/music.mjs`, `lib/mix.mjs`, `lib/render.mjs`)
- Kokoro voice per line, with a genre-specific default voice, silence trimming, de-essing, presence EQ, compression and level matching.
- A music bed synthesised from scratch per mood (`dark`, `curious`, `uplift`, `epic`): drums, sub bass, pad and arp at that mood's tempo and key. No downloads and no licensing.
- SFX on every cut and payoff: whooshes, impacts, risers, drops and a closing shimmer.
- Sidechain ducking of the bed under the voice, then a soft limiter and loudness normalisation to **-14 LUFS / -1 dBTP**, stereo 48 kHz AAC at 192 kbps.
- Drop your own licensed tracks in `assets/music/<mood>/` (mp3, wav, m4a, ogg, flac) and they are used instead of the synth bed.

All of it is configurable in `config.json` → `video` (`sampleFps`, `crf`, `audio.music`, `audio.sfx`, `audio.master`).

---

## Quick Start

### 1. Prerequisites
- **Node.js** `v18+` (`v22` recommended)
- **An LLM API key** — Fireworks by default (OpenAI-compatible, tool calling, pay per token). Any OpenAI-compatible endpoint works; free tiers and local Ollama are listed as comments in `.env`
- **ffmpeg** — installed by `npm install` (`ffmpeg-static`), nothing to download by hand
- **Google Chrome** — used for browser research and for drawing the video frames
- **Optional companion engine** — a `tech-shorts` checkout, only if you set `video.project` in `config.json`

### 2. Install & Configure
```bash
git clone https://github.com/Amanshakya-code/BitsLogicReelAutomation.git
cd BitsLogicReelAutomation
npm install
```

Edit `.env` with your optional credentials (never commit `.env` or `data/`):
- **YouTube (`YT_API_KEY`, `YT_CLIENT_ID`, `YT_CLIENT_SECRET`):** Create a project in [Google Cloud Console](https://console.cloud.google.com), enable **YouTube Data API v3** and **YouTube Analytics API**, add yourself as an OAuth test user, and run:
  ```bash
  node agent.mjs login
  ```
- **Approval (no bot needed):** press Approve in the dashboard (`node agent.mjs dashboard`), or from the terminal: `node agent.mjs approve e41`, and ask for changes with `node agent.mjs edit e41 "what to change"`. Set `NOTIFY_WEBHOOK_URL` for a Discord/Slack ping.

---

## CLI Commands

| Command | Description |
|---------|-------------|
| `node agent.mjs dashboard` | Launch the live node-graph dashboard at `http://127.0.0.1:4777` |
| `node agent.mjs status` | Brain, keys, approvals waiting on you, and last run log |
| `node agent.mjs plan` | Run `research` → `critique` only (no video render; fast & cheap test) |
| `node agent.mjs run` | Run the full pipeline (automatically resumes if interrupted) |
| `node agent.mjs step <name>` | Re-run a single stage (`research`, `script`, `critique`, `video`, `framecheck`, `cover`, `publish`, etc.) |
| `node agent.mjs approve <eNN>` | Approve an episode (same as the dashboard button) |
| `node agent.mjs edit <eNN> "note"` | Ask for a change to an episode before it publishes |
| `node agent.mjs models` | List the models your API key can call |
| `node agent.mjs research` | Run Chrome research on its own (no LLM) |
| `node agent.mjs tick` | Publish approved videos, process replies, and run 3-day analytics |
| `node agent.mjs schedule` | Register Windows Task Scheduler jobs (`06:00` daily run + 30-min `tick`) |

---

## Project Structure

```text
├── agent.mjs                  # CLI entry point & pipeline runner
├── agents.mjs                 # Implementations for all 15 workflow agents
├── config.json                # Genre packs, research, script, video & publish settings
├── .env                       # Your credentials (git-ignored)
├── WORKFLOW_SETUP_GUIDE.pdf   # Detailed PDF setup manual
├── SETUP.md                   # Quick markdown setup reference
├── assets/
│   ├── banner.svg             # Animated pipeline header SVG
│   └── music/<mood>/          # Optional licensed music (overrides the synth bed)
├── lib/
│   ├── genres.mjs             # Genre packs, rotation/performance pick, outlier tagging
│   ├── scene.mjs              # Looks, props, layouts, karaoke timing and the seek engine
│   ├── music.mjs              # From-scratch music beds and the SFX kit
│   ├── mix.mjs                # Timeline mix, ducking, limiter, WAV I/O
│   ├── render.mjs             # Speech, frames, segments, soundtrack, mux, verification
│   ├── tts-kokoro.mjs         # Local Kokoro voice (offline, no key)
│   ├── tts.ps1                # Windows SAPI fallback voice
│   ├── research-browser.mjs   # Chrome research: reads YouTube directly (no LLM)
│   ├── dashboard.html         # Live node-graph UI
│   ├── dashboard.mjs          # Local dashboard HTTP server (port 4777)
│   ├── llm.mjs                # OpenAI-compatible client + the tool loop
│   ├── store.mjs              # JSON state store
│   ├── notify.mjs             # Local approval + notification
│   └── youtube.mjs            # YouTube Data API v3, OAuth & Analytics client
├── tools/
│   └── voice-samples.mjs      # Render the current script in several Kokoro voices
└── prompts/                   # Editable markdown prompts for each agent
    ├── caption.md
    ├── critique.md
    ├── factcheck.md
    ├── hooks.md
    ├── lesson.md
    ├── remix.md
    ├── reply.md
    ├── research.md
    ├── script.md
    └── strategy.md
```

---

## Important Limitations

- **Unverified Google Cloud Projects:** YouTube API uploads from an unverified project are locked to **Private** until you pass Google's free [YouTube API Audit](https://support.google.com/youtube/contact/yt_api_form). Until then, flip uploaded videos to Public/Scheduled manually in YouTube Studio.
- **Platforms:** YouTube Shorts is supported; Instagram Reels and TikTok publishing are not yet implemented.
- **No YouTube DMs:** Keyword triggers (e.g., `AGENT`) reply publicly with your configured `guideLink`.
- **Reply Safety:** `reply.autoPost` defaults to `false` (replies are drafted to `data/reply-drafts.json`).
- **Music** is synthesised locally so it is safe to publish; if you add your own tracks, make sure you have the licence.
- **Render time** is roughly 2–4 minutes per video at 30 fps, all local and token-free.
