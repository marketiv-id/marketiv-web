/**
 * Logika MURNI copy-storage (tanpa jaringan/berkas/DB): peta bucket Appwrite -> Supabase, aturan bucket
 * (0012_storage.sql), pembuat path objek, perencanaan upload per file, dan penulisan ulang string URL.
 *
 * Path objek: `{user_uuid}/{legacy_file_id}.{ext}` (SATU folder, tepat 2 segmen; parser
 * src/lib/supabase/storage.ts menolak selain itu).
 */
import { isSafeId } from "./export-common.ts";
import { OLD_URL_RE, parseOldUrl, type OldFileRef } from "./storage-url.ts";

// ---------------------------------------------------------------------------------------------
// Bucket
// ---------------------------------------------------------------------------------------------

export interface BucketRule {
  public: boolean;
  /** Batas ukuran file (byte desimal, sama dengan file_size_limit 0012). */
  maxBytes: number;
  /** null = semua MIME diizinkan (allowed_mime_types NULL). */
  mimes: readonly string[] | null;
}

const IMG = ["image/jpeg", "image/png", "image/webp"] as const;

/** Salinan aturan 0012_storage.sql. Ada uji yang mem-parse migration dan membandingkan (anti-drift). */
export const BUCKET_RULES: Readonly<Record<string, BucketRule>> = {
  avatars: { public: true, maxBytes: 5_000_000, mimes: IMG },
  "creator-banners": { public: true, maxBytes: 5_000_000, mimes: IMG },
  logos: { public: true, maxBytes: 5_000_000, mimes: [...IMG, "image/svg+xml"] },
  portfolios: { public: true, maxBytes: 50_000_000, mimes: [...IMG, "application/pdf", "video/mp4"] },
  "campaign-assets": { public: true, maxBytes: 50_000_000, mimes: null },
  deliverables: { public: false, maxBytes: 50_000_000, mimes: null },
  "fraud-evidence": { public: false, maxBytes: 5_000_000, mimes: ["image/jpeg", "image/png", "application/pdf"] },
  "user-files": {
    public: false,
    maxBytes: 20 * 1024 * 1024,
    mimes: [
      "image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml",
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "video/mp4", "video/quicktime", "video/x-msvideo",
    ],
  },
};

/**
 * Peta ID bucket Appwrite -> ID bucket Supabase. 0012 memakai ID yang SAMA dengan Appwrite, jadi 1:1.
 * Bucket Appwrite di luar daftar ini tidak punya tujuan (file ditolak `bucket_tidak_dikenal`).
 */
export const BUCKET_MAP: Readonly<Record<string, string>> = Object.fromEntries(Object.keys(BUCKET_RULES).map((b) => [b, b]));

/** Bucket privat tujuan bagi file privat yang nyasar di bucket publik. */
export const DEFAULT_PRIVATE_BUCKET = "user-files";

export function mapBucket(appwriteBucket: string): string | null {
  return Object.hasOwn(BUCKET_MAP, appwriteBucket) ? BUCKET_MAP[appwriteBucket] : null;
}

export function isPublicBucket(supabaseBucket: string): boolean {
  return BUCKET_RULES[supabaseBucket]?.public === true;
}

export function isPrivateBucket(supabaseBucket: string): boolean {
  return BUCKET_RULES[supabaseBucket]?.public === false;
}

// ---------------------------------------------------------------------------------------------
// Ekstensi, MIME, path
// ---------------------------------------------------------------------------------------------

/** `image/png; charset=x` -> `image/png`. */
export function normalizeMime(mime: unknown): string {
  return typeof mime === "string" ? mime.split(";")[0].trim().toLowerCase() : "";
}

const MIME_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/x-msvideo": "avi",
};

