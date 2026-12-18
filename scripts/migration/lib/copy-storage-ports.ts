/**
 * Port I/O copy-storage: Storage (upload/HEAD) dan DB (peta user, user_files, kolom URL, migration_rejects).
 * Setiap port punya implementasi nyata (supabase-js / pg) dan uji memakai implementasi memori/pg lokal.
 * Tidak ada log URL/nama file di sini.
 */
import fs from "node:fs";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Target } from "./cli.ts";
import { GuardError, UsageError } from "./exit.ts";
import { BUCKET_RULES, isTwoSegmentPath, type Detail, type UserFileRow } from "./storage-rewrite.ts";
import { OLD_URL_SQL_PATTERN } from "./storage-url.ts";

// ---------------------------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------------------------

export interface StoragePort {
  /** Ukuran objek (byte) atau null bila tidak ada. */
  head(bucket: string, objectPath: string): Promise<{ size: number } | null>;
  /** Upload tanpa menimpa (upsert:false). `exists` = objek sudah ada (balapan), pemanggil HEAD ulang. */
  upload(bucket: string, objectPath: string, bytes: Buffer, mime: string): Promise<"created" | "exists">;
  /**
   * Untuk --require-empty (wajib pada --target prod): jumlah objek/folder tingkat atas di SEMUA bucket.
   * Hasil > 0 = storage tidak kosong (nilai bukan total; supabase-js hanya membaca 1 entri per bucket).
   */
  countObjects?(): Promise<number>;
}

interface StorageErrLike {
  status?: number;
  statusCode?: string;
  message?: string;
}

const isNotFound = (e: StorageErrLike): boolean =>
  e.status === 404 || e.statusCode === "404" || /not.?found|no such/i.test(e.message ?? "");
const isConflict = (e: StorageErrLike): boolean =>
  e.status === 409 || e.statusCode === "409" || /already exists|duplicate/i.test(e.message ?? "");

/** Implementasi nyata: supabase-js Storage (service role). Pesan error sumber tidak diteruskan apa adanya. */
export class SupabaseStoragePort implements StoragePort {
  private readonly admin: SupabaseClient;
  constructor(admin: SupabaseClient) {
    this.admin = admin;
  }

  async head(bucket: string, objectPath: string): Promise<{ size: number } | null> {
    const { data, error } = await this.admin.storage.from(bucket).info(objectPath);
    if (error) {
      if (isNotFound(error as StorageErrLike)) return null;
      throw new StorageCallError("info", (error as StorageErrLike).status);
    }
    const size = (data as { size?: number }).size;
    return { size: typeof size === "number" ? size : -1 };
  }

  async upload(bucket: string, objectPath: string, bytes: Buffer, mime: string): Promise<"created" | "exists"> {
    const { error } = await this.admin.storage.from(bucket).upload(objectPath, bytes, { upsert: false, contentType: mime });
    if (!error) return "created";
    if (isConflict(error as StorageErrLike)) return "exists";
    throw new StorageCallError("upload", (error as StorageErrLike).status);
  }

  async countObjects(): Promise<number> {
    const { data: buckets, error } = await this.admin.storage.listBuckets();
    if (error) throw new StorageCallError("listBuckets", (error as StorageErrLike).status);
    let n = 0;
    for (const b of buckets) {
      const { data, error: e } = await this.admin.storage.from(b.id).list("", { limit: 1 });
      if (e) throw new StorageCallError("list", (e as StorageErrLike).status);
      n += data.length;
    }
    return n;
  }
}

/** Error Storage ringkas (tanpa pesan bebas yang bisa memuat path/URL). `status` dipakai untuk keputusan retry. */
export class StorageCallError extends Error {
  readonly status: number | undefined;
  constructor(op: string, status: number | undefined) {
    super(`storage ${op} gagal (status=${status ?? "n/a"})`);
    this.name = "StorageCallError";
    this.status = status;
  }
}

