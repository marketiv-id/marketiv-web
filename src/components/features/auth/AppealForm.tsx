"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { AuthCard } from "@/components/auth/AuthCard";
import {
  AuthErrorBanner,
  AuthField,
  AuthTextareaField,
  PasswordField,
} from "@/components/auth/AuthField";
import { routes } from "@/lib/constants/routes";
import {
  APPEAL_EVIDENCE_MAX,
  APPEAL_REASON_MAX,
  appealSchema,
} from "@/lib/validations/appeal.schema";
import { loginSchema } from "@/lib/validations/auth.schema";
import { parseOrErrors } from "@/lib/validations/to-field-errors";
import {
  submitAppeal,
  submitAppealWithCredentials,
  type AppealSubmitted,
} from "@/services/auth/appeal.service";

interface AppealFormProps {
  /**
   * true  → akun tidak punya sesi (login memblokir akun ditangguhkan): minta
   *         email + password, kirim, lalu keluar lagi.
   * false → sesi akun nonaktif masih hidup (mis. ditangguhkan saat sedang masuk).
   */
  needsCredentials: boolean;
}

const submitCls =
  "min-h-[46px] w-full rounded-full border-0 bg-gradient-to-b from-[#fb7a18] to-primary-600 px-6 text-xs sm:text-sm font-extrabold text-white shadow-[0_10px_28px_rgba(234,88,12,.28),inset_0_1px_0_rgba(255,255,255,.22)] hover:shadow-[0_14px_36px_rgba(234,88,12,.36)] hover:-translate-y-px active:scale-[.98] transition-all cursor-pointer disabled:pointer-events-none disabled:opacity-60";

function formatSla(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric" }).format(date);
}

export function AppealForm({ needsCredentials }: AppealFormProps) {
  const [form, setForm] = useState({ email: "", password: "", reason: "", evidence: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState<AppealSubmitted | null>(null);
  const lockRef = useRef(false);

  const set =
    (key: keyof typeof form) =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((current) => ({ ...current, [key]: event.target.value }));

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (lockRef.current) return;
    setBanner(null);

    const appeal = parseOrErrors(appealSchema, { reason: form.reason, evidence: form.evidence });
    const credentials = needsCredentials
      ? parseOrErrors(loginSchema, { email: form.email, password: form.password })
      : null;
    const fieldErrors = {
      ...(credentials && !credentials.ok ? credentials.errors : {}),
      ...(!appeal.ok ? appeal.errors : {}),
    };
    if (!appeal.ok || (credentials && !credentials.ok)) {
      setErrors(fieldErrors);
      return;
    }
    setErrors({});

    lockRef.current = true;
    setPending(true);
    try {
      const result = credentials?.ok
        ? await submitAppealWithCredentials(credentials.data, appeal.data)
        : await submitAppeal(appeal.data);
      if (!result.success || !result.data) {
        setBanner(result.error ?? "Banding gagal dikirim. Coba lagi.");
        return;
      }
      setSubmitted(result.data);
    } finally {
      lockRef.current = false;
      setPending(false);
    }
  }

  if (submitted) {
    const sla = formatSla(submitted.slaDecidedAt);
    return (
      <AuthCard
        title="Banding Diterima"
        description="Tim Marketiv akan meninjau banding kamu."
        footer={
          <Link href={routes.login} className="font-extrabold text-orange-600 hover:underline">
            Kembali ke halaman masuk
          </Link>
        }
      >
        <div role="status" className="flex gap-3 rounded-2xl border border-emerald-200/70 bg-emerald-50 px-4 py-3.5">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden="true" />
          <div className="space-y-1">
            <p className="text-[0.8rem] font-[800] text-emerald-800">Banding berhasil dikirim.</p>
            <p className="text-[0.74rem] font-semibold leading-relaxed text-emerald-700">
              {sla ? `Keputusan ditargetkan paling lambat ${sla}. ` : ""}
              Jika disetujui, akun dipulihkan dan kamu bisa masuk kembali. Satu akun hanya bisa punya satu banding yang sedang diproses.
            </p>
          </div>
        </div>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Ajukan Banding"
      description="Jelaskan kenapa penangguhan atau penghentian akunmu perlu ditinjau ulang. Banding hanya bisa diajukan dalam 14 hari sejak akun ditangguhkan."
      footer={
        <Link href={routes.login} className="font-extrabold text-orange-600 hover:underline">
          Kembali ke halaman masuk
        </Link>
      }
      className="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-4" noValidate aria-busy={pending}>
        {banner && <AuthErrorBanner message={banner} />}

        {needsCredentials && (
          <>
            <AuthField
              label="Email akun"
              name="email"
              type="email"
              autoComplete="email"
              placeholder="nama@email.com"
              value={form.email}
              onChange={set("email")}
              error={errors.email}
              disabled={pending}
            />
            <PasswordField
              label="Password"
              name="password"
              autoComplete="current-password"
              placeholder="••••••••"
              value={form.password}
              onChange={set("password")}
              error={errors.password}
              hint="Dipakai hanya untuk memastikan akun ini milikmu. Kamu tidak akan masuk ke dashboard."
              disabled={pending}
            />
          </>
        )}

        <AuthTextareaField
          label="Alasan banding"
          name="reason"
          value={form.reason}
          onChange={set("reason")}
          maxLength={APPEAL_REASON_MAX}
          rows={5}
          error={errors.reason}
          hint={`${form.reason.length}/${APPEAL_REASON_MAX} karakter`}
          disabled={pending}
          required
        />

        <AuthField
          label="Bukti pendukung (opsional)"
          name="evidence"
          autoComplete="off"
          placeholder="Tautan atau keterangan bukti"
          value={form.evidence}
          onChange={set("evidence")}
          maxLength={APPEAL_EVIDENCE_MAX}
          error={errors.evidence}
          disabled={pending}
        />

        <button type="submit" disabled={pending} className={submitCls}>
          {pending ? "Mengirim banding…" : "Kirim Banding"}
        </button>
      </form>
    </AuthCard>
  );
}
