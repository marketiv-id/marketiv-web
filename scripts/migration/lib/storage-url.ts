/** Pola URL file Appwrite lama dan pembuat URL Supabase. */

/** `/storage/buckets/{bucket}/files/{fileId}/(view|download|preview)` + `?project=...` opsional. */
export const OLD_URL_RE = /\/storage\/buckets\/([^/\s"'?#]+)\/files\/([^/\s"'?#]+)\/(?:view|download|preview)(?:\?project=[^\s"'&#]*)?/;
export const OLD_URL_RE_G = new RegExp(OLD_URL_RE.source, "g");
/** Dipakai reconcile: sisa pola lama di kolom DB harus 0. */
export const OLD_URL_SQL_PATTERN = "/storage/buckets/[^/]+/files/[^/]+/(view|download|preview)";

export interface OldFileRef {
  bucketId: string;
  fileId: string;
}

export function parseOldUrl(url: string): OldFileRef | null {
  const m = OLD_URL_RE.exec(url);
  return m ? { bucketId: decodeURIComponent(m[1]), fileId: decodeURIComponent(m[2]) } : null;
}

const trim = (s: string): string => s.replace(/\/+$/, "");

/** URL publik objek bucket publik. `path` = `<userId>/<fileId>.<ext>` (2 segmen, lihat src/lib/supabase/storage.ts). */
export function publicObjectUrl(supabaseUrl: string, bucket: string, objectPath: string): string {
  return `${trim(supabaseUrl)}/storage/v1/object/public/${bucket}/${objectPath.split("/").map(encodeURIComponent).join("/")}`;
}

/** Referensi file privat: lewat Route Handler aplikasi, bukan URL storage langsung. */
export function privateFileUrl(appOrigin: string, userFileId: string): string {
  return `${trim(appOrigin)}/api/files/${encodeURIComponent(userFileId)}/url?redirect=1`;
}
