// Local neural TTS: Kokoro 82M via kokoro-js (ONNX, runs offline on CPU).
// No key, no network after the first model download. Produces 24 kHz mono samples; the
// renderer resamples to 44.1 kHz and applies the loudness/EQ chain.
import { writeFileSync } from "node:fs";

const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";

let loading = null;
let tts = null;
let loadedKey = "";

// Loads (and caches) the model. First call downloads ~90 MB into the HF cache.
export async function loadKokoro({ model = MODEL, dtype = "q8", device = "cpu", log = () => {} } = {}) {
  const key = `${model}|${dtype}|${device}`;
  if (tts && loadedKey === key) return tts;
  if (loading && loadedKey === key) return loading;
  loadedKey = key;
  loading = (async () => {
    const mod = await import("kokoro-js");
    log("tts: loading Kokoro model (first run downloads ~90 MB)…");
    const inst = await mod.KokoroTTS.from_pretrained(model, { dtype, device });
    tts = inst;
    loading = null;
    return inst;
  })();
  return loading;
}

// Returns { samples: Float32Array, rate } for one spoken line.
export async function kokoroAudio(text, { model, dtype, device, voice, speed, log } = {}) {
  if (!voice) throw new Error("kokoro: no voice configured (video.tts.kokoro.voice)");
  const inst = await loadKokoro({ model, dtype, device, log });
  const audio = await inst.generate(text, { voice, speed: Number(speed) || 1 });
  return { samples: audio.audio, rate: audio.sampling_rate || 24000 };
}

// Writes float samples as a 16-bit mono PCM WAV.
export function writeWavSamples(file, samples, rate) {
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
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  writeFileSync(file, buf);
  return file;
}
