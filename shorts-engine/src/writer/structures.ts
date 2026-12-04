import { loadEngineConfig, loadStructure, type Structure } from "../core/config.ts";

export type LengthBucket = "short" | "mid" | "long";

const BUCKETS: Record<LengthBucket, [number, number]> = {
  short: [55, 78],
  mid: [80, 105],
  long: [110, 135],
};

export function wordRange(bucket: LengthBucket): [number, number] {
  return BUCKETS[bucket];
}

export function lineRange(bucket: LengthBucket): [number, number] {
  const [min, max] = BUCKETS[bucket];
  return [Math.max(4, Math.round(min / 11)), Math.round(max / 8)];
}

export type BeatPlan = { name: string; share: number; words: number };

export function beatPlan(structureId: string): BeatPlan[] {
  const structure = loadStructure(structureId);
  const cfg = loadEngineConfig();
  const maxWords = BUCKETS.long[1];
  void cfg;
  return structure.beats.map((beat) => ({
    name: beat.name,
    share: beat.share,
    words: Math.max(4, Math.round(beat.share * maxWords)),
  }));
}

export function structureFor(id: string): Structure {
  return loadStructure(id);
}

export function bucketForDuration(seconds: number): LengthBucket | null {
  const buckets = loadEngineConfig().video.length_buckets;
  for (const [bucket, [min, max]] of Object.entries(buckets) as [LengthBucket, [number, number]][]) {
    if (seconds >= min && seconds <= max) return bucket;
  }
  return null;
}

/** Targets in words, using the writer's words-per-second planning rate. */
export function budgetFor(bucket: LengthBucket) {
  const [minSeconds, maxSeconds] = loadEngineConfig().video.length_buckets[bucket];
  const wps = loadEngineConfig().video.words_per_second;
  return { minSeconds, maxSeconds, minWords: Math.round(minSeconds * wps), maxWords: Math.round(maxSeconds * wps) };
}
