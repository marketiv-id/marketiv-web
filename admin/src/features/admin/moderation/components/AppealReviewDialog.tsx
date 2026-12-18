"use client";

import { useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from "lucide-react";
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

import { describeModerationError, reviewAppeal } from "../services/moderation.service";
import type { AppealDecision, ModerationAppeal } from "../types";
import { APPEAL_NOTE_MAX, canReviewAppeal, isAppealOverdue, safeHttpUrl } from "../utils";
import { AccountStatusBadge, AppealStatusBadge } from "./ModerationBadges";

interface AppealReviewDialogProps {
  appeal: ModerationAppeal;
  onClose: () => void;
  /** Dipanggil setelah putusan sukses atau konflik (data perlu disegarkan). */
  onChanged: () => void;
}

export function AppealReviewDialog({ appeal, onClose, onChanged }: AppealReviewDialogProps) {
  const [decision, setDecision] = useState<AppealDecision | null>(null);
  const [note, setNote] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const lockRef = useRef(false);
  const reviewable = canReviewAppeal(appeal.status);
  const evidenceUrl = safeHttpUrl(appeal.evidence);

  const reset = () => {
    setDecision(null);
    setNote("");
    setValidationError(null);
    setSubmitError(null);
  };

  const submit = async () => {
    if (lockRef.current || !decision) return;
    if (decision === "rejected" && !note.trim()) {
      setValidationError("Alasan penolakan wajib diisi; pengguna menerimanya di notifikasi.");
      return;
    }
    setValidationError(null);
    lockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      await reviewAppeal(appeal.id, decision, note);
      toast.success(decision === "approved" ? "Banding disetujui, akun dipulihkan." : "Banding ditolak.");
      onChanged();
      onClose();
    } catch (error) {
      const message = describeModerationError(error);
      setSubmitError(message);
      toast.error(message);
      if (error instanceof AdminFunctionExecutionError && error.statusCode === 409) onChanged();
    } finally {
      lockRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-2xl sm:p-6">
        <DialogHeader className="border-b border-stone-200/70 pb-4 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="text-lg font-extrabold text-[#0c172b]">Review Banding</DialogTitle>
            <AppealStatusBadge status={appeal.status} />
          </div>
          <DialogDescription className="text-xs text-stone-500">
            Isi banding ditulis pengguna. Perlakukan sebagai teks tidak tepercaya.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Info label="Appeal ID" value={appeal.id} mono />
            <Info label="Akun" value={appeal.userEmail ?? appeal.userId} />
            <div>
              <dt className="text-[10px] font-extrabold uppercase tracking-wider text-stone-400">Status akun sekarang</dt>
              <dd className="mt-1">{appeal.userStatus ? <AccountStatusBadge status={appeal.userStatus} /> : "-"}</dd>
            </div>
            <Info label="Tindakan yang dibanding" value={appeal.actionRef} />
            <Info label="Diajukan" value={formatDateTime(appeal.createdAt)} />
            <Info
              label="Target keputusan (SLA)"
              value={`${formatDateTime(appeal.slaDecidedAt)}${reviewable && isAppealOverdue(appeal.slaDecidedAt) ? " (lewat SLA)" : ""}`}
            />
          </dl>

          <section className="rounded-xl border border-stone-200/80 bg-white p-4">
            <h3 className="font-extrabold text-stone-900">Alasan banding</h3>
            <p className="mt-2 whitespace-pre-wrap break-words text-stone-700">{appeal.reason}</p>
            <h3 className="mt-4 font-extrabold text-stone-900">Bukti</h3>
            {appeal.evidence ? (
              evidenceUrl ? (
                <a
                  href={evidenceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 block break-all font-bold text-orange-700 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
                >
                  {appeal.evidence}
                </a>
              ) : (
                <p className="mt-2 whitespace-pre-wrap break-words text-stone-700">{appeal.evidence}</p>
              )
            ) : (
              <p className="mt-2 text-stone-500">Tidak ada bukti dilampirkan.</p>
            )}
          </section>

          {!reviewable && (
            <section className="rounded-xl border border-stone-200/80 bg-stone-50 p-4">
              <h3 className="font-extrabold text-stone-900">Keputusan</h3>
              <p className="mt-2 whitespace-pre-wrap break-words text-stone-700">{appeal.decision || "Tanpa catatan."}</p>
              <p className="mt-2 text-stone-500">Diputus: {appeal.decidedAt ? formatDateTime(appeal.decidedAt) : "-"}</p>
            </section>
          )}

          {submitError && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 font-bold text-red-700">
              {submitError}
            </p>
          )}

          {reviewable && !decision && (
            <section className="flex flex-col gap-2 border-t border-stone-200 pt-4 sm:flex-row sm:justify-end">
              <Button variant="destructive" onClick={() => setDecision("rejected")} className="h-11 rounded-xl text-xs font-extrabold">
                <XCircle className="h-4 w-4" />
                Tolak Banding
              </Button>
              <Button onClick={() => setDecision("approved")} className="h-11 rounded-xl bg-emerald-600 text-xs font-extrabold text-white hover:bg-emerald-700">
                <CheckCircle2 className="h-4 w-4" />
                Setujui Banding
              </Button>
            </section>
          )}

          {reviewable && decision && (
            <section
              className={`space-y-3 rounded-xl border p-4 ${decision === "approved" ? "border-emerald-200 bg-emerald-50/40" : "border-red-200 bg-red-50/30"}`}
            >
              <h3 className="text-sm font-extrabold text-stone-900">
                {decision === "approved" ? "Setujui banding" : "Tolak banding"}
              </h3>
              <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <p className="font-bold">
                  {decision === "approved"
                    ? "Akun langsung dipulihkan menjadi aktif dan pengguna diberi tahu. Putusan tidak bisa diubah."
                    : "Pengguna diberi tahu bahwa banding ditolak. Putusan tidak bisa diubah."}
                </p>
              </div>
              <Textarea
                id="appeal-note"
                label={decision === "rejected" ? "Alasan penolakan (dikirim ke pengguna)" : "Catatan untuk pengguna (opsional)"}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                maxLength={APPEAL_NOTE_MAX}
                required={decision === "rejected"}
                disabled={isSubmitting}
                className="resize-y"
                error={validationError ?? undefined}
              />
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="outline" onClick={reset} disabled={isSubmitting} className="h-11 rounded-xl border-stone-300 text-xs font-extrabold">
                  Batal
                </Button>
                <Button
                  onClick={() => void submit()}
                  disabled={isSubmitting}
                  aria-busy={isSubmitting}
                  className={`h-11 rounded-xl px-5 text-xs font-extrabold text-white ${decision === "approved" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"}`}
                >
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  {isSubmitting ? "Menyimpan..." : decision === "approved" ? "Ya, Setujui" : "Ya, Tolak"}
                </Button>
              </div>
            </section>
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
