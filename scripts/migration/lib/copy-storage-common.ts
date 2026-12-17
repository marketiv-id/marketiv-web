/** Tipe + helper bersama fase upload/rewrite copy-storage. Tidak memuat URL/nama file. */
import fs from "node:fs";

import { readJsonl } from "./jsonl.ts";
import type { createLogger } from "./logger.ts";
import type { RunDir } from "./run-dir.ts";
import type { RejectRecord } from "./types.ts";

export type Logger = ReturnType<typeof createLogger>;

export type PathMapStatus = "uploaded" | "skipped" | "rejected";

/** Satu baris `<run-dir>/storage/path-map.jsonl` (tanpa nama file). `reason` hanya untuk status rejected. */
export interface PathMapEntry {
  bucket: string;
  legacyFileId: string;
  newBucket: string | null;
  newPath: string | null;
  newUserId: string | null;
  sizeBytes: number;
  sha256: string;
  status: PathMapStatus;
  reason?: string;
}

export const pathMapKey = (bucket: string, fileId: string): string => `${bucket}/${fileId}`;

export const pathMapFile = (run: RunDir): string => run.p("storage", "path-map.jsonl");
export const pathMapProgressFile = (run: RunDir): string => run.p("storage", "path-map.progress.jsonl");

/** Baca path-map akhir (dan progres bila diminta). Entri belakangan menimpa yang awal. */
export async function loadPathMap(run: RunDir, opts: { includeProgress?: boolean } = {}): Promise<Map<string, PathMapEntry>> {
  const out = new Map<string, PathMapEntry>();
  const files = [pathMapFile(run), ...(opts.includeProgress ? [pathMapProgressFile(run)] : [])];
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    for (const e of await readJsonl<PathMapEntry>(f)) out.set(pathMapKey(e.bucket, e.legacyFileId), e);
  }
  return out;
}

export const rejectsPartFile = (run: RunDir, phase: "upload" | "rewrite"): string => run.p("state", `copy-storage.rejects-${phase}.jsonl`);
export const rejectsFile = (run: RunDir): string => run.p("rejects", "copy-storage.jsonl");

/** Tulis bagian reject satu fase (atomik) lalu susun ulang `rejects/copy-storage.jsonl` = upload + rewrite. */
export function writeRejectParts(run: RunDir, phase: "upload" | "rewrite", rejects: readonly RejectRecord[]): void {
  const part = rejectsPartFile(run, phase);
  fs.writeFileSync(part, rejects.map((r) => JSON.stringify(r) + "\n").join(""), { mode: 0o600 });
  composeRejects(run);
}

export function readRejectPart(run: RunDir, phase: "upload" | "rewrite"): RejectRecord[] {
  const f = rejectsPartFile(run, phase);
  if (!fs.existsSync(f)) return [];
  return fs
    .readFileSync(f, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as RejectRecord);
}

export function composeRejects(run: RunDir): RejectRecord[] {
  const all = [...readRejectPart(run, "upload"), ...readRejectPart(run, "rewrite")];
  fs.writeFileSync(rejectsFile(run), all.map((r) => JSON.stringify(r) + "\n").join(""), { mode: 0o600 });
  return all;
}

/** Reject di luar daftar `--allow-reject` (alasan). */
export function disallowedRejects(rejects: readonly RejectRecord[], allow: readonly string[]): RejectRecord[] {
  const ok = new Set(allow);
  return rejects.filter((r) => !ok.has(r.reason));
}

export async function retrying<T>(fn: () => Promise<T>, opts: { attempts: number; baseMs: number }): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      const retryable = status === undefined || status === 429 || status >= 500;
      if (!retryable || i + 1 >= opts.attempts) throw err;
      await new Promise((r) => setTimeout(r, opts.baseMs * 2 ** i));
    }
  }
}
