export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\[[^\]|]+\|([^\]]+)\]/g, "$1")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function shingles(text: string, size = 5): Set<string> {
  const words = normalizeText(text).split(" ").filter(Boolean);
  const out = new Set<string>();
  if (words.length < size) {
    if (words.length) out.add(words.join(" "));
    return out;
  }
  for (let i = 0; i <= words.length - size; i++) out.add(words.slice(i, i + size).join(" "));
  return out;
}

export function jaccard5Gram(a: string, b: string): number {
  const setA = shingles(a);
  const setB = shingles(b);
  if (!setA.size || !setB.size) return 0;
  let intersection = 0;
  for (const item of setA) if (setB.has(item)) intersection++;
  return intersection / (setA.size + setB.size - intersection);
}

/** Normalised token overlap used for topic de-duplication. */
export function textOverlap(a: string, b: string): number {
  const setA = new Set(normalizeText(a).split(" ").filter((w) => w.length > 2));
  const setB = new Set(normalizeText(b).split(" ").filter((w) => w.length > 2));
  if (!setA.size || !setB.size) return 0;
  let shared = 0;
  for (const word of setA) if (setB.has(word)) shared++;
  return shared / Math.min(setA.size, setB.size);
}

export function firstSixWords(text: string): string {
  return normalizeText(text).split(" ").slice(0, 6).join(" ");
}
