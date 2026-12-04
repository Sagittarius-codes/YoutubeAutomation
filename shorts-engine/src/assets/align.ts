export type WordTiming = { word: string; display: string; start: number; end: number };

const MARKUP = /\[([^\]|]+)\|([^\]]+)\]/g;

/** Words as spoken (the left side of [spoken|shown]). */
export function spokenText(line: string): string {
  return line.replace(MARKUP, "$1");
}

/** Words as captioned (the right side of [spoken|shown]). */
export function displayText(line: string): string {
  return line.replace(MARKUP, "$2").replace(/\s+/g, " ").trim();
}

/** Distributes a measured line duration across words by syllable-ish weight. */
export function wordTimings(line: string, startSeconds: number, speechSeconds: number): WordTiming[] {
  const tokens = displayText(line).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const spoken = spokenText(line).split(/\s+/).filter(Boolean);
  const weights = tokens.map((token, index) => {
    const letters = (spoken[index] ?? token).replace(/[^\p{L}\p{N}]/gu, "").length;
    let weight = Math.max(1, letters) + 1.2;
    if (/[,;:]$/.test(token)) weight += 1.4;
    if (/[.!?]$/.test(token)) weight += 2.6;
    return weight;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let accumulated = 0;
  return tokens.map((token, index) => {
    const from = accumulated / total;
    accumulated += weights[index]!;
    return {
      word: token,
      display: token,
      start: startSeconds + from * speechSeconds,
      end: startSeconds + (accumulated / total) * speechSeconds,
    };
  });
}

const GAPS: Record<string, number> = {
  hook: 0.09,
  stakes: 0.13,
  escalate: 0.1,
  interrupt: 0.22,
  mechanism: 0.1,
  payoff: 0.26,
  twist: 0.24,
  loop: 0.12,
  "number drop": 0.12,
  "scale comparison": 0.1,
  "where it comes from": 0.12,
  "what it means": 0.13,
  "callback to the number": 0.12,
  evidence: 0.12,
  crack: 0.18,
  truth: 0.16,
  "why it matters": 0.12,
  "t+1 event": 0.1,
  "t+2 event": 0.1,
  "the point of no return": 0.18,
  outcome: 0.16,
  "question 1": 0.1,
  "partial answer": 0.12,
  "question 2": 0.1,
  "question 3": 0.1,
  "final answer": 0.16,
};

export function gapSeconds(beat: string, nextBeat?: string): number {
  const base = GAPS[beat] ?? 0.1;
  return nextBeat === "payoff" ? Math.max(base, 0.2) : base;
}

/** Splits a script into caption-sized phrase groups of 3 to 5 words. */
export function captionGroups(timings: WordTiming[], perGroup = 4): WordTiming[][] {
  const groups: WordTiming[][] = [];
  for (let i = 0; i < timings.length; i += perGroup) groups.push(timings.slice(i, i + perGroup));
  return groups;
}
