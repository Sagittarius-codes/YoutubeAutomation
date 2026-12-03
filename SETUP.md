# Bitsnlogic Content Agent

This is the Instagram content agent from the reel, rebuilt for your YouTube Shorts channel.
It runs every morning by itself. It finds outliers in any genre, writes and fact-checks a
script, has a retention editor critique it, builds the video with a designed visual and audio
engine, checks the file, writes the title, and asks you on your phone. When you approve, it
schedules the upload. It also replies to comments, and three days later it judges the video
and learns from it - including which genre actually performed.

## The flow (same as the reel)

| # | Agent | What it does | Needs |
|---|-------|--------------|-------|
| 1 | Research | Opens YouTube in its own Chrome window, reads the Shorts tabs and view counts directly, and keeps the outliers (views ≥ 2.5× that channel's normal, at least 250k views). It searches every genre in the rotation, tags each outlier with its genre, and discovers new channels. Screenshots show up on the dashboard | nothing (Chrome) |
| 2 | Hook | Works out how each outlier starts and saves a reusable hook to `data/hook-bank.json` | – |
| 3 | Strategy | Looks at outlier strength, the genre leaderboard, the content map and lessons, then picks today's genre, topic, format and hook type | – |
| 4 | Script | Writes a 9-14 line, 88-112 word script (~34 s) on the retention skeleton: hook, stakes, escalation, interrupt, mechanism, payoff, twist, loop | – |
| 5 | Fact check | Web-searches every claim. A major flag sends the script back for a rewrite (up to 2 times) | – |
| 6 | Critique | A retention editor scores hook, retention, payoff, rewatch and share, then rewrites only the weak lines (no new facts, up to 2 rounds) | – |
| 7 | Style | Rotates four looks (neon-noir, data-grid, cinema-warm, paper-ink) and prefers the ones this genre performs in | – |
| 8 | Video | Renders `eNN` in this repo: word-timed shots with micro-cuts at 30 fps, then a stereo soundtrack with a synthesised music bed, SFX and loudness mastering (~4 min) | – |
| 9 | Frame check | Decodes the finished MP4 and checks duration, H.264, stereo AAC and file size | – |
| 10 | Cover + caption | Title, description, tags, pinned comment, and a cover still taken from the best line | – |
| 11 | Approval | Shows you the video on the local dashboard with Approve / Edit. If you ask for an edit, it applies it and re-renders | Nothing (dashboard / CLI) |
| 12 | Publish | Uploads to YouTube scheduled for `postTime`. YouTube makes it public at that time | YouTube login |
| 13 | Reply | Drafts (or posts) replies in your voice. A comment with the keyword gets the guide link | YouTube login |
| 14 | Analytics | Checks each video after 3 days: views, shares, likes, subs gained, compared with your normal - and records it against that video's genre | YouTube login |
| 15 | Lesson / Remix | A hit gets 3 new hooks and is queued for a remake. A flop gets one lesson in `data/lessons.json`, which every later script must obey | – |

## Setup (about 20 minutes, one time)

1. **LLM + browser**: put a Fireworks key in `.env` as `LLM_API_KEY` (or any OpenAI-compatible provider — free options are in the comments of `.env`), then run `node agent.mjs models` to see what your key can call. Research uses your installed Google Chrome through Playwright; there is nothing to sign in to.
2. **YouTube**: go to https://console.cloud.google.com, create a project, then:
   - enable **YouTube Data API v3** and **YouTube Analytics API**
   - Credentials → **API key**, which goes into `.env` as `YT_API_KEY`
   - OAuth consent screen: External, add yourself as a **test user**
   - Credentials → **OAuth client ID → Desktop app**, which gives `YT_CLIENT_ID` and `YT_CLIENT_SECRET`
   - then run `node agent.mjs login` and sign in with the Bitsnlogic account
3. **Approval**: nothing to set up. Press Approve in the dashboard (`node agent.mjs dashboard`)
   or run `node agent.mjs approve e41`. Ask for changes with
   `node agent.mjs edit e41 "make the hook punchier"`. `NOTIFY_WEBHOOK_URL` gives you a phone ping.
4. **Genres (the important one)**: `config.json` → `genres.packs` is the catalogue and `genres.order` is the rotation. Use `genres.mode: "score"` to let measured performance pick the genre, or `"fixed"` with `genres.fixed` to stay in one. Each pack has its own searches, keywords, voice and music mood, so the pipeline stops being a tech-only channel without any code change. `research.channels` is optional for channels it should always check; discovered channels go into `data/discovered-channels.json` (set `"keep": false` to drop one).
5. **Schedule**: `node agent.mjs schedule` adds two Windows tasks: the daily run at 06:00 and a tick every 30 minutes. The PC has to be on (or asleep with wake timers allowed).

## Commands

```
node agent.mjs dashboard     live node-graph view at http://127.0.0.1:4777 (click any node)
node agent.mjs status        what's connected, last run log
node agent.mjs plan          research → fact-checked script only (cheap, ~$0.20)
node agent.mjs run           full pipeline (resumes if a step failed)
node agent.mjs step video    re-run one agent (today's run, or the newest run with a script)
node agent.mjs step video 2026-12-03   ...or a specific run
node agent.mjs approve e41   approve (same as the dashboard button)
node agent.mjs edit e41 "…"  ask for a change before it posts
node agent.mjs models        what models your key can call
node agent.mjs tick          publish if approved + replies + analytics
```

All state lives in `data/`: the hook bank, content map, lessons, posted list, one file per daily run, and reply drafts.
All prompts are in `prompts/*.md`, so you can edit them without touching code.

## Important limits (read before relying on it)

- **YouTube API uploads from an unverified Google project are locked to Private.** Until your
  project passes Google's API audit (a free form, takes a few weeks), the agent can upload, but
  you have to switch each video to Public or Scheduled in Studio yourself. Request the audit at
  https://support.google.com/youtube/contact/yt_api_form
- **Instagram Reels** need an Instagram Business/Creator account linked to a Facebook Page, plus
  a Meta app (Graph API `content_publish`). Instagram also needs the video at a public URL.
  This isn't built yet.
- **TikTok** Content Posting API: until the app passes TikTok's audit, posts are private only. This isn't built yet.
- **YouTube has no DMs**, so "DM the guide to everyone who comments" becomes a reply that contains the guide link.
- Rendering happens locally in about 2-4 minutes and uses no tokens at all; the voice is Kokoro, downloaded once (~90 MB) and then offline. A genre pack can set its own voice, or set the default in `config.json` → `video.tts.kokoro.voice` and compare options with `node tools/voice-samples.mjs`.
- Music and SFX are synthesised locally, so every video is safe to publish. To use your own licensed tracks, drop files in `assets/music/<mood>/` (`dark`, `curious`, `uplift`, `epic`) and they replace the synth bed.
- Replies are **drafted, not posted**, until you set `reply.autoPost: true`.