/** Ekstensi dari nama file (jika valid: 1-8 alfanumerik), lalu dari MIME, terakhir `bin`. Selalu huruf kecil. */
export function extensionFor(name: unknown, mime: unknown): string {
  if (typeof name === "string") {
    const dot = name.lastIndexOf(".");
    if (dot >= 0 && dot < name.length - 1) {
      const ext = name.slice(dot + 1).toLowerCase();
      if (/^[a-z0-9]{1,8}$/.test(ext)) return ext;
    }
  }
  return MIME_EXT[normalizeMime(mime)] ?? "bin";
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `{userId}/{legacyFileId}.{ext}`. Melempar bila userId bukan UUID atau fileId/ext tak aman (cegah traversal). */
export function buildObjectPath(userId: string, legacyFileId: string, ext: string): string {
  if (!UUID_RE.test(userId)) throw new Error("userId path bukan UUID");
  if (!isSafeId(legacyFileId)) throw new Error("legacyFileId tak aman untuk path");
  if (!/^[a-z0-9]{1,8}$/.test(ext)) throw new Error("ekstensi tak aman untuk path");
  return `${userId}/${legacyFileId}.${ext}`;
}

/** Cermin aturan parser src/lib/supabase/storage.ts: tepat 2 segmen, tanpa `..`. */
export function isTwoSegmentPath(p: string): boolean {
  const parts = p.split("/");
  return parts.length === 2 && parts.every((s) => s !== "") && !p.includes("..");
}

/**
 * Kunci "legacy" sebuah `user_files.storage_file_id`: bentuk lama (ID file Appwrite) = apa adanya;
 * bentuk baru (`<uuid>/<legacyId>.<ext>`) = legacyId. Membuat pencocokan tetap jalan setelah di-remap (idempoten).
 */
export function legacyKeyOfStorageId(storageFileId: string): string {
  const slash = storageFileId.lastIndexOf("/");
  if (slash < 0) return storageFileId;
  const base = storageFileId.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/** Sudah berbentuk path baru (mengandung `/`)? */
export const isNewStyleStorageId = (storageFileId: string): boolean => storageFileId.includes("/");

// ---------------------------------------------------------------------------------------------
// Perencanaan upload per file
// ---------------------------------------------------------------------------------------------

/** Baris `_files.jsonl` (hanya field yang dipakai). */
export interface FileRowLike {
  fileId: string;
  bucket: string;
  name?: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  ownerLegacyUserId: string | null;
  ownerSource: "permissions" | "db" | "unknown";
}

/** Baris user_files yang merujuk file (registry file privat). */
export interface UserFileRow {
  id: string;
  user_id: string;
  storage_file_id: string;
  bucket_id: string;
  status: string;
}

export type Detail = Record<string, string | number | boolean | null>;

export interface ObjectPlan {
  bucket: string;
  newBucket: string;
  newPath: string;
  newUserId: string;
  mime: string;
  sizeBytes: number;
  /** true bila file privat nyasar di bucket publik dan dipindah ke bucket privat. */
  movedToPrivate: boolean;
}

export type PlanResult = { ok: true; plan: ObjectPlan } | { ok: false; reason: string; detail?: Detail };

export const REASON = {
  FILE_ID_TIDAK_AMAN: "file_id_tidak_aman",
  BUCKET_TIDAK_DIKENAL: "bucket_tidak_dikenal",
  OWNER_TIDAK_DIKETAHUI: "owner_tidak_diketahui",
  OWNER_TIDAK_COCOK: "owner_tidak_cocok_user_files",
  MIME: "mime_tidak_diizinkan",
  UKURAN: "ukuran_melebihi_batas",
  BLOB_TIDAK_ADA: "blob_tidak_ada",
  BLOB_RUSAK: "blob_rusak",
  SIZE_MISMATCH: "size_mismatch",
} as const;

/**
 * Putuskan bucket + path tujuan satu file, atau alasan penolakan (BUKAN crash).
 *  - owner: `ownerLegacyUserId` harus ada, `ownerSource != unknown`, dan terpetakan di legacy_user_map. Tidak menebak.
 *  - privat nyasar: file di bucket PUBLIK yang terdaftar di `user_files` (registry file privat) dipindah ke bucket
 *    privat: `user_files.bucket_id` bila privat, selain itu `user-files`. (Izin per-file Appwrite TIDAK dipakai
 *    sebagai sinyal: bucket publik memakai fileSecurity=false, jadi izin file tidak bermakna, lihat audit A9.)
 *  - `user_files.user_id` yang terdaftar harus sama dengan owner terpetakan, kalau tidak ditolak (ambigu).
 *  - MIME/ukuran divalidasi terhadap bucket TUJUAN.
 */
export function planObject(row: FileRowLike, userMap: ReadonlyMap<string, string>, registered?: UserFileRow): PlanResult {
  if (!isSafeId(row.fileId)) return { ok: false, reason: REASON.FILE_ID_TIDAK_AMAN };
  const mapped = mapBucket(row.bucket);
  if (mapped === null) return { ok: false, reason: REASON.BUCKET_TIDAK_DIKENAL, detail: { bucket: row.bucket } };

  const legacyOwner = row.ownerLegacyUserId;
  const newUserId = row.ownerSource !== "unknown" && legacyOwner ? userMap.get(legacyOwner) : undefined;
  if (!newUserId) {
    return { ok: false, reason: REASON.OWNER_TIDAK_DIKETAHUI, detail: { ownerSource: row.ownerSource, terpetakan: false } };
  }
  if (registered && registered.user_id !== newUserId) {
    return { ok: false, reason: REASON.OWNER_TIDAK_COCOK, detail: { ownerSource: row.ownerSource } };
  }

  let newBucket = mapped;
  let movedToPrivate = false;
  if (isPublicBucket(mapped) && registered) {
    newBucket = isPrivateBucket(registered.bucket_id) ? registered.bucket_id : DEFAULT_PRIVATE_BUCKET;
    movedToPrivate = true;
  }

  const rule = BUCKET_RULES[newBucket];
  const mime = normalizeMime(row.mimeType);
  if (rule.mimes !== null && !rule.mimes.includes(mime)) {
    return { ok: false, reason: REASON.MIME, detail: { bucket: newBucket, mime: mime.slice(0, 100) } };
  }
  if (!Number.isInteger(row.sizeBytes) || row.sizeBytes < 0 || row.sizeBytes > rule.maxBytes) {
    return { ok: false, reason: REASON.UKURAN, detail: { bucket: newBucket, sizeBytes: row.sizeBytes, maxBytes: rule.maxBytes } };
  }

  const newPath = buildObjectPath(newUserId, row.fileId, extensionFor(row.name, mime));
  return { ok: true, plan: { bucket: row.bucket, newBucket, newPath, newUserId, mime, sizeBytes: row.sizeBytes, movedToPrivate } };
}

// ---------------------------------------------------------------------------------------------
// Penulisan ulang string URL
// ---------------------------------------------------------------------------------------------

/**
 * URL lama LENGKAP: awalan opsional `https://host[/v1]` + pola file + `?project=...`. Disusun dari OLD_URL_RE
 * (lib/storage-url.ts) supaya satu sumber kebenaran. Nilai relatif (tanpa host) tetap cocok.
 */
export const OLD_URL_FULL_RE_SOURCE = `(?:https?://[^\\s"'<>?#]*?)?${OLD_URL_RE.source}`;
export const newOldUrlRegExp = (): RegExp => new RegExp(OLD_URL_FULL_RE_SOURCE, "g");

export type Resolution = { ok: true; url: string } | { ok: false; reason: string; detail?: Detail };

export interface RewriteResult {
  /** Nilai baru; sama dengan input bila `changed=false` atau ada kegagalan. */
  value: string;
  changed: boolean;
  /** Jumlah kemunculan URL lama. */
  matches: number;
  failures: Array<{ reason: string; detail?: Detail }>;
}

export const REASON_URL = {
  PROJECT_ASING: "url_project_asing",
  TERLALU_PANJANG: "url_baru_terlalu_panjang",
} as const;

/** `project` dari query URL lama, atau null. */
export function projectOfOldUrl(url: string): string | null {
  const m = /[?&]project=([^&\s"'#]*)/.exec(url);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * Tulis ulang SEMUA URL Appwrite lama di `value`. Bagian string selain URL tidak diubah; URL eksternal
 * (tidak cocok pola) tidak disentuh. Bila SATU URL gagal di-resolve, seluruh nilai dibiarkan (atomik per sel).
 * `expectedProject`: bila diisi dan URL membawa `?project=` lain, ditolak `url_project_asing`.
 */
export function rewriteOldUrls(
  value: string,
  resolve: (ref: OldFileRef) => Resolution,
  opts: { expectedProject?: string | null; maxLength?: number } = {},
): RewriteResult {
  const failures: RewriteResult["failures"] = [];
  let matches = 0;
  const next = value.replace(newOldUrlRegExp(), (full) => {
    matches++;
    // OLD_URL_RE menelan tanda baca penutup setelah `?project=...` (mis. "url, lalu"); kembalikan ke teks.
    const trail = full.includes("?project=") ? (/[),.;:\]]+$/.exec(full)?.[0] ?? "") : "";
    const m = trail ? full.slice(0, -trail.length) : full;
    const ref = parseOldUrl(m);
    if (!ref) {
      failures.push({ reason: "url_tidak_terurai" });
      return full;
    }
    const project = projectOfOldUrl(m);
    if (opts.expectedProject && project !== null && project !== opts.expectedProject) {
      failures.push({ reason: REASON_URL.PROJECT_ASING, detail: { bucket: ref.bucketId, fileId: ref.fileId } });
      return full;
    }
    const r = resolve(ref);
    if (!r.ok) {
      failures.push({ reason: r.reason, detail: { bucket: ref.bucketId, fileId: ref.fileId, ...(r.detail ?? {}) } });
      return full;
    }
    return r.url + trail;
  });
  if (failures.length > 0) return { value, changed: false, matches, failures };
  if (opts.maxLength !== undefined && next.length > opts.maxLength) {
    return { value, changed: false, matches, failures: [{ reason: REASON_URL.TERLALU_PANJANG, detail: { length: next.length } }] };
  }
  return { value: next, changed: next !== value, matches, failures };
}

/** Banyak URL lama di string (untuk hitung sisa). */
export function countOldUrls(value: string): number {
  return value.match(newOldUrlRegExp())?.length ?? 0;
}
