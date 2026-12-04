import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { CACHE_DIR } from "../core/config.ts";

export function contentHash(...parts: (string | number)[]): string {
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

export function cachePath(kind: string, hash: string, extension: string): string {
  const dir = path.join(CACHE_DIR, kind);
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${hash}.${extension}`);
}

export function cached(kind: string, hash: string, extension: string): string | null {
  const file = cachePath(kind, hash, extension);
  return existsSync(file) ? file : null;
}
