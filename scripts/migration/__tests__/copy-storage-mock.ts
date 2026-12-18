/** Alat uji copy-storage: fixture run-dir, StoragePort memori, DbPort memori (semantik sama dengan PgDb). */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  StorageCallError,
  URL_COLUMNS,
  type DbPort,
  type DeliverableRef,
  type RejectRow,
  type StoragePort,
  type UrlCell,
  type UrlColumnSpec,
} from "../lib/copy-storage-ports.ts";
import type { FileIndexRow } from "../lib/export-storage-logic.ts";
import { openRunDir, type RunDir } from "../lib/run-dir.ts";
import { OLD_URL_SQL_PATTERN } from "../lib/storage-url.ts";
import type { UserFileRow } from "../lib/storage-rewrite.ts";

export const PROJECT = "proj-uji";
export const SUPA = "https://uji.supabase.test";
export const APP = "https://app.uji.test";

export const oldUrl = (bucket: string, id: string, kind = "view", project: string | null = PROJECT): string =>
  `https://appwrite.contoh.test/v1/storage/buckets/${bucket}/files/${id}/${kind}${project ? `?project=${project}` : ""}`;

export const sha = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");

export function tmpRun(name = "20261217T102030Z-test-local"): { run: RunDir; base: string; cleanup: () => void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mig-copy-"));
  const run = openRunDir({ runDir: path.join(base, name), kind: "test", target: "local" });
  return { run, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

export interface FixtureFile {
  id: string;
  name?: string;
  mime?: string;
  content?: Buffer;
  owner?: string | null;
  ownerSource?: "permissions" | "db" | "unknown";
  /** Hilangkan blob dari disk. */
  noBlob?: boolean;
}

/** Tulis storage/<bucket>/{_files.jsonl,blobs/*} + manifest.json seperti hasil export-storage. */
export function writeExport(run: RunDir, buckets: Record<string, FixtureFile[]>, projectId = PROJECT): void {
  const manifest: Record<string, unknown> = { source: { endpointHost: "appwrite.contoh.test", projectId }, buckets: {}, complete: true };
  for (const [bucket, files] of Object.entries(buckets)) {
    fs.mkdirSync(run.p("storage", bucket, "blobs"), { recursive: true });
    const rows: FileIndexRow[] = files.map((f) => {
      const content = f.content ?? Buffer.from(`isi-${bucket}-${f.id}`);
      if (!f.noBlob) fs.writeFileSync(run.p("storage", bucket, "blobs", f.id), content);
      const unknown = f.owner === null || f.ownerSource === "unknown";
      return {
        fileId: f.id,
        bucket,
        name: f.name ?? `${f.id}.png`,
        mimeType: f.mime ?? "image/png",
        sizeBytes: content.length,
        sha256: sha(content),
        createdAt: "2026-02-03T04:05:06.000Z",
        permissions: [],
        ownerLegacyUserId: unknown ? null : (f.owner ?? "legacyA"),
        ownerSource: unknown ? "unknown" : (f.ownerSource ?? "permissions"),
        sharedWithLegacyUserIds: [],
      };
    });
    fs.writeFileSync(run.p("storage", bucket, "_files.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
    (manifest.buckets as Record<string, unknown>)[bucket] = { files: rows.length };
  }
  fs.writeFileSync(run.p("storage", "manifest.json"), JSON.stringify(manifest));
}

/** Storage memori. `failUploadFor` dipakai uji resume (melempar error jaringan 500). */
export class MemStorage implements StoragePort {
  objects = new Map<string, number>();
  uploads: string[] = [];
  heads = 0;
  inflight = 0;
  maxInflight = 0;
  failUploadFor: string | null = null;
  async head(bucket: string, p: string): Promise<{ size: number } | null> {
    this.heads++;
    const size = this.objects.get(`${bucket}/${p}`);
    return size === undefined ? null : { size };
  }
  async upload(bucket: string, p: string, bytes: Buffer): Promise<"created" | "exists"> {
    this.inflight++;
    this.maxInflight = Math.max(this.maxInflight, this.inflight);
    try {
      await new Promise((r) => setTimeout(r, 2));
      if (this.failUploadFor && p.includes(this.failUploadFor)) throw new StorageCallError("upload", 500);
      const key = `${bucket}/${p}`;
      if (this.objects.has(key)) return "exists";
      this.objects.set(key, bytes.length);
      this.uploads.push(key);
      return "created";
    } finally {
      this.inflight--;
    }
  }
}

/** DB memori. Tabel URL: kunci `<tabel>.<kolom>` -> Map<pk, nilai>. */
export class MemDb implements DbPort {
  userMap = new Map<string, string>();
  userFiles: UserFileRow[] = [];
  cols = new Map<string, Map<string, string>>();
  deliverables: DeliverableRef[] = [];
  rejects: Array<RejectRow & { runId: string }> = [];
  missing = new Set<string>();
  writes = 0;

  setCell(table: string, column: string, pk: string, value: string): void {
    const k = `${table}.${column}`;
    if (!this.cols.has(k)) this.cols.set(k, new Map());
    this.cols.get(k)!.set(pk, value);
  }
  cell(table: string, column: string, pk: string): string | undefined {
    return this.cols.get(`${table}.${column}`)?.get(pk);
  }
  async loadUserMap(): Promise<Map<string, string>> {
    return new Map(this.userMap);
  }
  async loadUserFiles(): Promise<UserFileRow[]> {
    return this.userFiles.map((r) => ({ ...r }));
  }
  async hasColumn(spec: UrlColumnSpec): Promise<boolean> {
    return !this.missing.has(`${spec.table}.${spec.column}`);
  }
  async scanOldUrls(spec: UrlColumnSpec): Promise<UrlCell[]> {
    const re = new RegExp(OLD_URL_SQL_PATTERN);
    return [...(this.cols.get(`${spec.table}.${spec.column}`) ?? [])].filter(([, v]) => re.test(v)).map(([pk, value]) => ({ pk, value }));
  }
  async updateUrl(spec: UrlColumnSpec, pk: string, oldValue: string, newValue: string): Promise<boolean> {
    const m = this.cols.get(`${spec.table}.${spec.column}`);
    if (!m || m.get(pk) !== oldValue || !new RegExp(OLD_URL_SQL_PATTERN).test(oldValue)) return false;
    m.set(pk, newValue);
    this.writes++;
    return true;
  }
  async countOldUrls(spec: UrlColumnSpec): Promise<number> {
    return (await this.scanOldUrls(spec)).length;
  }
  async remapUserFile(id: string, oldId: string, newId: string, newBucket: string): Promise<boolean> {
    const r = this.userFiles.find((x) => x.id === id && x.storage_file_id === oldId);
    if (!r) return false;
    r.storage_file_id = newId;
    r.bucket_id = newBucket;
    this.writes++;
    return true;
  }
  async loadDeliverableFileIds(): Promise<DeliverableRef[]> {
    return this.deliverables.map((d) => ({ ...d }));
  }
  async updateDeliverableFileId(id: string, oldFileId: string, newFileId: string): Promise<boolean> {
    const d = this.deliverables.find((x) => x.id === id && x.file_id === oldFileId);
    if (!d) return false;
    d.file_id = newFileId;
    this.writes++;
    return true;
  }
  async insertRejects(runId: string, rejects: readonly RejectRow[]): Promise<void> {
    for (const r of rejects) {
      if (!this.rejects.some((x) => x.runId === runId && x.sourceTable === r.sourceTable && x.sourceId === r.sourceId && x.reason === r.reason)) {
        this.rejects.push({ ...r, runId });
      }
    }
  }
  async scanUnlistedColumns(): Promise<null> {
    return null;
  }
  async close(): Promise<void> {}
}

export { URL_COLUMNS };
