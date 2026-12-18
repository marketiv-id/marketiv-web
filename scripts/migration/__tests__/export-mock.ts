/**
 * Alat bantu uji export: klien Appwrite tiruan (tanpa jaringan) + fetch tiruan.
 * Tiruan hanya menyediakan metode list; Proxy melempar bila kode memanggil metode lain
 * (mis. create/update/delete), sehingga uji membuktikan tidak ada panggilan tulis.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { AppwriteReadCtx } from "../lib/export-common.ts";
import { openRunDir, type RunDir } from "../lib/run-dir.ts";

export type Row = { $id: string; [k: string]: unknown };

export const TEST_API_KEY = "KUNCI-RAHASIA-UJI-123";

const ALLOWED = new Set(["listTables", "listRows", "list", "listBuckets", "listFiles"]);

/** Bungkus objek layanan: metode di luar allowlist baca = error keras. */
function readOnly<T extends object>(svc: T, calls: string[], label: string): T {
  return new Proxy(svc, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && !ALLOWED.has(prop) && prop !== "then") {
        throw new Error(`PANGGILAN NON-BACA ke ${label}.${prop}`);
      }
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === "function"
        ? (...a: unknown[]) => {
            calls.push(`${label}.${String(prop)}`);
            return (v as (...x: unknown[]) => unknown).apply(target, a);
          }
        : v;
    },
  });
}

interface ParsedQ {
  limit: number;
  cursor: string | null;
}
function parseQueries(queries: string[] | undefined): ParsedQ {
  let limit = 25;
  let cursor: string | null = null;
  for (const q of queries ?? []) {
    const j = JSON.parse(q) as { method: string; values?: unknown[] };
    if (j.method === "limit") limit = Number(j.values?.[0]);
    if (j.method === "cursorAfter") cursor = String(j.values?.[0]);
  }
  return { limit, cursor };
}

/** Halaman cursor dari array yang sudah terurut menurut $id (sama seperti orderAsc("$id")). */
function pageOf<T extends Row>(all: T[], queries: string[] | undefined): T[] {
  const sorted = [...all].sort((a, b) => (a.$id < b.$id ? -1 : a.$id > b.$id ? 1 : 0));
  const { limit, cursor } = parseQueries(queries);
  const start = cursor ? sorted.findIndex((r) => r.$id === cursor) + 1 : 0;
  return sorted.slice(start, start + limit);
}

export interface MockData {
  tables?: Record<string, Row[]>;
  users?: Row[];
  buckets?: Record<string, Row[]>;
  /** Paksa `total` yang dilaporkan Appwrite berbeda dari jumlah baris sebenarnya. */
  totalOverride?: Record<string, number>;
  /** Lempar error di listRows(tableId) pada panggilan ke-n (1-based). */
  failListRows?: { table: string; call: number; code?: number };
}

export function makeMockCtx(data: MockData): { ctx: AppwriteReadCtx; calls: string[] } {
  const calls: string[] = [];
  const tables = data.tables ?? {};
  const buckets = data.buckets ?? {};
  const tot = (k: string, n: number): number => data.totalOverride?.[k] ?? n;
  const rowCalls: Record<string, number> = {};

  const tablesDb = {
    async listTables(p: { databaseId: string; queries?: string[] }) {
      const all = Object.keys(tables).map((id) => ({ $id: id, name: `nama-${id}` }));
      return { total: tot("(tables)", all.length), tables: pageOf(all, p.queries) as Array<{ $id: string; name: string }> };
    },
    async listRows(p: { databaseId: string; tableId: string; queries?: string[] }) {
      rowCalls[p.tableId] = (rowCalls[p.tableId] ?? 0) + 1;
      const f = data.failListRows;
      if (f && f.table === p.tableId && f.call === rowCalls[p.tableId]) throw Object.assign(new Error("gagal tiruan"), { code: f.code ?? 400 });
      const all = tables[p.tableId] ?? [];
      return { total: tot(p.tableId, all.length), rows: pageOf(all, p.queries) };
    },
  };
  const users = {
    async list(p: { queries?: string[] }) {
      const all = data.users ?? [];
      return { total: tot("auth", all.length), users: pageOf(all, p.queries) };
    },
  };
  const storage = {
    async listBuckets(p: { queries?: string[] }) {
      const all = Object.keys(buckets).map((id) => ({ $id: id, name: id }));
      return { total: tot("(buckets)", all.length), buckets: pageOf(all, p.queries) as Array<{ $id: string; name: string }> };
    },
    async listFiles(p: { bucketId: string; queries?: string[] }) {
      const all = buckets[p.bucketId] ?? [];
      return { total: tot(`bucket:${p.bucketId}`, all.length), files: pageOf(all, p.queries) };
    },
  };

  const ctx: AppwriteReadCtx = {
    endpoint: "https://appwrite.contoh.test/v1",
    projectId: "proj-uji",
    databaseId: "db-uji",
    apiKey: TEST_API_KEY,
    tablesDb: readOnly(tablesDb, calls, "tablesDb"),
    users: readOnly(users, calls, "users"),
    storage: readOnly(storage, calls, "storage"),
  };
  return { ctx, calls };
}

export interface MockFetch {
  fetch: typeof fetch;
  /** Daftar `bucket/fileId` yang diminta. */
  requests: string[];
  headers: Array<Record<string, string>>;
}

/**
 * fetch tiruan untuk `/storage/buckets/{b}/files/{id}/download`. `blobs` = isi per `bucket/fileId`.
 * `behave` boleh mengubah respons per file (mis. gagal di tengah aliran).
 */
export function makeMockFetch(
  blobs: Record<string, Buffer>,
  behave?: (key: string, attempt: number) => Response | Error | undefined,
): MockFetch {
  const requests: string[] = [];
  const headers: Array<Record<string, string>> = [];
  const attempts: Record<string, number> = {};
  const impl = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if ((init?.method ?? "GET") !== "GET") throw new Error(`PANGGILAN NON-GET: ${init?.method}`);
    const url = String(input);
    const m = /\/storage\/buckets\/([^/]+)\/files\/([^/]+)\/download$/.exec(url);
    if (!m) throw new Error("URL tak dikenal");
    const key = `${decodeURIComponent(m[1])}/${decodeURIComponent(m[2])}`;
    requests.push(key);
    headers.push({ ...(init?.headers as Record<string, string>) });
    attempts[key] = (attempts[key] ?? 0) + 1;
    const custom = behave?.(key, attempts[key]);
    if (custom instanceof Error) throw custom;
    if (custom) return custom;
    const buf = blobs[key];
    if (!buf) return new Response("tidak ada", { status: 404 });
    return new Response(new Uint8Array(buf), { status: 200 });
  }) as typeof fetch;
  return { fetch: impl, requests, headers };
}

/** Run-dir uji di tmp (di luar repo). */
export function tmpRun(name = "20261217T102030Z-test-local"): { run: RunDir; cleanup: () => void; base: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "mig-export-"));
  const run = openRunDir({ runDir: path.join(base, name), kind: "test", target: "local" });
  return { run, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}
