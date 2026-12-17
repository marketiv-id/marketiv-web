/**
 * Logika murni export-storage (tanpa jaringan/berkas): parse owner dari `$permissions` file Appwrite,
 * owner cadangan dari baris DB hasil export-appwrite, dan bentuk baris `_files.jsonl`.
 */
import { parseOldUrl } from "./storage-url.ts";

export type OwnerSource = "permissions" | "db" | "unknown";

/** Metadata file dari Appwrite (listFiles). Hanya field yang dipakai. */
export interface AppwriteFileMeta {
  $id: string;
  bucketId?: string;
  name?: string;
  mimeType?: string;
  sizeOriginal?: number;
  $createdAt?: string;
  $permissions?: string[];
}

export interface FileIndexRow {
  fileId: string;
  bucket: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  /** `$permissions` asli, tidak diubah. */
  permissions: string[];
  ownerLegacyUserId: string | null;
  ownerSource: OwnerSource;
  sharedWithLegacyUserIds: string[];
}

export interface ParsedPermission {
  action: string;
  role: string;
}

/** `delete("user:abc")` -> {action:"delete", role:"user:abc"}. Bentuk lain -> null. */
export function parsePermission(p: string): ParsedPermission | null {
  const m = /^\s*([a-z]+)\(\s*"([^"]*)"\s*\)\s*$/.exec(p);
  return m ? { action: m[1], role: m[2] } : null;
}

/** `user:ID` atau `user:ID/verified` -> ID. Peran lain (any, users, team:, label:) -> null. */
export function userIdFromRole(role: string): string | null {
  const m = /^user:([^/]+)(?:\/.+)?$/.exec(role);
  return m ? m[1] : null;
}

function usersWithAction(perms: ParsedPermission[], action: string): string[] {
  const out: string[] = [];
  for (const p of perms) {
    if (p.action !== action) continue;
    const id = userIdFromRole(p.role);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Owner dari permission: `delete("user:ID")` = pemilik. Fallback berurutan: `write("user:ID")` (alias lama
 * create/update/delete di Appwrite 1.x) lalu `update("user:ID")`. Bila ada beberapa kandidat di tingkat yang
 * sama, yang pertama (urutan array) jadi owner. `read("user:ID")` selain owner -> sharedWith (urutan asli, unik).
 */
export function ownerFromPermissions(permissions: readonly string[]): { owner: string | null; sharedWith: string[] } {
  const parsed = permissions.map(parsePermission).filter((p): p is ParsedPermission => p !== null);
  const owner =
    usersWithAction(parsed, "delete")[0] ?? usersWithAction(parsed, "write")[0] ?? usersWithAction(parsed, "update")[0] ?? null;
  const sharedWith = usersWithAction(parsed, "read").filter((id) => id !== owner);
  return { owner, sharedWith };
}

// ---------------------------------------------------------------------------------------------
// Owner cadangan dari baris DB
// ---------------------------------------------------------------------------------------------

export interface DbOwnerSource {
  table: string;
  /** Kolom berisi legacy user ID pemilik. */
  ownerField: string;
  /** Kolom URL file Appwrite (bentuk `/storage/buckets/{b}/files/{id}/view`). */
  urlFields?: string[];
  /** Kolom ID file + bucket langsung (user_files). */
  fileIdField?: string;
  bucketField?: string;
}

/** Baris DB yang merujuk file. Nama kolom mengikuti Appwrite (camelCase), lihat mapping.ts. */
export const DB_OWNER_SOURCES: readonly DbOwnerSource[] = [
  { table: "campaigns", ownerField: "umkmId", urlFields: ["thumbnailUrl"] },
  { table: "umkm_profiles", ownerField: "userId", urlFields: ["logoUrl"] },
  { table: "creator_profiles", ownerField: "userId", urlFields: ["avatarUrl", "bannerUrl"] },
  { table: "creator_portfolios", ownerField: "creatorId", urlFields: ["thumbnailUrl", "portfolioUrl"] },
  { table: "user_files", ownerField: "userId", fileIdField: "storageFileId", bucketField: "bucketId" },
];

/** key `<bucket>/<fileId>` -> himpunan legacy user ID yang merujuk file itu. */
export type DbOwnerIndex = Map<string, Set<string>>;

export const dbKey = (bucket: string, fileId: string): string => `${bucket}/${fileId}`;

/** Tambahkan satu baris tabel ke indeks (abaikan bila bukan sumber yang dikenal / tanpa referensi file). */
export function indexDbRow(index: DbOwnerIndex, table: string, row: Record<string, unknown>): void {
  const spec = DB_OWNER_SOURCES.find((s) => s.table === table);
  if (!spec) return;
  const owner = row[spec.ownerField];
  if (typeof owner !== "string" || owner === "") return;
  const add = (bucket: string, fileId: string): void => {
    const k = dbKey(bucket, fileId);
    const set = index.get(k) ?? new Set<string>();
    set.add(owner);
    index.set(k, set);
  };
  for (const f of spec.urlFields ?? []) {
    const v = row[f];
    const ref = typeof v === "string" ? parseOldUrl(v) : null;
    if (ref) add(ref.bucketId, ref.fileId);
  }
  if (spec.fileIdField && spec.bucketField) {
    const fid = row[spec.fileIdField];
    const b = row[spec.bucketField];
    if (typeof fid === "string" && typeof b === "string" && fid && b) add(b, fid);
  }
}

export interface ResolvedOwner {
  ownerLegacyUserId: string | null;
  ownerSource: OwnerSource;
  sharedWithLegacyUserIds: string[];
}

/**
 * Pemilik final. Permission menang. Tanpa owner dari permission: bila DB menunjuk tepat SATU user -> 'db'.
 * Nol kandidat, atau beberapa user berbeda (ambigu) -> 'unknown' + null (jangan menebak).
 */
export function resolveOwner(permissions: readonly string[], dbCandidates?: ReadonlySet<string>): ResolvedOwner {
  const { owner, sharedWith } = ownerFromPermissions(permissions);
  if (owner) return { ownerLegacyUserId: owner, ownerSource: "permissions", sharedWithLegacyUserIds: sharedWith };
  if (dbCandidates && dbCandidates.size === 1) {
    const [only] = dbCandidates;
    return { ownerLegacyUserId: only, ownerSource: "db", sharedWithLegacyUserIds: sharedWith.filter((id) => id !== only) };
  }
  return { ownerLegacyUserId: null, ownerSource: "unknown", sharedWithLegacyUserIds: sharedWith };
}

/** Bentuk baris `_files.jsonl` (urutan kunci tetap). */
export function buildFileRow(
  meta: AppwriteFileMeta,
  bucket: string,
  downloaded: { sizeBytes: number; sha256: string },
  owner: ResolvedOwner,
): FileIndexRow {
  return {
    fileId: meta.$id,
    bucket,
    name: meta.name ?? "",
    mimeType: meta.mimeType ?? "",
    sizeBytes: downloaded.sizeBytes,
    sha256: downloaded.sha256,
    createdAt: meta.$createdAt ?? "",
    permissions: [...(meta.$permissions ?? [])],
    ownerLegacyUserId: owner.ownerLegacyUserId,
    ownerSource: owner.ownerSource,
    sharedWithLegacyUserIds: owner.sharedWithLegacyUserIds,
  };
}
