/**
 * Pembaca data SUMBER di run-dir untuk reconcile (hanya baca):
 *   export/manifest.json, export/tables/<id>.jsonl, export/auth/users.jsonl (hanya `$id`),
 *   storage/manifest.json, storage/path-map.jsonl, rejects/copy-storage.jsonl.
 * Tidak ada PII yang dikembalikan selain yang diminta pemanggil (kolom angka/status/ID).
 */
import fs from "node:fs";

import type { ExportManifest } from "./export-tables.ts";
import type { StorageManifest } from "./export-storage-run.ts";
import { readJsonlStream } from "./jsonl.ts";
import { readJson } from "./manifest.ts";
import type { RunDir } from "./run-dir.ts";
import type { Row } from "./types.ts";

export const KNOWN_BUCKETS = [
  "avatars",
  "creator-banners",
  "logos",
  "portfolios",
  "campaign-assets",
  "deliverables",
  "fraud-evidence",
  "user-files",
] as const;

export interface SourceReader {
  exportManifest(): ExportManifest | null;
  storageManifest(): StorageManifest | null;
  hasTable(tableId: string): boolean;
  /** Baris tabel sumber (apa adanya). Pemanggil hanya boleh memakai kolom non-PII. */
  rows(tableId: string): AsyncGenerator<Row>;
  /** ID akun Auth ($id) saja. null bila export/auth/users.jsonl tidak ada. */
  authIds(): Promise<string[] | null>;
  /** File yang ditolak copy-storage: kunci `<bucket>/<fileId>` -> bucket tujuan (atau null bila hilang). */
  copyRejected(): Promise<{ rejected: Map<string, string>; moved: Array<{ from: string; to: string }>; sources: string[] }>;
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/**
 * Ekstrak (bucket, fileId) dari satu rekaman reject/path-map. Bentuk tepatnya dimiliki copy-storage.ts,
 * jadi pembaca ini toleran: bucket dari `bucket|bucketId|detail.bucket|sourceTable`, file dari
 * `fileId|legacyFileId|sourceFileId|sourceId` (awalan `<bucket>/` dibuang).
 */
export function extractFileRef(rec: Row): { bucket: string; fileId: string } | null {
  const detail = (rec.detail ?? {}) as Row;
  const known = new Set<string>(KNOWN_BUCKETS);
  const strip = (s: string | null): string | null => {
    if (!s) return null;
    const t = s.replace(/^storage[:/]/, "");
    return known.has(t) ? t : null;
  };
  const bucket = strip(asString(rec.bucket)) ?? strip(asString(rec.bucketId)) ?? strip(asString(detail.bucket)) ?? strip(asString(rec.sourceTable));
  let fileId = asString(rec.fileId) ?? asString(rec.legacyFileId) ?? asString(rec.sourceFileId) ?? asString(detail.fileId) ?? asString(rec.sourceId);
  if (!bucket || !fileId) return null;
  if (fileId.startsWith(`${bucket}/`)) fileId = fileId.slice(bucket.length + 1);
  return { bucket, fileId };
}

export function openSource(run: RunDir): SourceReader {
  return {
    exportManifest: () => readJson<ExportManifest>(run.p("export", "manifest.json")),
    storageManifest: () => readJson<StorageManifest>(run.p("storage", "manifest.json")),
    hasTable: (id) => fs.existsSync(run.p("export", "tables", `${id}.jsonl`)),
    rows: (id) => readJsonlStream<Row>(run.p("export", "tables", `${id}.jsonl`)),
    async authIds() {
      const file = run.p("export", "auth", "users.jsonl");
      if (!fs.existsSync(file)) return null;
      const ids: string[] = [];
      for await (const r of readJsonlStream<Row>(file)) if (typeof r.$id === "string") ids.push(r.$id);
      return ids;
    },
    async copyRejected() {
      const rejected = new Map<string, string>();
      const moved: Array<{ from: string; to: string }> = [];
      const sources: string[] = [];
      const rejectsFile = run.p("rejects", "copy-storage.jsonl");
      if (fs.existsSync(rejectsFile)) {
        sources.push("rejects/copy-storage.jsonl");
        for await (const rec of readJsonlStream<Row>(rejectsFile)) {
          const ref = extractFileRef(rec);
          if (ref) rejected.set(`${ref.bucket}/${ref.fileId}`, ref.bucket);
        }
      }
      const mapFile = run.p("storage", "path-map.jsonl");
      if (fs.existsSync(mapFile)) {
        sources.push("storage/path-map.jsonl");
        for await (const rec of readJsonlStream<Row>(mapFile)) {
          const ref = extractFileRef(rec);
          if (!ref) continue;
          if (rec.status === "rejected") rejected.set(`${ref.bucket}/${ref.fileId}`, ref.bucket);
          const to = asString(rec.targetBucket) ?? asString(rec.newBucket);
          if (to && to !== ref.bucket && rec.status !== "rejected") moved.push({ from: ref.bucket, to });
        }
      }
      return { rejected, moved, sources };
    },
  };
}
