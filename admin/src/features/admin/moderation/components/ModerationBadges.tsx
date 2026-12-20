import { cn } from "@/lib/utils";

import { ACCOUNT_STATUS_LABEL, APPEAL_STATUS_LABEL, KYC_STATUS_LABEL } from "../utils";

const BASE = "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-extrabold";

const ACCOUNT_CLASS: Record<string, string> = {
  active: "border-emerald-200 bg-emerald-50 text-emerald-800",
  suspended: "border-amber-200 bg-amber-50 text-amber-800",
  terminated: "border-red-200 bg-red-50 text-red-800",
};

const KYC_CLASS: Record<string, string> = {
  none: "border-stone-300 bg-stone-100 text-stone-700",
  pending_wa: "border-blue-200 bg-blue-50 text-blue-800",
  verified: "border-emerald-200 bg-emerald-50 text-emerald-800",
};

const APPEAL_CLASS: Record<string, string> = {
  submitted: "border-amber-200 bg-amber-50 text-amber-800",
  under_review: "border-blue-200 bg-blue-50 text-blue-800",
  approved: "border-emerald-200 bg-emerald-50 text-emerald-800",
  rejected: "border-red-200 bg-red-50 text-red-800",
};

export function AccountStatusBadge({ status }: { status: string }) {
  return (
    <span className={cn(BASE, ACCOUNT_CLASS[status] ?? ACCOUNT_CLASS.active)}>
      {ACCOUNT_STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function KycStatusBadge({ status }: { status: string }) {
  return <span className={cn(BASE, KYC_CLASS[status] ?? KYC_CLASS.none)}>{KYC_STATUS_LABEL[status] ?? status}</span>;
}

export function AppealStatusBadge({ status }: { status: string }) {
  return (
    <span className={cn(BASE, APPEAL_CLASS[status] ?? APPEAL_CLASS.submitted)}>
      {APPEAL_STATUS_LABEL[status] ?? status}
    </span>
  );
}
