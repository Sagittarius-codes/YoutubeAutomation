import { loadNiche } from "../core/config.ts";

export type PolicyIssue = { kind: string; message: string; line?: number };

const ADVICE_PATTERNS = [
  /\byou should (invest|buy|sell|take|stop taking)\b/i,
  /\b(as|i am) a (doctor|lawyer|financial advisor|medical professional)\b/i,
  /\bthis (cures|treats|diagnoses)\b/i,
  /\b(dosage|prescription|diagnosis|legal advice|financial advice)\b/i,
  /\bguaranteed returns?\b/i,
];

const EXPERT_PATTERNS = [/\bas an expert\b/i, /\bdoctors hate\b/i, /\bprofessionals agree\b/i];

export function lintScript(lines: string[], hook: string, channelName: string): PolicyIssue[] {
  const niche = loadNiche();
  const issues: PolicyIssue[] = [];
  const banned = niche.banned_phrases;

  lines.forEach((line, index) => {
    const lower = line.toLowerCase();
    for (const phrase of banned) {
      if (lower.includes(phrase)) issues.push({ kind: "banned_phrase", message: `"${phrase}" in line ${index}`, line: index });
    }
    for (const pattern of ADVICE_PATTERNS) {
      if (pattern.test(line)) issues.push({ kind: "sensitive_advice", message: `advice wording in line ${index}`, line: index });
    }
    for (const pattern of EXPERT_PATTERNS) {
      if (pattern.test(line)) issues.push({ kind: "expert_persona", message: `expert persona in line ${index}`, line: index });
    }
    if (channelName && lower.includes(channelName.toLowerCase()) && index > 0) {
      issues.push({ kind: "brand_in_script", message: `brand name spoken in line ${index}`, line: index });
    }
  });

  for (const topic of niche.blocked_topics) {
    const joined = `${hook} ${lines.join(" ")}`.toLowerCase();
    if (joined.includes(topic)) issues.push({ kind: "blocked_topic", message: `blocked topic "${topic}"` });
  }
  return issues;
}

export function scanInternalCode(text: string, code?: string): boolean {
  if (code && new RegExp(`\\b${escape(code)}\\b`, "i").test(text)) return true;
  return /\be\d{2,4}\b/i.test(text);
}

export function lintMetadata(
  meta: { title: string; description: string; tags: string[]; pinned_comment: string },
  code: string,
): PolicyIssue[] {
  const issues: PolicyIssue[] = [];
  const fields: [string, string][] = [
    ["title", meta.title],
    ["description", meta.description],
    ["tags", meta.tags.join(" ")],
    ["pinned_comment", meta.pinned_comment],
  ];
  for (const [field, value] of fields) {
    if (scanInternalCode(value, code)) issues.push({ kind: "internal_code", message: `internal code in ${field}` });
  }
  if (meta.title.length > 55) issues.push({ kind: "title_length", message: `title is ${meta.title.length} characters` });
  const allCaps = meta.title.split(/\s+/).filter((word) => /^[A-Z]{3,}$/.test(word) && !/^[A-Z]{2,6}$/.test(word));
  if (allCaps.length > 1) issues.push({ kind: "all_caps", message: "more than one all-caps word in title" });
  return issues;
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
