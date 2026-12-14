// Copies finished reels from the worktree into the main checkout under fresh codes.
//
// Why codes are remapped rather than reused: both checkouts allocate codes from their
// own database, so the worktree's e001 is a different video from main's e001. Copying
// the folder alone would leave a duplicate code pointing at the wrong video, and the
// manifest and mp4 filename embed the code, so both are rewritten here.
//
// Run from the repo root (the checkout you want the reels to land in):
//   node scripts/copy-reels.mjs [--dry]

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const MAIN = process.cwd();
const WORKTREE = path.resolve(".claude/worktrees/v3-reels-automation-guide-f693bd");
const DRY = process.argv.includes("--dry");

/** Only the finished reels; the half-built folders are deliberately skipped. */
const SOURCES = ["e001", "e004", "e005", "e006", "e007", "e008"];

const mainData = path.join(MAIN, "v3", "data");
const wtData = path.join(WORKTREE, "v3", "data");
if (!existsSync(wtData)) throw new Error(`worktree data not found at ${wtData}`);

const { DatabaseSync } = await import("node:sqlite");
const mainDb = new DatabaseSync(path.join(mainData, "v3.db"));
const wtDb = new DatabaseSync(path.join(wtData, "v3.db"));

const used = new Set(mainDb.prepare("SELECT code FROM videos").all().map((r) => r.code));
// Treat an existing folder as taken too, in case the database and disk disagree.
for (const entry of readdirSync(mainData)) if (/^e\d{3}$/.test(entry)) used.add(entry);

function nextFree() {
  let n = 1;
  while (used.has(`e${String(n).padStart(3, "0")}`)) n++;
  const code = `e${String(n).padStart(3, "0")}`;
  used.add(code);
  return code;
}

const moves = [];
for (const source of SOURCES) {
  const from = path.join(wtData, source);
  if (!existsSync(path.join(from, `${source}.mp4`))) {
    console.log(`skip ${source}: no ${source}.mp4`);
    continue;
  }
  moves.push({ source, target: nextFree(), from });
}

console.log(DRY ? "DRY RUN" : "copying");
for (const move of moves) console.log(`  ${move.source} -> ${move.target}`);
if (DRY) process.exit(0);

for (const { source, target, from } of moves) {
  const to = path.join(mainData, target);
  mkdirSync(to, { recursive: true });

  for (const name of readdirSync(from)) {
    if (name.endsWith(".log")) continue;
    if (!statSync(path.join(from, name)).isFile()) continue;
    // The mp4 carries the code in its filename; everything else copies verbatim.
    const outName = name === `${source}.mp4` ? `${target}.mp4` : name;
    copyFileSync(path.join(from, name), path.join(to, outName));
  }

  // The manifest embeds the code, and the renderer uses it to find staged shot images.
  const manifestFile = path.join(to, "manifest.json");
  if (existsSync(manifestFile)) {
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    manifest.code = target;
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), "utf8");
  }

  // Shot images must live under the new code or a re-render cannot find them.
  const wtPublic = path.join(wtData, "public", source);
  const mainPublic = path.join(mainData, "public", target);
  if (existsSync(wtPublic)) {
    mkdirSync(mainPublic, { recursive: true });
    for (const name of readdirSync(wtPublic)) {
      const file = path.join(wtPublic, name);
      if (statSync(file).isFile()) copyFileSync(file, path.join(mainPublic, name));
    }
  }

  // Bring the video row and its spend rows across so status/cost stay truthful.
  const row = wtDb.prepare("SELECT * FROM videos WHERE code = ?").get(source);
  if (row) {
    mainDb
      .prepare(
        `INSERT OR REPLACE INTO videos (code,state,topic,title,created_at,updated_at,error)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(target, row.state, row.topic, row.title, row.created_at, row.updated_at, row.error ?? null);
  }
  const costs = wtDb.prepare("SELECT * FROM costs WHERE code = ?").all(source);
  for (const cost of costs) {
    mainDb
      .prepare(
        `INSERT INTO costs (code,stage,provider,model,tokens_in,tokens_out,usd,at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(target, cost.stage, cost.provider, cost.model, cost.tokens_in, cost.tokens_out, cost.usd, cost.at);
  }
  console.log(`  ${source} -> ${target}  (${costs.length} cost rows, ${row ? row.state : "no row"})`);
}

mainDb.close();
wtDb.close();
console.log("done");
