# Decisions

Recorded choices where the specification left room or a dependency needed replacing.

## Branding rename
v1 used the old brand name (see section 27.1). v2 uses **LogicWeird everywhere**, read from
`channel.name` in `config/engine.yaml`; the package/CLI name is `logicweird-engine` / `engine`.
The old name survives only in this file and in the untouched v1 files at the repository root.

## State store: `node:sqlite` instead of `better-sqlite3`
The spec lists better-sqlite3. Node 22+ ships `node:sqlite` with `DatabaseSync`, the same SQLite
engine and WAL support, with no native build step on Windows. Using it avoids node-gyp and ABI
breakage on the owner's laptop. The schema in section 7 is unchanged; columns added after v1 of the
schema are applied by idempotent `ALTER TABLE` guards in `src/core/db.ts`.

## Music: licensed library first, synthesised bed as fallback
`assets-library/music/music.json` is read when tracks exist (with licence, source URL and
attribution). The owner curates the licensed library (open item 5). Until then, `resolveMusic()`
generates a CC0 bed per mood so offline runs and tests still produce real audio; the licence record
says "CC0 (generated in-house)". SFX behave the same way via `assets-library/sfx/sfx.json`.

## Alignment: estimator, no paid Whisper by default
Word timings use the v1 syllable-weight estimator over the measured per-line voice duration. The
Whisper model id is configured (`models.whisper`) for a later upgrade, but the default path spends
nothing. Estimated drift is bounded by per-line synthesis and was checked against line durations.

## Fonts
Skins name Google fonts with a system fallback (`skin.typography.fallback`). The composer does not
download fonts, so renders work offline; callers can install the named fonts on the machine for a
closer match.

## Offline placeholder art
`--mock` writes deterministic procedural stills into the image cache. They carry fine grain so
motion-based QC checks are meaningful. Real runs use Fireworks FLUX (`image_hero` dev for the hook
and payoff, `image_fill` schnell elsewhere) with cache, seeds and perceptual-hash QC.

## Remotion asset delivery
Remotion's Chromium cannot load `file://` images. Before each render, assets are copied into
`data/remotion-public/v<code>/` and referenced through `staticFile()`. The folder is prefixed so the
internal code never appears as a standalone token in manifest path text.

## Motion floor
`freezedetect` flagged 0.4 s stretches on smooth stills. Every composition now has a 1% breathing
zoom plus an oscillating light sweep, so every frame changes while the look stays cinematic. QC
enforces `freezedetect=n=0.003:d=0.4` with zero hits.

## Slots and time zones
Slot times are wall-clock times in `channel.audience_tz`; `toUtcIso()` converts them without a
timezone library. Jitter is ± `publish.jitter_minutes`, rounded to the minute.

## Model ids and prices
Model ids and prices in `config/engine.yaml` come from the specification and must be confirmed
against Fireworks before the first paid run (rule VERIFY). The cost ledger measures real spend from
the first call, and the budget guard throttles on measured spend, so a wrong price only affects the
projection, not the guard.

## Environment files
`shorts-engine/.env` is the v2 file. If `FIREWORKS_API_KEY` is absent, the loader also reads the
repository-root `.env` and maps `LLM_API_KEY` to `FIREWORKS_API_KEY` so the owner does not have to
duplicate the existing key. Secrets are never logged or written to the database.
