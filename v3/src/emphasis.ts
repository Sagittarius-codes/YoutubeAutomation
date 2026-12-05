import type { Script, ScriptLine } from "./schemas.ts";
import { log } from "./log.ts";

/**
 * Decides which word in a line carries the vocal stress.
 *
 * The script model is asked to mark stress with *asterisks*, but across real runs it
 * reliably ignores that instruction. Emphasis is too important to leave to a model
 * compliance check, so this runs afterwards and fills in whatever is unmarked.
 *
 * The picks follow how a voice actor actually reads a line: land on the concrete noun,
 * the number, or the word that carries the twist — never on "the", "is" or "you".
 */

const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "than", "that", "this", "these", "those",
  "is", "are", "was", "were", "be", "been", "being", "am", "do", "does", "did",
  "have", "has", "had", "will", "would", "can", "could", "should", "may", "might", "must",
  "to", "of", "in", "on", "at", "by", "for", "from", "with", "as", "about", "into", "through",
  "it", "its", "they", "them", "their", "you", "your", "we", "our", "he", "she", "his", "her",
  "i", "me", "my", "so", "just", "very", "really", "all", "every", "most", "some", "any",
  "here", "there", "why", "how", "what", "when", "where", "who", "which", "not", "no", "never",
  "same", "own", "one", "next", "time", "now", "again", "still", "also", "only", "even",
]);

/** Words that carry the point of a Shorts script — the "reveal" vocabulary. */
const POWER_WORDS = new Set([
  "kill", "kills", "killed", "die", "dies", "death", "dead", "crash", "crashes", "fail", "fails", "failed",
  "break", "breaks", "broke", "broken", "cannot", "can't", "impossible", "exactly", "never", "always",
  "hidden", "secret", "secretly", "actually", "literally", "physically", "wrong", "backwards",
  "trap", "traps", "danger", "dangerous", "safe", "safety", "survive", "survives", "disaster",
  "lie", "lies", "myth", "fake", "real", "true", "truth", "law", "legal", "illegal",
  "fastest", "slowest", "biggest", "smallest", "strongest", "weakest", "heaviest", "lightest",
]);

function normalize(raw: string): string {
  return raw.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "").replace(/'/g, "");
}

function scoreWord(word: string, position: number, total: number, occurrences: number): number {
  const normalized = normalize(word);
  if (!normalized) return -1;
  if (STOPWORDS.has(normalized)) return -1;
  if (normalized.length < 3) return -1;

  let score = 0;
  // Numbers are almost always the payload of an explainer line.
  if (/\d/.test(normalized)) score += 6;
  if (/^\d/.test(normalized)) score += 2;
  // The reveal vocabulary is what a reader naturally leans on.
  if (POWER_WORDS.has(normalized)) score += 7;
  // Longer words carry more meaning, with a cap so they do not win on length alone.
  score += Math.min(4, normalized.length / 3);
  // A word used once in the script is specific to this line; a repeat is framing.
  if (occurrences === 1) score += 1.5;
  // Avoid the first and last token: stress on the very edges reads as a stumble.
  if (position > 0 && position < total - 1) score += 1;
  return score;
}

/** Counts how often each content word appears across the whole script. */
function frequency(script: Script): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of script.lines) {
    for (const word of line.text.replace(/\*/g, "").split(/\s+/)) {
      const key = normalize(word);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

function alreadyMarked(text: string): boolean {
  return /\*[^*]+\*/.test(text);
}

/**
 * Adds emphasis markup to a script that lacks it.
 *
 * Stresses at most one word per line and leaves roughly a third of the lines bare, so
 * the stress stays meaningful instead of every line peaking.
 */
export function autoEmphasize(script: Script): Script {
  const counts = frequency(script);

  // If the model already marked enough lines, leave its choices alone.
  const marked = script.lines.filter((line) => alreadyMarked(line.text)).length;
  if (marked >= Math.ceil(script.lines.length / 3)) return script;

  const lines: ScriptLine[] = script.lines.map((line) => {
    if (alreadyMarked(line.text)) return line;

    const tokens = line.text.split(/\s+/).filter(Boolean);
    if (tokens.length < 3) return line;

    let bestIndex = -1;
    let bestScore = -1;
    tokens.forEach((token, index) => {
      const score = scoreWord(token, index, tokens.length, counts.get(normalize(token)) ?? 1);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    });

    // Too weak a candidate means the line is all function words; better unmarked.
    if (bestIndex === -1 || bestScore < 2.5) return line;

    const token = tokens[bestIndex]!;
    // Keep trailing punctuation outside the markup so captions split cleanly.
    const match = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(token);
    if (!match) return line;
    const [, lead, core, trail] = match;
    if (!core) return line;
    tokens[bestIndex] = `${lead}*${core}*${trail}`;
    return { ...line, text: tokens.join(" ") };
  });

  const added = lines.filter((line, index) => line.text !== script.lines[index]!.text).length;
  log.info(`script: marked ${added} stressed word(s) automatically`);

  return { ...script, lines };
}
