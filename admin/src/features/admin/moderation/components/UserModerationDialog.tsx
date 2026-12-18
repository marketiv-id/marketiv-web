"use client";

import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, ShieldBan, ShieldCheck, UserCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime } from "@/lib/admin/formatters";
import { AdminFunctionExecutionError } from "@/lib/api/errors";

import {
  describeModerationError,
  suspendUser,
  unsuspendUser,
  verifyUserKyc,
} from "../services/moderation.service";
import type { ModerationUser, SuspendStatus, UserAction } from "../types";
import { getAvailableUserActions, REASON_MAX } from "../utils";
import { AccountStatusBadge, KycStatusBadge } from "./ModerationBadges";

interface UserModerationDialogProps {
  user: ModerationUser;
  currentAdminId: string | null;
  onClose: () => void;
  /** Dipanggil setelah aksi sukses atau konflik (data perlu disegarkan). */
  onChanged: () => void;
}

export function UserModerationDialog({ user, currentAdminId, onClose, onChanged }: UserModerationDialogProps) {
  const [mode, setMode] = useState<UserAction | null>(null);
  const [suspendStatus, setSuspendStatus] = useState<SuspendStatus>("suspended");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const lockRef = useRef(false);
  const actions = getAvailableUserActions(user, currentAdminId);

  const reset = () => {
    setMode(null);
    setSuspendStatus("suspended");
    setReason("");
    setNote("");
    setConfirmed(false);
    setValidationError(null);
    setSubmitError(null);
  };

  const run = async (task: () => Promise<string>) => {
    if (lockRef.current) return;
    lockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      toast.success(await task());
      onChanged();
      onClose();
    } catch (error) {
      const message = describeModerationError(error);
      setSubmitError(message);
      toast.error(message);
      // 409 = status berubah di sisi lain; segarkan daftar supaya aksi yang ditawarkan akurat.
      if (error instanceof AdminFunctionExecutionError && error.statusCode === 409) onChanged();
    } finally {
      lockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const submitSuspend = () => {
    if (!reason.trim()) {
      setValidationError("Alasan wajib diisi.");
      return;
    }
    if (!confirmed) {
      setValidationError("Centang konfirmasi sebelum melanjutkan.");
      return;
    }
    setValidationError(null);
    void run(async () => {
      await suspendUser(user.id, suspendStatus, reason);
      return suspendStatus === "terminated" ? "Akun dihentikan." : "Akun ditangguhkan.";
    });
  };

  const submitUnsuspend = () =>
    void run(async () => {
      await unsuspendUser(user.id, note);
      return "Akun dipulihkan.";
    });

  const submitVerify = () =>
    void run(async () => {
      const result = await verifyUserKyc(user.id);
      return result.alreadyVerified ? "KYC sudah terverifikasi sebelumnya." : "KYC ditandai terverifikasi.";
    });

  return (
    <Dialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-2xl sm:p-6">
        <DialogHeader className="border-b border-stone-200/70 pb-4 pr-8">
          <DialogTitle className="break-all text-lg font-extrabold text-[#0c172b]">{user.email}</DialogTitle>
          <DialogDescription className="text-xs text-stone-500">
            Moderasi akun. Setiap aksi dicatat di audit admin dan memberi notifikasi ke pengguna.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Info label="User ID" value={user.id} mono />
            <Info label="Peran" value={user.role} />
            <div>
              <dt className="text-[10px] font-extrabold uppercase tracking-wider text-stone-400">Status akun</dt>
              <dd className="mt-1"><AccountStatusBadge status={user.status} /></dd>
            </div>
            <div>
              <dt className="text-[10px] font-extrabold uppercase tracking-wider text-stone-400">KYC</dt>
              <dd className="mt-1"><KycStatusBadge status={user.kycStatus} /></dd>
            </div>
            <Info label="Ditangguhkan sejak" value={user.suspendedAt ? formatDateTime(user.suspendedAt) : "-"} />
            <Info label="Terdaftar" value={formatDateTime(user.createdAt)} />
          </dl>

          {submitError && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 font-bold text-red-700">
              {submitError}
            </p>
          )}

          {!mode && (
            <section className="flex flex-col gap-2 border-t border-stone-200 pt-4 sm:flex-row sm:justify-end">
              {actions.length === 0 && (
                <p className="text-stone-500">
                  Tidak ada aksi tersedia. Akun dihentikan hanya bisa dipulihkan lewat persetujuan banding.
                </p>
              )}
              {actions.includes("verify_kyc") && (
                <Button variant="outline" onClick={() => setMode("verify_kyc")} className="h-11 rounded-xl text-xs font-extrabold">
                  <ShieldCheck className="h-4 w-4" />
                  Verifikasi KYC
                </Button>
              )}
              {actions.includes("unsuspend") && (
                <Button onClick={() => setMode("unsuspend")} className="h-11 rounded-xl bg-emerald-600 text-xs font-extrabold text-white hover:bg-emerald-700">
                  <UserCheck className="h-4 w-4" />
                  Pulihkan Akun
                </Button>
              )}
              {actions.includes("suspend") && (
                <Button variant="destructive" onClick={() => setMode("suspend")} className="h-11 rounded-xl text-xs font-extrabold">
                  <ShieldBan className="h-4 w-4" />
                  Tangguhkan Akun
                </Button>
              )}
            </section>
          )}

          {mode === "verify_kyc" && (
            <Panel title="Verifikasi KYC">
              <p className="text-stone-600">
                Tandai KYC akun ini terverifikasi. Pengguna diberi tahu dan batas penarikan dicabut. Pastikan dokumen sudah diperiksa.
              </p>
              <Buttons
                busy={isSubmitting}
                onCancel={reset}
                onConfirm={submitVerify}
                label="Ya, Verifikasi KYC"
                icon={<CheckCircle2 className="h-4 w-4" />}
              />
            </Panel>
          )}

          {mode === "unsuspend" && (
            <Panel title="Pulihkan akun" tone="success">
              <Textarea
                id="unsuspend-note"
                label="Catatan untuk pengguna (opsional)"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={REASON_MAX}
                disabled={isSubmitting}
                className="resize-y"
              />
              <Buttons
                busy={isSubmitting}
                onCancel={reset}
                onConfirm={submitUnsuspend}
                label="Ya, Pulihkan Akun"
                className="bg-emerald-600 hover:bg-emerald-700"
              />
            </Panel>
          )}

          {mode === "suspend" && (
            <Panel title="Tangguhkan akun" tone="danger">
              <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-red-800">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p className="font-bold">
                  Pengguna langsung tidak bisa melakukan aksi tulis dan akan diberi tahu alasan serta hak banding 14 hari.
                </p>
              </div>
              <fieldset className="space-y-2" disabled={isSubmitting}>
                <legend className="text-xs font-extrabold text-stone-900">Jenis tindakan</legend>
                <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border border-stone-200 bg-white p-3">
                  <input
                    type="radio"
                    name="suspend-status"
                    checked={suspendStatus === "suspended"}
                    onChange={() => setSuspendStatus("suspended")}
                    className="mt-0.5 h-4 w-4 accent-red-600"
                  />
                  <span><strong>Tangguhkan</strong> - bisa dipulihkan admin atau lewat banding.</span>
                </label>
                <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border border-stone-200 bg-white p-3">
                  <input
                    type="radio"
                    name="suspend-status"
                    checked={suspendStatus === "terminated"}
                    onChange={() => setSuspendStatus("terminated")}
                    className="mt-0.5 h-4 w-4 accent-red-600"
                  />
                  <span><strong>Hentikan permanen</strong> - tidak bisa dipulihkan langsung; hanya lewat persetujuan banding.</span>
                </label>
              </fieldset>
              <Textarea
                id="suspend-reason"
                label="Alasan (dikirim ke pengguna)"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={REASON_MAX}
                required
                disabled={isSubmitting}
                className="resize-y"
                error={validationError?.includes("Alasan") ? validationError : undefined}
              />
              <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-red-900">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  disabled={isSubmitting}
                  className="mt-0.5 h-4 w-4 accent-red-600"
                />
                <span className="font-bold">
                  Saya yakin {suspendStatus === "terminated" ? "menghentikan permanen" : "menangguhkan"} akun {user.email}.
                </span>
              </label>
              {validationError && !validationError.includes("Alasan") && (
                <p role="alert" className="font-bold text-red-600">{validationError}</p>
              )}
              <Buttons
                busy={isSubmitting}
                onCancel={reset}
                onConfirm={submitSuspend}
                label={suspendStatus === "terminated" ? "Hentikan Akun" : "Tangguhkan Akun"}
                className="bg-red-600 hover:bg-red-700"
              />
            </Panel>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-extrabold uppercase tracking-wider text-stone-400">{label}</dt>
      <dd className={`mt-1 break-all text-xs font-semibold text-stone-800 ${mono ? "font-mono" : ""}`}>{value}</dd>
    </div>
  );
}

function Panel({ title, tone = "neutral", children }: { title: string; tone?: "neutral" | "success" | "danger"; children: React.ReactNode }) {
  const toneClass =
    tone === "success" ? "border-emerald-200 bg-emerald-50/40" : tone === "danger" ? "border-red-200 bg-red-50/30" : "border-blue-200 bg-blue-50/40";
  return (
    <section className={`space-y-3 rounded-xl border p-4 ${toneClass}`}>
      <h3 className="text-sm font-extrabold text-stone-900">{title}</h3>
      {children}
    </section>
  );
}

function Buttons({
  busy,
  onCancel,
  onConfirm,
  label,
  className = "bg-[#0c172b] hover:bg-[#12213a]",
  icon,
}: {
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  label: string;
  className?: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button variant="outline" onClick={onCancel} disabled={busy} className="h-11 rounded-xl border-stone-300 text-xs font-extrabold">
        Batal
      </Button>
      <Button onClick={onConfirm} disabled={busy} aria-busy={busy} className={`h-11 rounded-xl px-5 text-xs font-extrabold text-white ${className}`}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
        {busy ? "Menyimpan..." : label}
      </Button>
    </div>
  );
}
