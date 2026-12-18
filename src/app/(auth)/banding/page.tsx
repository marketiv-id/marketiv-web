import type { Metadata } from "next";
import { AppealPageContent } from "@/components/features/auth/AppealPageContent";

export const metadata: Metadata = {
  title: "Ajukan Banding — Marketiv",
  description: "Ajukan banding atas penangguhan atau penghentian akun Marketiv kamu.",
};

/**
 * Sengaja TIDAK dibungkus RedirectIfAuthenticated: akun ditangguhkan tidak
 * punya sesi (login mengakhirinya) atau justru masih punya sesi nonaktif, dan
 * keduanya harus bisa mengajukan banding.
 */
export default function AppealPage() {
  return <AppealPageContent />;
}
