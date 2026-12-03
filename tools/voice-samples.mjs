// Renders the current e01 script with candidate Kokoro voices, one WAV each, so you can
// listen and pick before changing video.tts.kokoro.voice in config.json.
//
//   node tools/voice-samples.mjs                          -> am_michael am_fenrir am_puck bm_george
//   node tools/voice-samples.mjs af_heart bm_fable        -> specific voices
//   KOKORO_SPEED=1.1 node tools/voice-samples.mjs          -> a different pace
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA, readJSON } from "../lib/store.mjs";
import { loadKokoro } from "../lib/tts-kokoro.mjs";

const OUT = join(DATA, "voice-samples");
mkdirSync(OUT, { recursive: true });

const all = Object.values(readJSON(join(DATA, "episodes.json"), {}));
const ep = all.at(-1);
if (!ep) throw new Error("no episode in data/episodes.json to sample");
const lines = ep.lines.map((l) => String(l).replace(/\[([^|]+)\|[^\]]+\]/g, "$1").replace(/#\w+/g, "").trim());

const voices = process.argv.slice(2).length ? process.argv.slice(2) : ["am_michael", "am_fenrir", "am_puck", "bm_george"];
const speed = Number(process.env.KOKORO_SPEED || 1.05);

// join float samples into one 16-bit mono WAV
function writeWav(file, samples, rate) {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  writeFileSync(file, buf);
}

const tts = await loadKokoro({ log: console.log });
for (const voice of voices) {
  const t0 = Date.now();
  const chunks = [];
  let rate = 24000;
  for (let i = 0; i < lines.length; i++) {
    const a = await tts.generate(lines[i], { voice, speed });
    rate = a.sampling_rate;
    chunks.push(...a.audio);
    if (i < lines.length - 1) chunks.push(...new Float32Array(Math.round(rate * 0.22)));
  }
  const file = join(OUT, `${voice}.wav`);
  writeWav(file, chunks, rate);
  console.log(`${voice}: ${(chunks.length / rate).toFixed(2)}s in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${file}`);
}
