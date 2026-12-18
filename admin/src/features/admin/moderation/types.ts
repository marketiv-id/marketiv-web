export type AccountStatus = "active" | "suspended" | "terminated";
export type KycStatus = "none" | "pending_wa" | "verified";
export type AppealStatus = "submitted" | "under_review" | "approved" | "rejected";

export type UserStatusFilter = "all" | AccountStatus;
export type AppealFilter = "open" | "approved" | "rejected" | "all";

/** Baris `public.users` yang dibutuhkan moderasi (dibaca lewat RLS admin). */
export interface ModerationUser {
  id: string;
  email: string;
  role: string;
  status: AccountStatus;
  kycStatus: KycStatus;
  suspendedAt: string | null;
  createdAt: string;
}

/** Baris `public.appeals` + info akun pembanding. */
export interface ModerationAppeal {
  id: string;
  userId: string;
  userEmail: string | null;
  userStatus: string | null;
  actionRef: string;
  reason: string;
  evidence: string | null;
  status: AppealStatus;
  decision: string | null;
  deadlineAt: string;
  slaDecidedAt: string;
  decidedAt: string | null;
  createdAt: string;
}

export type UserAction = "suspend" | "unsuspend" | "verify_kyc";
export type SuspendStatus = "suspended" | "terminated";
export type AppealDecision = "approved" | "rejected";
