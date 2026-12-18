/** RestDb (jalur tanpa pg): diuji dengan klien PostgREST tiruan di memori. Tanpa jaringan. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { SupabaseClient } from "@supabase/supabase-js";

import { RestDb, RestCallError, StorageCallError, SupabaseStoragePort, URL_COLUMNS } from "../lib/copy-storage-ports.ts";
import { oldUrl } from "./copy-storage-mock.ts";

type Row = Record<string, unknown>;

class FakeQuery implements PromiseLike<{ data: Row[] | null; error: { code?: string } | null }> {
  private filters: Array<(r: Row) => boolean> = [];
  private op: "select" | "update" | "upsert" = "select";
  private patch: Row = {};
  private upserts: Row[] = [];
  private range_: [number, number] | null = null;
  private limit_: number | null = null;
  private returning = false;
  private readonly tables: Record<string, Row[]>;
  private readonly name: string;
  private readonly failCode: string | undefined;
  constructor(tables: Record<string, Row[]>, name: string, failCode?: string) {
    this.tables = tables;
    this.name = name;
    this.failCode = failCode;
  }
  select(_cols?: string): this {
    if (this.op !== "select") this.returning = true;
    return this;
  }
  order(): this {
    return this;
  }
  range(a: number, b: number): this {
    this.range_ = [a, b];
    return this;
  }
  limit(n: number): this {
    this.limit_ = n;
    return this;
  }
  ilike(col: string, pat: string): this {
    const needle = pat.replaceAll("%", "").toLowerCase();
    this.filters.push((r) => typeof r[col] === "string" && (r[col] as string).toLowerCase().includes(needle));
    return this;
  }
  not(col: string, _op: string, _v: unknown): this {
    this.filters.push((r) => r[col] !== null && r[col] !== undefined);
    return this;
  }
  eq(col: string, v: unknown): this {
    this.filters.push((r) => r[col] === v);
    return this;
  }
  update(p: Row): this {
    this.op = "update";
    this.patch = p;
    return this;
  }
  upsert(rows: Row[]): this {
    this.op = "upsert";
    this.upserts = rows;
    return this;
  }
  then<T1, T2>(ok?: (v: { data: Row[] | null; error: { code?: string } | null }) => T1 | PromiseLike<T1>, bad?: (e: unknown) => T2 | PromiseLike<T2>): PromiseLike<T1 | T2> {
    return Promise.resolve(this.run()).then(ok, bad);
  }
  private run(): { data: Row[] | null; error: { code?: string } | null } {
    if (this.failCode) return { data: null, error: { code: this.failCode } };
    const rows = (this.tables[this.name] ??= []);
    if (this.op === "upsert") {
      for (const r of this.upserts) rows.push(r);
      return { data: null, error: null };
    }
    let hit = rows.filter((r) => this.filters.every((f) => f(r)));
    if (this.op === "update") {
      for (const r of hit) Object.assign(r, this.patch);
      return { data: this.returning ? hit.map((r) => ({ ...r })) : null, error: null };
    }
    if (this.range_) hit = hit.slice(this.range_[0], this.range_[1] + 1);
    if (this.limit_ !== null) hit = hit.slice(0, this.limit_);
    return { data: hit.map((r) => ({ ...r })), error: null };
  }
}

function fakeClient(tables: Record<string, Row[]>, failTables: Record<string, string> = {}): SupabaseClient {
  return { from: (name: string) => new FakeQuery(tables, name, failTables[name]) } as unknown as SupabaseClient;
}

const U1 = "11111111-1111-4111-8111-111111111111";

test("RestDb: peta user, user_files, deliverables dengan paginasi", async () => {
  const tables: Record<string, Row[]> = {
    legacy_user_map: [{ legacy_user_id: "a", user_id: U1 }, { legacy_user_id: "b", user_id: "x" }, { legacy_user_id: "c", user_id: "y" }],
    user_files: [{ id: "uf1", user_id: U1, storage_file_id: "s1", bucket_id: "user-files", status: "active" }],
    deliverables: [{ id: "d1", file_id: "uf1" }, { id: "d2", file_id: null }, { id: "d3", file_id: "s1" }],
  };
  const db = new RestDb(fakeClient(tables), 2);
  assert.equal((await db.loadUserMap()).size, 3);
  assert.equal((await db.loadUserFiles()).length, 1);
  assert.deepEqual((await db.loadDeliverableFileIds()).map((d) => d.id), ["d1", "d3"]);
  assert.equal(await db.remapUserFile("uf1", "s1", `${U1}/s1.pdf`, "user-files"), true);
  assert.equal(await db.remapUserFile("uf1", "s1", "lagi", "user-files"), false, "WHERE storage_file_id lama => no-op");
  assert.equal(await db.updateDeliverableFileId("d3", "s1", "uf1"), true);
  assert.equal(await db.updateDeliverableFileId("d3", "s1", "uf1"), false);
  assert.equal(tables.user_files[0].storage_file_id, `${U1}/s1.pdf`);
});

test("RestDb: scan/update/count URL lama idempoten, URL eksternal tak tersentuh", async () => {
  const spec = URL_COLUMNS.find((s) => s.table === "umkm_profiles")!;
  const tables: Record<string, Row[]> = {
    umkm_profiles: [
      { id: "p1", logo_url: oldUrl("logos", "l1") },
      { id: "p2", logo_url: "https://drive.google.com/x/storage/buckets" },
      { id: "p3", logo_url: null },
      { id: "p4", logo_url: oldUrl("logos", "l4") },
    ],
  };
  const db = new RestDb(fakeClient(tables), 2);
  const cells = await db.scanOldUrls(spec);
  assert.deepEqual(cells.map((c) => c.pk), ["p1", "p4"]);
  assert.equal(await db.countOldUrls(spec), 2);
  assert.equal(await db.updateUrl(spec, "p1", cells[0].value, "https://baru"), true);
  assert.equal(await db.updateUrl(spec, "p1", cells[0].value, "https://baru2"), false);
  assert.equal(await db.countOldUrls(spec), 1);
  assert.equal(tables.umkm_profiles[0].logo_url, "https://baru");
});

test("RestDb: kolom tak ada (42703/PGRST204) => hasColumn false; error lain dilempar tanpa pesan sumber", async () => {
  const spec = URL_COLUMNS[0];
  assert.equal(await new RestDb(fakeClient({}, { [spec.table]: "42703" })).hasColumn(spec), false);
  assert.equal(await new RestDb(fakeClient({}, { [spec.table]: "PGRST204" })).hasColumn(spec), false);
  assert.equal(await new RestDb(fakeClient({ [spec.table]: [] })).hasColumn(spec), true);
  await assert.rejects(() => new RestDb(fakeClient({}, { [spec.table]: "XX000" })).hasColumn(spec), RestCallError);
});

test("SupabaseStoragePort: upsert:false + contentType; 404 => null; 409 => exists; error lain => StorageCallError tanpa pesan sumber", async () => {
  const calls: Array<{ op: string; bucket: string; path: string; opts?: unknown }> = [];
  let infoErr: Record<string, unknown> | null = { status: 404, message: "Object not found" };
  let upErr: Record<string, unknown> | null = null;
  const admin = {
    storage: {
      from: (bucket: string) => ({
        info: async (p: string) => {
          calls.push({ op: "info", bucket, path: p });
          return infoErr ? { data: null, error: infoErr } : { data: { size: 42 }, error: null };
        },
        upload: async (p: string, _b: Buffer, o: unknown) => {
          calls.push({ op: "upload", bucket, path: p, opts: o });
          return upErr ? { data: null, error: upErr } : { data: { path: p }, error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;
  const s = new SupabaseStoragePort(admin);
  assert.equal(await s.head("logos", "u/a.png"), null);
  infoErr = null;
  assert.deepEqual(await s.head("logos", "u/a.png"), { size: 42 });
  assert.equal(await s.upload("logos", "u/a.png", Buffer.from("x"), "image/png"), "created");
  assert.deepEqual(calls.at(-1)?.opts, { upsert: false, contentType: "image/png" });
  upErr = { status: 409, statusCode: "409", message: "The resource already exists" };
  assert.equal(await s.upload("logos", "u/a.png", Buffer.from("x"), "image/png"), "exists");
  upErr = { status: 500, message: "boom https://rahasia.example/path/nama-file.png" };
  await assert.rejects(
    () => s.upload("logos", "u/a.png", Buffer.from("x"), "image/png"),
    (e: unknown) => e instanceof StorageCallError && e.status === 500 && !e.message.includes("rahasia") && !e.message.includes("http"),
  );
  infoErr = { status: 503, message: "x" };
  await assert.rejects(() => s.head("logos", "u/a.png"), StorageCallError);
});

test("RestDb: insertRejects memakai kolom skema migration_rejects; scanUnlistedColumns = null", async () => {
  const tables: Record<string, Row[]> = {};
  const db = new RestDb(fakeClient(tables));
  await db.insertRejects("run1", [{ sourceTable: "storage/logos", sourceId: "f1", reason: "owner_tidak_diketahui", detail: { ownerSource: "unknown" } }]);
  assert.deepEqual(tables.migration_rejects[0], {
    run_id: "run1",
    source_table: "storage/logos",
    source_id: "f1",
    reason: "owner_tidak_diketahui",
    detail: { ownerSource: "unknown" },
  });
  assert.equal(await db.scanUnlistedColumns(), null);
});
