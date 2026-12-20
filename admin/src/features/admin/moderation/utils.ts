import type {
  AppealFilter,
  AppealStatus,
  ModerationUser,
  UserAction,
} from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REASON_MAX = 500;
export const APPEAL_NOTE_MAX = 1000;

export function isUuid(value: string): boolean {
  return UUID.test(value.trim());
}

/**
 * Aksi yang boleh ditawarkan per akun. Mirror aturan RPC 0028 sebagai UX
 * (batas sebenarnya tetap RPC + Route Handler):
 *   - suspend: hanya akun `active` non-admin dan bukan akun admin sendiri
 *   - unsuspend: hanya `suspended` (terminated hanya lewat persetujuan banding)
 *   - verify_kyc: selama belum `verified`
 */
export function getAvailableUserActions(user: ModerationUser, currentAdminId: string | null): UserAction[] {
  const actions: UserAction[] = [];
  const isAdminAccount = user.role === "admin";
  if (user.status === "active" && !isAdminAccount && user.id !== currentAdminId) actions.push("suspend");
  if (user.status === "suspended") actions.push("unsuspend");
  if (user.kycStatus !== "verified") actions.push("verify_kyc");
  return actions;
}

export function isOpenAppeal(status: AppealStatus): boolean {
  return status === "submitted" || status === "under_review";
}

export function matchesAppealFilter(status: AppealStatus, filter: AppealFilter): boolean {
  if (filter === "all") return true;
  if (filter === "open") return isOpenAppeal(status);
  return status === filter;
}

/** Banding hanya bisa diputus selama masih terbuka. */
export function canReviewAppeal(status: AppealStatus): boolean {
  return isOpenAppeal(status);
}

/** Escape wildcard LIKE supaya input pencarian diperlakukan literal. */
export function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Bersihkan input pencarian email; kosong → null. */
export function normalizeSearchTerm(raw: string): string | null {
  const term = raw.trim().slice(0, 100);
  return term ? term : null;
}

/** Hanya tautan http(s) yang dirender sebagai link (bukti banding diisi user). */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function isAppealOverdue(slaDecidedAt: string, now: Date = new Date()): boolean {
  const sla = new Date(slaDecidedAt).getTime();
  return Number.isFinite(sla) && sla < now.getTime();
}

export const ACCOUNT_STATUS_LABEL: Record<string, string> = {
  active: "Aktif",
  suspended: "Ditangguhkan",
  terminated: "Dihentikan",
};

export const KYC_STATUS_LABEL: Record<string, string> = {
  none: "Belum KYC",
  pending_wa: "Menunggu verifikasi",
  verified: "Terverifikasi",
};

export const APPEAL_STATUS_LABEL: Record<string, string> = {
  submitted: "Baru",
  under_review: "Ditinjau",
  approved: "Disetujui",
  rejected: "Ditolak",
};