/** Minimal dari pg.Pool/Client yang dipakai di sini. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
}

/**
 * Pengganti Storage API untuk Postgres LOKAL (shim tanpa Storage API): menulis metadata ke `storage.objects`
 * dan blob ke `<root>/<bucket>/<path>` agar HEAD/ukuran dapat diuji. HANYA target local.
 */
export class PgStoragePort implements StoragePort {
  private readonly pg: Queryable;
  private readonly root: string;

  constructor(pg: Queryable, root: string, target: Target) {
    if (target !== "local") throw new GuardError("PgStoragePort hanya boleh untuk --target local");
    this.pg = pg;
    this.root = path.resolve(root);
  }

  /** Path berkas aman: bucket dikenal, objek tepat 2 segmen, hasil resolve tetap di dalam root. */
  private blobPath(bucket: string, objectPath: string): string {
    if (!Object.hasOwn(BUCKET_RULES, bucket) || !isTwoSegmentPath(objectPath)) throw new UsageError("bucket/path objek tidak valid");
    const full = path.resolve(this.root, bucket, objectPath);
    if (!full.startsWith(this.root + path.sep)) throw new UsageError("path objek keluar dari folder storage lokal");
    return full;
  }

  async head(bucket: string, objectPath: string): Promise<{ size: number } | null> {
    const file = this.blobPath(bucket, objectPath);
    const row = await this.pg.query("select 1 from storage.objects where bucket_id = $1 and name = $2", [bucket, objectPath]);
    if (row.rows.length === 0 || !fs.existsSync(file)) return null;
    return { size: fs.statSync(file).size };
  }

  async upload(bucket: string, objectPath: string, bytes: Buffer, mime: string): Promise<"created" | "exists"> {
    const file = this.blobPath(bucket, objectPath);
    const existing = await this.pg.query("select 1 from storage.objects where bucket_id = $1 and name = $2", [bucket, objectPath]);
    if (existing.rows.length > 0) return "exists";
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const part = `${file}.part`;
    fs.writeFileSync(part, bytes, { mode: 0o600 });
    fs.renameSync(part, file);
    const owner = objectPath.split("/")[0];
    await this.pg.query(
      `insert into storage.objects (bucket_id, name, owner, metadata)
       values ($1, $2, $3::uuid, $4::jsonb) on conflict (bucket_id, name) do nothing`,
      [bucket, objectPath, owner, JSON.stringify({ size: bytes.length, mimetype: mime, cacheControl: "max-age=3600" })],
    );
    return "created";
  }

  async countObjects(): Promise<number> {
    const r = await this.pg.query("select count(*)::int as n from storage.objects");
    return Number(r.rows[0]?.n ?? 0);
  }
}

// ---------------------------------------------------------------------------------------------
// DB
// ---------------------------------------------------------------------------------------------

/** Kolom URL yang ditulis ulang. `pk` = kolom kunci baris. */
export interface UrlColumnSpec {
  table: string;
  pk: string;
  column: string;
}

export const URL_COLUMNS: readonly UrlColumnSpec[] = [
  { table: "umkm_profiles", pk: "id", column: "logo_url" },
  { table: "creator_profiles", pk: "id", column: "avatar_url" },
  { table: "creator_profiles", pk: "id", column: "banner_url" },
  { table: "campaigns", pk: "id", column: "thumbnail_url" },
  { table: "creator_portfolios", pk: "id", column: "thumbnail_url" },
  { table: "creator_portfolios", pk: "id", column: "portfolio_url" },
  { table: "campaign_assets", pk: "id", column: "file_url" },
  { table: "deliverables", pk: "id", column: "file_url" },
  { table: "ratecard_deliverable_validations", pk: "id", column: "evidence_url_snapshot" },
  // appeals.evidence bertipe text (0001), bisa berisi URL.
  { table: "appeals", pk: "id", column: "evidence" },
];

export interface UrlCell {
  pk: string;
  value: string;
}

export interface RejectRow {
  sourceTable: string;
  sourceId: string;
  reason: string;
  detail: Detail;
}

export interface DeliverableRef {
  id: string;
  file_id: string;
}

