import { AdminFunctionExecutionError, callAdminApi } from "@/lib/api/call-api";
import { createClient, type BrowserSupabaseClient } from "@/lib/supabase/client";

import type {
  AccountStatus,
  AppealDecision,
  AppealFilter,
  AppealStatus,
  KycStatus,
  ModerationAppeal,
  ModerationUser,
  SuspendStatus,
  UserStatusFilter,
} from "../types";
import {
  APPEAL_NOTE_MAX,
  escapeLikePattern,
  isUuid,
  normalizeSearchTerm,
  REASON_MAX,
} from "../utils";

/**
 * Moderasi akun (M-008).
 *
 * BACA: browser membaca `users` dan `appeals` lewat client Supabase + RLS
 * (`private.is_admin()`), sama seperti arsitektur target (browser hanya baca).
 * Belum ada Route Handler daftar user/banding, dan tidak ditambah di sini.
 *
 * TULIS: lewat Route Handler admin yang sudah ada (`/api/admin/users/:id/*`,
 * `/api/admin/appeals/:id/review`); aturan, notifikasi, dan audit ada di RPC 0028.
 */

export const LIST_LIMIT = 100;

export class ModerationReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModerationReadError";
  }
}

type Reader = Pick<BrowserSupabaseClient, "from">;

const ACCOUNT_STATUSES: readonly string[] = ["active", "suspended", "terminated"];
const KYC_STATUSES: readonly string[] = ["none", "pending_wa", "verified"];
const APPEAL_STATUSES: readonly string[] = ["submitted", "under_review", "approved", "rejected"];

export async function listModerationUsers(
  options: { status?: UserStatusFilter; search?: string } = {},
  client: Reader = createClient(),
): Promise<ModerationUser[]> {
  let query = client
    .from("users")
    .select("id, email, role, status, kyc_status, suspended_at, created_at")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(LIST_LIMIT);

  if (options.status && options.status !== "all") query = query.eq("status", options.status);

  const term = normalizeSearchTerm(options.search ?? "");
  if (term) {
    query = isUuid(term) ? query.eq("id", term.toLowerCase()) : query.ilike("email", `%${escapeLikePattern(term)}%`);
  }

  const { data, error } = await query;
  if (error) throw new ModerationReadError("Gagal memuat daftar akun.");
  return (data ?? []).map((row) => ({
    id: row.id,
    email: row.email,
    role: row.role,
    status: (ACCOUNT_STATUSES.includes(row.status) ? row.status : "active") as AccountStatus,
    kycStatus: (KYC_STATUSES.includes(row.kyc_status) ? row.kyc_status : "none") as KycStatus,
    suspendedAt: row.suspended_at,
    createdAt: row.created_at,
  }));
}

export async function listModerationAppeals(
  filter: AppealFilter = "open",
  client: Reader = createClient(),
): Promise<ModerationAppeal[]> {
  let query = client
    .from("appeals")
    .select(
      "id, user_id, action_ref, reason, evidence, status, decision, deadline_at, sla_decided_at, decided_at, created_at, users(email, status)",
    )
    .order("created_at", { ascending: true })
    .limit(LIST_LIMIT);

  if (filter === "open") query = query.in("status", ["submitted", "under_review"]);
  else if (filter !== "all") query = query.eq("status", filter);

  const { data, error } = await query;
  if (error) throw new ModerationReadError("Gagal memuat daftar banding.");
  return (data ?? []).map((row) => {
    const owner = Array.isArray(row.users) ? row.users[0] : row.users;
    return {
      id: row.id,
      userId: row.user_id,
      userEmail: owner?.email ?? null,
      userStatus: owner?.status ?? null,
      actionRef: row.action_ref,
      reason: row.reason,
      evidence: row.evidence,
      status: (APPEAL_STATUSES.includes(row.status) ? row.status : "submitted") as AppealStatus,
      decision: row.decision,
      deadlineAt: row.deadline_at,
      slaDecidedAt: row.sla_decided_at,
      decidedAt: row.decided_at,
      createdAt: row.created_at,
    };
  });
}

// ---------------------------------------------------------------------------
// Tulis
// ---------------------------------------------------------------------------

export interface SuspendResult {
  status: SuspendStatus;
  deadlineAt: string;
}

export async function suspendUser(userId: string, status: SuspendStatus, reasonRaw: string): Promise<SuspendResult> {
  const reason = reasonRaw.trim();
  if (!reason) throw new Error("Alasan wajib diisi.");
  if (reason.length > REASON_MAX) throw new Error(`Alasan maksimal ${REASON_MAX} karakter.`);
  const response = await callAdminApi(
    "suspendUser",
    { userId, status, reason },
    isSuspendResponse,
    "Gagal menangguhkan akun.",
  );
  return { status: response.status, deadlineAt: response.deadlineAt };
}

export async function unsuspendUser(userId: string, noteRaw?: string): Promise<void> {
  const note = noteRaw?.trim() ?? "";
  if (note.length > REASON_MAX) throw new Error(`Catatan maksimal ${REASON_MAX} karakter.`);
  await callAdminApi(
    "unsuspendUser",
    note ? { userId, note } : { userId },
    isStatusResponse("active"),
    "Gagal memulihkan akun.",
  );
}

export interface VerifyKycResult {
  alreadyVerified: boolean;
}

export async function verifyUserKyc(userId: string): Promise<VerifyKycResult> {
  const response = await callAdminApi(
    "verifyUserKyc",
    { userId },
    isVerifyKycResponse,
    "Gagal memverifikasi KYC.",
  );
  return { alreadyVerified: response.alreadyVerified };
}

export async function reviewAppeal(appealId: string, decision: AppealDecision, noteRaw?: string): Promise<void> {
  const note = noteRaw?.trim() ?? "";
  if (decision === "rejected" && !note) throw new Error("Alasan penolakan wajib diisi.");
  if (note.length > APPEAL_NOTE_MAX) throw new Error(`Catatan maksimal ${APPEAL_NOTE_MAX} karakter.`);
  await callAdminApi(
    "reviewAppeal",
    note ? { appealId, decision, note } : { appealId, decision },
    isStatusResponse(decision),
    "Gagal memproses banding.",
  );
}

/** Pesan UI untuk error tulis (status HTTP diterjemahkan, pesan route dipertahankan). */
export function describeModerationError(error: unknown): string {
  if (error instanceof AdminFunctionExecutionError) {
    if (error.statusCode === 401) return "Sesi admin berakhir. Muat ulang halaman lalu masuk kembali.";
    if (error.statusCode === 403) return error.message || "Akses ditolak.";
    if (error.statusCode === 409) return `${error.message} Segarkan data lalu periksa status terbaru.`;
    return error.message;
  }
  return error instanceof Error ? error.message : "Terjadi kesalahan. Coba lagi.";
}

// ---------------------------------------------------------------------------
// Validator respons
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isSuspendResponse(value: unknown): value is { status: SuspendStatus; deadlineAt: string } {
  return isRecord(value)
    && (value.status === "suspended" || value.status === "terminated")
    && typeof value.deadlineAt === "string";
}

function isStatusResponse(expected: string) {
  return (value: unknown): value is { status: string } => isRecord(value) && value.status === expected;
}

function isVerifyKycResponse(value: unknown): value is { alreadyVerified: boolean } {
  return isRecord(value) && value.status === "ok" && typeof value.alreadyVerified === "boolean";
}
