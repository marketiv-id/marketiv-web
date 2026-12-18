"use client";

import Link from "next/link";
import { AuthCard } from "@/components/auth/AuthCard";
import { useAuth } from "@/components/providers/AuthProvider";
import { Skeleton } from "@/components/ui/skeleton";
import { dashboardByRole } from "@/lib/constants/routes";
import { AppealForm } from "./AppealForm";

/**
 * Isi halaman /banding. Menentukan cara pengirimannya dari sesi:
 *   - sesi akun nonaktif masih hidup → form saja
 *   - tanpa sesi (login memblokir akun ditangguhkan) → form + email/password
 *   - akun aktif → tidak ada yang perlu dibanding
 */
export function AppealPageContent() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex w-full max-w-md justify-center py-10" role="status" aria-label="Memuat sesi">
        <Skeleton className="h-10 w-10 rounded-full" />
      </div>
    );
  }

  if (user && user.status === "active") {
    return (
      <AuthCard
        title="Akun Kamu Aktif"
        description="Banding hanya untuk akun yang sedang ditangguhkan atau dihentikan."
        footer={
          <Link href={dashboardByRole[user.role]} className="font-extrabold text-orange-600 hover:underline">
            Ke dashboard
          </Link>
        }
      >
        <p className="text-xs font-semibold text-text-muted">
          Tidak ada tindakan yang perlu dibanding untuk akun ini. Bila ada kendala, hubungi admin Marketiv.
        </p>
      </AuthCard>
    );
  }

  return <AppealForm needsCredentials={!user} />;
}
