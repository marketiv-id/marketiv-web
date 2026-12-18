/**
 * Aturan bisnis transform (logika MURNI): anomali audit A1/A4/A6, gabung brief, backfill kuota, berbagi file.
 * Sumber keputusan: docs/marketiv-supabase-migration-v1/audit/2026-10-25-appwrite-prod.md ("Keputusan anomali").
 */
import { ADMIN_ALLOWLIST } from "./admin-allowlist.ts";
import { OLD_URL_RE } from "./storage-url.ts";
import type { PgRow } from "./transform-convert.ts";
import type { Row } from "./types.ts";

// ---------------------------------------------------------------------------
// A4 — admin
// ---------------------------------------------------------------------------
/**
 * Allowlist (lib/admin-allowlist.ts, satu sumber bersama import-users): HANYA ID ini yang menjadi
 * `users.role = 'admin'` + `status = 'active'`. Role admin di data lama untuk akun lain TIDAK disalin
 * (celah #1/#5: role bisa diubah sendiri).
 */
export { ADMIN_ALLOWLIST };

export interface RoleInput {
  /** users.userId (ID Auth Appwrite). */
  legacyUserId: string;
  /** users.role sudah di-lowercase (null bila kosong). */
  role: string | null;
  hasCreatorProfile: boolean;
  hasUmkmProfile: boolean;
}

export interface RoleDecision {
  role: string | null;
  /** Paksa status (hanya allowlist). */
  status?: "active";
  note?: string;
}

/** A4: admin hanya untuk allowlist; admin lain diturunkan sesuai profil yang ada (kreator/UMKM). */
export function resolveUserRole(i: RoleInput): RoleDecision {
  if (ADMIN_ALLOWLIST.includes(i.legacyUserId)) {
    return { role: "admin", status: "active", note: "a4_admin_allowlist" };
  }
  if (i.role === "admin") {
    // Turunkan sesuai kolom lain: profil kreator saja → creator; selain itu (UMKM, keduanya, atau tanpa profil) → umkm.
    const role = i.hasCreatorProfile && !i.hasUmkmProfile ? "creator" : "umkm";
    return { role, note: "a4_admin_diturunkan" };
  }
  return { role: i.role };
}

// ---------------------------------------------------------------------------
// A1 — campaign aktif tanpa dana
// ---------------------------------------------------------------------------
/** ID campaign yang punya payment `paid` (sumber Appwrite, sebelum transform). */
export function paidCampaignIds(payments: Row[]): Set<string> {
  const out = new Set<string>();
  for (const p of payments) {
    const status = typeof p.status === "string" ? p.status.trim().toLowerCase() : "";
    const campaignId = typeof p.campaign_id === "string" ? p.campaign_id.trim() : "";
    if (status === "paid" && campaignId) out.add(campaignId);
  }
  return out;
}

/**
 * A1 (keputusan D4): campaign `active` tanpa payment paid → draft, remaining_budget=0, spent_amount=0,
 * published_at=null. `budget` TETAP nilai asli. Mengubah `row` di tempat; mengembalikan note (atau []).
 */
export function applyA1(row: PgRow, funded: boolean): string[] {
  if (row.status !== "active" || funded) return [];
  const notes = ["a1_campaign_tanpa_dana_jadi_draft"];
  if (typeof row.spent_amount === "number" && row.spent_amount > 0) notes.push("a1_spent_amount_dibuang");
  row.status = "draft";
  row.remaining_budget = 0;
  row.spent_amount = 0;
  delete row.published_at; // null = default kolom
  return notes;
}

// ---------------------------------------------------------------------------
// Gabung brief (campaign_briefs + v2)
// ---------------------------------------------------------------------------
/**
 * `perSource` = baris hasil transform per sumber, urut prioritas naik (lama dulu, v2 belakangan).
 * Kunci gabung = campaign_id; yang belakangan menang (utuh, termasuk ID-nya). Baris tanpa campaign_id
 * dibiarkan (DB menolak NOT NULL).
 */
export function mergeBriefs(perSource: PgRow[][]): { rows: PgRow[]; replaced: number } {
  const byCampaign = new Map<string, PgRow>();
  const orphan: PgRow[] = [];
  let replaced = 0;
  for (const rows of perSource) {
    for (const r of rows) {
      const key = typeof r.campaign_id === "string" ? r.campaign_id : "";
      if (!key) {
        orphan.push(r);
        continue;
      }
      if (byCampaign.has(key)) replaced++;
      byCampaign.set(key, r);
    }
  }
  return { rows: [...byCampaign.values(), ...orphan], replaced };
}

// ---------------------------------------------------------------------------
// user_storage_usage backfill
// ---------------------------------------------------------------------------
export interface FileUsage {
  usedBytes: number;
  fileCount: number;
}

/** ID baris kuota hasil backfill (deterministik, agar run ulang identik). */
export function usageId(userId: string): string {
  return `mig_usage_${userId.replaceAll("-", "")}`;
}