export interface DbPort {
  /** legacy_user_id -> uuid. */
  loadUserMap(): Promise<Map<string, string>>;
  loadUserFiles(): Promise<UserFileRow[]>;
  /** Kolom ada di skema? (kolom yang tak ada diabaikan + dicatat). */
  hasColumn(spec: UrlColumnSpec): Promise<boolean>;
  /** Baris yang kolomnya masih berisi pola URL lama. */
  scanOldUrls(spec: UrlColumnSpec): Promise<UrlCell[]>;
  /** UPDATE ... WHERE pk AND kolom = nilai lama AND kolom ~ pola lama. true bila 1 baris berubah. */
  updateUrl(spec: UrlColumnSpec, pk: string, oldValue: string, newValue: string): Promise<boolean>;
  /** Jumlah baris yang masih memuat pola lama. */
  countOldUrls(spec: UrlColumnSpec): Promise<number>;
  /** Re-point user_files ke path/bucket baru. WHERE id AND storage_file_id = lama. */
  remapUserFile(id: string, oldStorageFileId: string, newStorageFileId: string, newBucket: string): Promise<boolean>;
  /** deliverables dengan file_id terisi. */
  loadDeliverableFileIds(): Promise<DeliverableRef[]>;
  updateDeliverableFileId(id: string, oldFileId: string, newFileId: string): Promise<boolean>;
  insertRejects(runId: string, rejects: readonly RejectRow[]): Promise<void>;
  /** Informasi saja: kolom text/jsonb LAIN di skema public yang masih memuat pola lama (hanya via pg). */
  scanUnlistedColumns(): Promise<Array<{ table: string; column: string; count: number }> | null>;
  close(): Promise<void>;
}

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
function ident(s: string): string {
  if (!IDENT_RE.test(s)) throw new UsageError("identifier SQL tidak valid");
  return `"${s}"`;
}
const qcol = (spec: UrlColumnSpec): { t: string; pk: string; c: string } => ({
  t: `public.${ident(spec.table)}`,
  pk: ident(spec.pk),
  c: ident(spec.column),
});

/** Implementasi lewat pg langsung (staging dengan SUPABASE_STAGING_DB_URL, atau Postgres lokal). */
export class PgDb implements DbPort {
  private readonly pg: Queryable;
  private readonly closer: () => Promise<void>;
  constructor(pg: Queryable, closer: () => Promise<void> = async () => {}) {
    this.pg = pg;
    this.closer = closer;
  }

  async loadUserMap(): Promise<Map<string, string>> {
    const r = await this.pg.query("select legacy_user_id, user_id::text as user_id from public.legacy_user_map");
    return new Map(r.rows.map((x) => [String(x.legacy_user_id), String(x.user_id)]));
  }

  async loadUserFiles(): Promise<UserFileRow[]> {
    const r = await this.pg.query("select id, user_id::text as user_id, storage_file_id, bucket_id, status from public.user_files");
    return r.rows as unknown as UserFileRow[];
  }

  async hasColumn(spec: UrlColumnSpec): Promise<boolean> {
    const r = await this.pg.query(
      "select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2",
      [spec.table, spec.column],
    );
    return r.rows.length > 0;
  }

  async scanOldUrls(spec: UrlColumnSpec): Promise<UrlCell[]> {
    const { t, pk, c } = qcol(spec);
    const r = await this.pg.query(`select ${pk}::text as pk, ${c}::text as value from ${t} where ${c} ~ $1 order by ${pk}`, [OLD_URL_SQL_PATTERN]);
    return r.rows.map((x) => ({ pk: String(x.pk), value: String(x.value) }));
  }

  async updateUrl(spec: UrlColumnSpec, pk: string, oldValue: string, newValue: string): Promise<boolean> {
    const { t, pk: pkc, c } = qcol(spec);
    const r = await this.pg.query(`update ${t} set ${c} = $1 where ${pkc}::text = $2 and ${c} = $3 and ${c} ~ $4`, [
      newValue,
      pk,
      oldValue,
      OLD_URL_SQL_PATTERN,
    ]);
    return (r.rowCount ?? 0) === 1;
  }

