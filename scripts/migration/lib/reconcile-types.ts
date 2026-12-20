/** Tipe bersama reconcile: hasil cek, antarmuka akses data (pg / REST), konteks eksekusi. */
import type { RunDir } from "./run-dir.ts";
import type { Row } from "./types.ts";

export type CheckStatus = "PASS" | "FAIL" | "WARN" | "SKIP";

/** Nilai yang boleh muncul di laporan: angka, teks pendek, atau peta nama->angka. DILARANG isi baris (PII). */
export type Shown = number | string | null | Record<string, number | string>;

export interface Check {
  /** ID tetap, mis. `a-rows`, `b-wallet`. */
  id: string;
  title: string;
  status: CheckStatus;
  expected: Shown;
  actual: Shown;
  /** Ringkasan satu paragraf. Hanya angka/ID/nama tabel. */
  detail: string;
  /** Baris rincian (ID saja, tanpa email/nama/URL/rekening). */
  items?: string[];
  /** SKIP karena backend tak mampu (mis. REST): dihitung WARN untuk verdict. */
  countsAsWarn?: boolean;
  ms?: number;
}

/** Antarmuka query SQL. Hanya backend pg yang mengimplementasikan `query`. */
export interface Db {
  readonly kind: "pg" | "rest";
  /** SQL parametrik (pg). Backend REST melempar RestUnsupportedError. */
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Hanya backend REST (service role / PostgREST). */
  readonly rest?: RestApi;
}

/** Subset PostgREST yang dipakai reconcile. Cukup count dan select terpaginasi. */
export interface RestApi {
  count(table: string): Promise<number>;
  /** Semua baris (dipaginasi di dalam), urut menurut `orderBy`. */
  select(table: string, columns: string[], orderBy: string): Promise<Row[]>;
  /** ID bucket Storage, bila bisa dilist. */
  listBuckets?(): Promise<string[]>;
}

export class RestUnsupportedError extends Error {
  constructor(what: string) {
    super(`tidak bisa dijalankan lewat REST: ${what}`);
    this.name = "RestUnsupportedError";
  }
}

export interface HeadResult {
  status: number | null;
  error?: string;
}

export interface ReconcileOptions {
  run: RunDir;
  db: Db;
  /** Mode pra-flight cutover: item transisi = FAIL (selain itu WARN). */
  cutover: boolean;
  failOnWarn: boolean;
  /** `tabel:alasan` yang dijelaskan (reject boleh ada). `*` = semua alasan / semua tabel. */
  allowReject: string[];
  /** auto | all | <run_id>. */
  rejectsScope: string;
  /** Subset cek (huruf awal atau ID penuh). Kosong = semua. */
  only?: string[];
  /** Host yang boleh di-HEAD (sisanya = URL eksternal, dilewati + dihitung). */
  allowedHosts: string[];
  /** Origin aplikasi (URL privat `<origin>/api/files/<id>/url`). Hanya informasi. */
  appOrigin?: string;
  /** fetch untuk HEAD; default fetch global. */
  fetch?: typeof fetch;
  /** Pembuat signed URL objek privat (service role). Wajib bila signedCheck. */
  signUrl?: (bucket: string, userId: string, storageFileId: string) => Promise<string | null>;
  signedCheck: boolean;
  headConcurrency?: number;
  headTimeoutMs?: number;
  headRetries?: number;
  now?: () => Date;
  log?: (e: { event: string; level?: "debug" | "info" | "warn" | "error"; table?: string; count?: number; ms?: number; reason?: string; id?: string }) => void;
}