/**
 * Satu baris kuota per user termigrasi. Dipakai dengan ON CONFLICT (user_id) DO NOTHING, jadi baris
 * kuota yang sudah dimuat dari sumber tidak diubah. `usage` = agregat user_files AKTIF di target.
 */
export function buildUsageRows(userIds: string[], usage: Map<string, FileUsage>): PgRow[] {
  return [...new Set(userIds)].sort().map((userId) => {
    const u = usage.get(userId);
    return { id: usageId(userId), user_id: userId, used_bytes: u?.usedBytes ?? 0, file_count: u?.fileCount ?? 0 };
  });
}

// ---------------------------------------------------------------------------
// user_files.shared_with_order_id
// ---------------------------------------------------------------------------
/**
 * deliverables (source=storage) merujuk baris user_files lewat `fileId` ($id user_files; lihat
 * submit-ratecard-deliverable). File dibagikan ke order itu. Bila satu file dirujuk beberapa deliverable,
 * deliverable terakhir ($createdAt, $id) menang. Hasil: fileId → orderId.
 */
export function buildFileShares(deliverables: Row[]): Map<string, string> {
  const sorted = [...deliverables].sort((a, b) => {
    const ca = String(a.$createdAt ?? "");
    const cb = String(b.$createdAt ?? "");
    return ca === cb ? String(a.$id ?? "").localeCompare(String(b.$id ?? "")) : ca < cb ? -1 : 1;
  });
  const out = new Map<string, string>();
  for (const d of sorted) {
    const source = typeof d.source === "string" ? d.source.trim().toLowerCase() : "";
    const fileId = typeof d.fileId === "string" ? d.fileId.trim() : "";
    const orderId = typeof d.orderId === "string" ? d.orderId.trim() : "";
    if (source === "storage" && fileId && orderId) out.set(fileId, orderId);
  }
  return out;
}

// ---------------------------------------------------------------------------
// --refresh setelah copy-storage: jangan membalik kolom yang sudah ditulis ulang
// ---------------------------------------------------------------------------
/**
 * Kolom URL yang ditulis ulang copy-storage (salinan `URL_COLUMNS` di lib/copy-storage-ports.ts; ada uji anti-drift).
 * Nilai SUMBER di kolom ini berpola URL Appwrite lama.
 */
export const REFRESH_URL_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  umkm_profiles: ["logo_url"],
  creator_profiles: ["avatar_url", "banner_url"],
  campaigns: ["thumbnail_url"],
  creator_portfolios: ["thumbnail_url", "portfolio_url"],
  campaign_assets: ["file_url"],
  deliverables: ["file_url"],
  ratecard_deliverable_validations: ["evidence_url_snapshot"],
  appeals: ["evidence"],
};

/** Tabel+kolom yang perlu nilai target saat --refresh (URL + user_files + deliverables.file_id). */
export function refreshProtectedColumns(table: string): string[] {
  const cols = [...(REFRESH_URL_COLUMNS[table] ?? [])];
  if (table === "user_files") cols.push("storage_file_id", "bucket_id");
  if (table === "deliverables") cols.push("file_id");
  return cols;
}

const isOldUrl = (v: unknown): boolean => typeof v === "string" && OLD_URL_RE.test(v);

/**
 * Aturan --refresh: JANGAN menimpa kolom yang sudah dipetakan copy-storage dengan nilai pola lama dari sumber.
 *   - kolom URL        : target sekarang BUKAN pola lama dan sumber berpola lama → pertahankan target
 *   - user_files       : target `storage_file_id` bentuk path baru (ada "/") dan sumber ID lama (tanpa "/") →
 *                        pertahankan storage_file_id DAN bucket_id target
 *   - deliverables.file_id: target menunjuk baris user_files yang ada, sumber tidak → pertahankan target
 * Mengubah `row` di tempat; mengembalikan jumlah sel yang dipertahankan. `knownFileIds` = id user_files di target.
 */
export function protectRefreshRow(table: string, row: PgRow, current: Record<string, unknown> | undefined, knownFileIds: ReadonlySet<string>): number {
  if (!current) return 0;
  let kept = 0;
  for (const col of REFRESH_URL_COLUMNS[table] ?? []) {
    const cur = current[col];
    if (typeof cur === "string" && cur !== "" && !isOldUrl(cur) && isOldUrl(row[col])) {
      row[col] = cur;
      kept++;
    }
  }
  if (table === "user_files") {
    const cur = current.storage_file_id;
    const src = row.storage_file_id;
    if (typeof cur === "string" && cur.includes("/") && typeof src === "string" && !src.includes("/")) {
      row.storage_file_id = cur;
      kept++;
      if (typeof current.bucket_id === "string") {
        row.bucket_id = current.bucket_id;
        kept++;
      }
    }
  }
  if (table === "deliverables") {
    const cur = current.file_id;
    const src = row.file_id;
    if (typeof cur === "string" && knownFileIds.has(cur) && typeof src === "string" && !knownFileIds.has(src)) {
      row.file_id = cur;
      kept++;
    }
  }
  return kept;
}
