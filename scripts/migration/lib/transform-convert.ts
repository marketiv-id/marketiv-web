/**
 * Konversi tipe baris Appwrite → Postgres (logika MURNI, tanpa DB/jaringan).
 *
 * Aturan (lihat ColumnKind di mapping.ts):
 *  - snake_case lewat peta kolom; JSON-string → jsonb (gagal parse → null / [] + note);
 *  - tanggal: hanya format ISO-8601 yang diterima. String TANPA zona waktu dianggap
 *    WIB (+07:00) untuk kolom "ts_lenient" (mis. offers.deadline; note
 *    `deadline_tanpa_zona_dianggap_wib`) dan UTC untuk kolom "ts" (note `<kolom>_tanpa_zona_dianggap_utc`);
 *  - $createdAt/$updatedAt → created_at/updated_at (kolom app `createdAt` menang bila terisi);
 *  - kolom user (ID Auth lama) diganti uuid lewat legacy_user_map.
 *
 * Pesan reject hanya memuat NAMA kolom, tidak pernah nilainya (nilai bisa PII).
 */
import type { ColumnMap, TableMap } from "../mapping.ts";
import type { Row } from "./types.ts";

export type PgRow = Record<string, unknown>;

/** Baris sumber ditolak (bukan error program). `reason` = kode stabil tanpa PII. */
export class RowRejected extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "RowRejected";
    this.reason = reason;
  }
}

export interface ConvertCtx {
  /** ID Auth Appwrite lama → uuid Supabase (isi legacy_user_map). */
  userMap: ReadonlyMap<string, string>;
  /** Catat satu kejadian non-fatal (kunci tanpa PII). */
  note: (key: string) => void;
}

/** Offset WIB dalam menit. */
export const WIB_OFFSET_MIN = 7 * 60;

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * Parse tanggal ISO secara deterministik (tidak bergantung zona waktu mesin).
 * Mengembalikan ISO UTC, atau null bila tidak valid. `hadZone` = string memuat zona.
 */
export function parseIsoTimestamp(
  input: string,
  defaultOffsetMin: number,
): { iso: string; hadZone: boolean } | null {
  const m = TS_RE.exec(input.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const h = m[4] === undefined ? 0 : Number(m[4]);
  const mi = m[5] === undefined ? 0 : Number(m[5]);
  const s = m[6] === undefined ? 0 : Number(m[6]);
  const ms = m[7] === undefined ? 0 : Number(m[7].padEnd(3, "0").slice(0, 3));
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  if (h > 23 || mi > 59 || s > 59) return null;
  let offset = defaultOffsetMin;
  const hadZone = m[8] !== undefined;
  if (hadZone) {
    const z = m[8].toUpperCase();
    if (z === "Z") offset = 0;
    else {
      const sign = z[0] === "-" ? -1 : 1;
      const digits = z.slice(1).replace(":", "");
      const oh = Number(digits.slice(0, 2));
      const om = digits.length > 2 ? Number(digits.slice(2, 4)) : 0;
      if (oh > 23 || om > 59) return null;
      offset = sign * (oh * 60 + om);
    }
  }
  const epoch = Date.UTC(y, mo - 1, d, h, mi, s, ms) - offset * 60_000;
  return { iso: new Date(epoch).toISOString(), hadZone };
}

function toTimestamp(v: unknown, col: ColumnMap, lenient: boolean, ctx: ConvertCtx): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string") throw new RowRejected(`${lenient ? "tanggal_tidak_valid" : "datetime_tidak_valid"}:${col.pg}`);
  const parsed = parseIsoTimestamp(v, lenient ? WIB_OFFSET_MIN : 0);
  if (!parsed) throw new RowRejected(`${lenient ? "tanggal_tidak_valid" : "datetime_tidak_valid"}:${col.pg}`);
  if (!parsed.hadZone) ctx.note(`${col.pg}_tanpa_zona_dianggap_${lenient ? "wib" : "utc"}`);
  return parsed.iso;
}

function toInteger(v: unknown, col: ColumnMap): number {
  let n: number;
  if (typeof v === "number") n = v;
  else if (typeof v === "string" && /^-?\d+$/.test(v.trim())) n = Number(v.trim());
  else throw new RowRejected(`bukan_bilangan_bulat:${col.pg}`);
  if (!Number.isSafeInteger(n)) throw new RowRejected(`bukan_bilangan_bulat:${col.pg}`);
  return n;
}

function parseJson(v: unknown): { ok: true; value: unknown } | { ok: false } {
  if (typeof v !== "string") return { ok: true, value: v };
  try {
    return { ok: true, value: JSON.parse(v) as unknown };
  } catch {
    return { ok: false };
  }
}

const isPlainObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/** Konversi satu nilai sesuai kind kolom. null = "tidak dikirim" (DB memakai default kolom). */
export function convertValue(col: ColumnMap, v: unknown, ctx: ConvertCtx): unknown {
  if (v === undefined || v === null) return null;
  switch (col.kind) {
    case "text": {
      if (typeof v === "string") {
        if (v.includes("\u0000")) {
          ctx.note(`nul_dibuang:${col.pg}`); // Postgres menolak NUL (22021)
          return v.replaceAll("\u0000", "");
        }
        return v;
      }
      if (typeof v === "number" || typeof v === "boolean") return String(v);
      throw new RowRejected(`bukan_teks:${col.pg}`);
    }
    case "lower":
      if (typeof v !== "string") throw new RowRejected(`bukan_teks:${col.pg}`);
      return v.trim().toLowerCase();
    case "int":
    case "money":
      return toInteger(v, col);
    case "number": {
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      if (typeof n !== "number" || !Number.isFinite(n)) throw new RowRejected(`bukan_angka:${col.pg}`);
      return n;
    }
    case "bool": {
      if (typeof v === "boolean") return v;
      if (v === "true" || v === 1) return true;
      if (v === "false" || v === 0) return false;
      throw new RowRejected(`bukan_boolean:${col.pg}`);
    }
    case "ts":
      return toTimestamp(v, col, false, ctx);
    case "ts_lenient":
      return toTimestamp(v, col, true, ctx);
    case "user": {
      const key = String(v).trim();
      if (key === "") return null;
      const uuid = ctx.userMap.get(key);
      if (!uuid) {
        if (col.nullable) {
          ctx.note("user_nullable_tak_dikenal");
          return null;
        }
        throw new RowRejected(`user_tidak_dikenal:${col.pg}`);
      }
      return uuid;
    }
    case "text_array": {
      let arr: unknown = v;
      if (typeof v === "string") {
        // "[...]" = JSON; selain itu daftar dipisah koma ("TikTok, Instagram"); string tunggal = satu elemen.
        const p = v.trim().startsWith("[") ? parseJson(v) : { ok: false as const };
        arr = p.ok ? p.value : v.split(",");
      }
      if (!Array.isArray(arr)) throw new RowRejected(`bukan_array:${col.pg}`);
      return arr.map((x) => String(x).trim().toLowerCase()).filter((x) => x !== "");
    }
    case "json_object": {
      if (typeof v === "string" && v.trim() === "") return null;
      const p = parseJson(v);
      if (p.ok && isPlainObject(p.value)) return p.value;
      ctx.note(`json_tidak_valid_dibuang:${col.pg}`);
      return null;
    }
    case "json_array": {
      if (typeof v === "string" && v.trim() === "") return [];
      const p = parseJson(v);
      if (p.ok && Array.isArray(p.value)) return p.value;
      ctx.note(`json_tidak_valid_dibuang:${col.pg}`);
      return [];
    }
  }
}

/**
 * Transform generik satu baris: kolom di peta → snake_case + konversi, plus created_at/updated_at.
 * `id` TIDAK diisi di sini (ditangani pemanggil: users memakai uuid, lainnya `$id`).
 * Nilai null tidak dimasukkan ke hasil → DB memakai default kolom.
 */
export function transformColumns(t: TableMap, row: Row, ctx: ConvertCtx): PgRow {
  const out: PgRow = {};
  for (const [aw, col] of Object.entries(t.columns)) {
    const value = convertValue(col, row[aw], ctx);
    if (value !== null) out[col.pg] = value;
  }
  // Kolom `createdAt`/`updatedAt` buatan app bisa berisi sampah (non-ISO, epoch, angka): jatuh ke $createdAt/$updatedAt
  // sistem Appwrite + catatan, tidak menolak seluruh baris (bisa baris uang). Bila $-nya juga rusak, baru ditolak.
  const stamp = (appKey: string | undefined, sysKey: string, pg: string): string | null => {
    const col = { pg, kind: "ts" as const };
    const app = appKey ? row[appKey] : undefined;
    if (app !== undefined && app !== null && app !== "") {
      try {
        return toTimestamp(app, col, false, ctx);
      } catch (err) {
        if (!(err instanceof RowRejected)) throw err;
        ctx.note("createdat_app_tidak_valid_pakai_system");
      }
    }
    return toTimestamp(row[sysKey], col, false, ctx);
  };
  const created = stamp(t.createdAtFrom, "$createdAt", "created_at");
  const updated = stamp(t.updatedAtFrom, "$updatedAt", "updated_at");
  if (created) out.created_at = created;
  if (updated) out.updated_at = updated;
  return out;
}

/** `$id` Appwrite → id baris Postgres; kosong = reject. */
export function rowId(row: Row): string {
  const id = typeof row.$id === "string" ? row.$id.trim() : "";
  if (id === "") throw new RowRejected("id_kosong");
  return id;
}
