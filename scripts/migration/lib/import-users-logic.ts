/**
 * Logika murni import-users (tanpa I/O): normalisasi email, keputusan hash, allowlist admin,
 * peta ID Auth -> baris tabel users. Dipisah supaya bisa diuji tanpa port/DB.
 *
 * Tidak ada fungsi di sini yang mencetak atau memuat email/hash ke pesan error.
 */
import type { Row } from "./types.ts";

/**
 * Satu-satunya ID Auth Appwrite yang boleh mendapat `app_metadata.role = 'admin'`
 * (keputusan pemilik D10, audit 2026-10-25; Spike 1 catatan admin).
 * Label `admin` / `prefs.role` / `users.role` di Appwrite SENGAJA tidak dipakai (celah #1/#5).
 *
 * Catatan transform-load: admin ini juga wajib `public.users.role = 'admin'` dan
 * `status = 'active'` di tabel public.users. Itu dikerjakan transform-load, bukan di sini
 * (import-users hanya membuat akun Auth + legacy_user_map).
 */
export const ADMIN_ALLOWLIST: readonly string[] = ["6a8cd8c4002ecd2aac61"];

/** Hash PHC Argon2 (hasil Spike 1 opsi A: diteruskan apa adanya ke GoTrue). */
export const ARGON2_PHC_RE = /^\$argon2(id|i|d)\$/;

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const e = raw.trim().toLowerCase();
  return e === "" ? null : e;
}

export type HashDecision = "imported" | "absent" | "unsupported" | "disabled";

/**
 * Putuskan apakah hash dari Appwrite diteruskan.
 *  - disabled    : --no-passwords diset (hash tidak pernah dibaca ke luar fungsi ini).
 *  - absent      : akun tanpa password (Google/OAuth).
 *  - unsupported : ada nilai tapi bukan Argon2 PHC (tidak diteruskan; akun perlu reset password).
 *  - imported    : diteruskan UTUH (tanpa trim/ubah).
 */
export function decideHash(raw: unknown, noPasswords: boolean): { hash?: string; decision: HashDecision } {
  if (noPasswords) return { decision: "disabled" };
  if (typeof raw !== "string" || raw === "") return { decision: "absent" };
  if (!ARGON2_PHC_RE.test(raw)) return { decision: "unsupported" };
  return { hash: raw, decision: "imported" };
}

export function isAdminLegacyId(legacyId: string): boolean {
  return ADMIN_ALLOWLIST.includes(legacyId);
}

export interface AccountPlan {
  legacyId: string;
  email: string;
  emailConfirm: boolean;
  passwordHash?: string;
  hashDecision: HashDecision;
  isAdmin: boolean;
  appMetadata: Record<string, unknown>;
}

export type PlanResult = { ok: true; plan: AccountPlan } | { ok: false; reason: "auth_tanpa_email" | "auth_tanpa_id" };

/** Rencanakan pembuatan satu akun dari baris export Auth Appwrite. */
export function planAccount(row: Row, opts: { noPasswords: boolean }): PlanResult {
  const legacyId = typeof row.$id === "string" ? row.$id : "";
  if (!legacyId) return { ok: false, reason: "auth_tanpa_id" };
  const email = normalizeEmail(row.email);
  if (!email) return { ok: false, reason: "auth_tanpa_email" };
  const { hash, decision } = decideHash(row.password, opts.noPasswords);
  const isAdmin = isAdminLegacyId(legacyId);
  return {
    ok: true,
    plan: {
      legacyId,
      email,
      // Fase 4: Confirm email OFF; sumber kebenaran verifikasi = public.users.email_verified_at (transform-load).
      emailConfirm: Boolean(row.emailVerification),
      ...(hash !== undefined && { passwordHash: hash }),
      hashDecision: decision,
      isAdmin,
      appMetadata: { legacy_user_id: legacyId, migrated_from: "appwrite", ...(isAdmin && { role: "admin" }) },
    },
  };
}

/** Peta ID Auth (users.userId) -> $id lama baris tabel users. Baris pertama menang bila ada duplikat. */
export function buildRowIdMap(usersTableRows: Iterable<Row>): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of usersTableRows) {
    const uid = typeof r.userId === "string" ? r.userId : "";
    const rid = typeof r.$id === "string" ? r.$id : "";
    if (uid && rid && !m.has(uid)) m.set(uid, rid);
  }
  return m;
}

/** Kode error aman untuk log/reject: huruf kecil, angka, `_` / `-` saja, maks 40. Selain itu "unknown". */
export function safeCode(code: unknown): string {
  const s = typeof code === "number" ? String(code) : code;
  return typeof s === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(s) ? s : "unknown";
}

export interface ImportCounts {
  read: number;
  created: number;
  skipped_existing: number;
  /** Akun yang sudah ada di Auth (run sebelumnya putus sebelum peta ditulis), dicocokkan lewat legacy_user_id. */
  adopted: number;
  rejected: number;
  /** Akun yang diproses tanpa hash password (Google, --no-passwords, atau format bukan Argon2). */
  no_password: number;
  admin_marked: number;
}

export function emptyCounts(): ImportCounts {
  return { read: 0, created: 0, skipped_existing: 0, adopted: 0, rejected: 0, no_password: 0, admin_marked: 0 };
}