  async countOldUrls(spec: UrlColumnSpec): Promise<number> {
    const { t, c } = qcol(spec);
    const r = await this.pg.query(`select count(*)::int as n from ${t} where ${c} ~ $1`, [OLD_URL_SQL_PATTERN]);
    return Number(r.rows[0].n);
  }

  async remapUserFile(id: string, oldId: string, newId: string, newBucket: string): Promise<boolean> {
    const r = await this.pg.query("update public.user_files set storage_file_id = $1, bucket_id = $2 where id = $3 and storage_file_id = $4", [
      newId,
      newBucket,
      id,
      oldId,
    ]);
    return (r.rowCount ?? 0) === 1;
  }

  async loadDeliverableFileIds(): Promise<DeliverableRef[]> {
    const r = await this.pg.query("select id, file_id from public.deliverables where file_id is not null");
    return r.rows.map((x) => ({ id: String(x.id), file_id: String(x.file_id) }));
  }

  async updateDeliverableFileId(id: string, oldFileId: string, newFileId: string): Promise<boolean> {
    const r = await this.pg.query("update public.deliverables set file_id = $1 where id = $2 and file_id = $3", [newFileId, id, oldFileId]);
    return (r.rowCount ?? 0) === 1;
  }

  async insertRejects(runId: string, rejects: readonly RejectRow[]): Promise<void> {
    for (const r of rejects) {
      await this.pg.query(
        `insert into public.migration_rejects (run_id, source_table, source_id, reason, detail)
         values ($1, $2, $3, $4, $5::jsonb)
         on conflict on constraint migration_rejects_run_source_reason_key do nothing`,
        [runId, r.sourceTable, r.sourceId, r.reason, JSON.stringify(r.detail)],
      );
    }
  }

  async scanUnlistedColumns(): Promise<Array<{ table: string; column: string; count: number }>> {
    const known = new Set(URL_COLUMNS.map((s) => `${s.table}.${s.column}`));
    const cols = await this.pg.query(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'public' and data_type in ('text', 'character varying', 'jsonb', 'json')
          and table_name <> 'migration_rejects'
        order by table_name, column_name`,
    );
    const out: Array<{ table: string; column: string; count: number }> = [];
    for (const row of cols.rows) {
      const table = String(row.table_name);
      const column = String(row.column_name);
      if (known.has(`${table}.${column}`)) continue;
      const r = await this.pg.query(`select count(*)::int as n from public.${ident(table)} where ${ident(column)}::text ~ $1`, [OLD_URL_SQL_PATTERN]);
      const n = Number(r.rows[0].n);
      if (n > 0) out.push({ table, column, count: n });
    }
    return out;
  }

  close(): Promise<void> {
    return this.closer();
  }
}

/** Implementasi REST (supabase-js/PostgREST) saat tak ada koneksi pg: per baris, paginasi range. */
export class RestDb implements DbPort {
  private readonly admin: SupabaseClient;
  private readonly pageSize: number;
  constructor(admin: SupabaseClient, pageSize = 1000) {
    this.admin = admin;
    this.pageSize = pageSize;
  }

  private async pageAll<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string } | null }>): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += this.pageSize) {
      const { data, error } = await fetchPage(from, from + this.pageSize - 1);
      if (error) throw new RestCallError(error.code);
      const rows = data ?? [];
      out.push(...rows);
      if (rows.length < this.pageSize) return out;
    }
  }

  async loadUserMap(): Promise<Map<string, string>> {
    const rows = await this.pageAll<{ legacy_user_id: string; user_id: string }>((a, b) =>
      this.admin.from("legacy_user_map").select("legacy_user_id,user_id").order("legacy_user_id").range(a, b),
    );
    return new Map(rows.map((r) => [r.legacy_user_id, r.user_id]));
  }

  async loadUserFiles(): Promise<UserFileRow[]> {
    return this.pageAll<UserFileRow>((a, b) =>
      this.admin.from("user_files").select("id,user_id,storage_file_id,bucket_id,status").order("id").range(a, b),
    );
  }

  async hasColumn(spec: UrlColumnSpec): Promise<boolean> {
    const { error } = await this.admin.from(spec.table).select(`${spec.pk},${spec.column}`).limit(1);
    if (!error) return true;
    // 42703 = undefined_column (Postgres), PGRST204/PGRST200-series = kolom tak ada di schema cache.
    if (error.code === "42703" || error.code === "PGRST204" || error.code === "PGRST205") return false;
    throw new RestCallError(error.code);
  }

  async scanOldUrls(spec: UrlColumnSpec): Promise<UrlCell[]> {
    const rows = await this.pageAll<Record<string, unknown>>((a, b) =>
      // Nama kolom dinamis: cast ke "*" hanya untuk tipe (runtime tetap `pk,kolom`).
      this.admin.from(spec.table).select(`${spec.pk},${spec.column}` as "*").ilike(spec.column, "%/storage/buckets/%").order(spec.pk).range(a, b),
    );
    const re = new RegExp(OLD_URL_SQL_PATTERN);
    return rows
      .filter((r) => typeof r[spec.column] === "string" && re.test(r[spec.column] as string))
      .map((r) => ({ pk: String(r[spec.pk]), value: r[spec.column] as string }));
  }

  async updateUrl(spec: UrlColumnSpec, pk: string, oldValue: string, newValue: string): Promise<boolean> {
    const { data, error } = await this.admin
      .from(spec.table)
      .update({ [spec.column]: newValue })
      .eq(spec.pk, pk)
      .eq(spec.column, oldValue)
      .select(spec.pk);
    if (error) throw new RestCallError(error.code);
    return (data?.length ?? 0) === 1;
  }

  async countOldUrls(spec: UrlColumnSpec): Promise<number> {
    return (await this.scanOldUrls(spec)).length;
  }

  async remapUserFile(id: string, oldId: string, newId: string, newBucket: string): Promise<boolean> {
    const { data, error } = await this.admin
      .from("user_files")
      .update({ storage_file_id: newId, bucket_id: newBucket })
      .eq("id", id)
      .eq("storage_file_id", oldId)
      .select("id");
    if (error) throw new RestCallError(error.code);
    return (data?.length ?? 0) === 1;
  }

  async loadDeliverableFileIds(): Promise<DeliverableRef[]> {
    return this.pageAll<DeliverableRef>((a, b) =>
      this.admin.from("deliverables").select("id,file_id").not("file_id", "is", null).order("id").range(a, b),
    );
  }

  async updateDeliverableFileId(id: string, oldFileId: string, newFileId: string): Promise<boolean> {
    const { data, error } = await this.admin.from("deliverables").update({ file_id: newFileId }).eq("id", id).eq("file_id", oldFileId).select("id");
    if (error) throw new RestCallError(error.code);
    return (data?.length ?? 0) === 1;
  }

  async insertRejects(runId: string, rejects: readonly RejectRow[]): Promise<void> {
    if (rejects.length === 0) return;
    const rows = rejects.map((r) => ({ run_id: runId, source_table: r.sourceTable, source_id: r.sourceId, reason: r.reason, detail: r.detail }));
    const { error } = await this.admin
      .from("migration_rejects")
      .upsert(rows, { onConflict: "run_id,source_table,source_id,reason", ignoreDuplicates: true });
    if (error) throw new RestCallError(error.code);
  }

  async scanUnlistedColumns(): Promise<null> {
    return null;
  }

  async close(): Promise<void> {}
}

/** Error REST ringkas: hanya kode (pesan PostgREST bisa memuat nilai baris). */
export class RestCallError extends Error {
  readonly code: string | undefined;
  constructor(code: string | undefined) {
    super(`panggilan REST gagal (code=${code ?? "n/a"})`);
    this.name = "RestCallError";
    this.code = code;
  }
}
