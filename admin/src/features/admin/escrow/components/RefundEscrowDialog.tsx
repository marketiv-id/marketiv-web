"use client";

import { useRef, useState } from "react";
import { AlertTriangle, Loader2, Undo2 } from "lucide-react";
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
import { formatDateTime, formatRupiah } from "@/lib/admin/formatters";
import { AdminFunctionExecutionError } from "@/lib/api/errors";

import { refundEscrow } from "../services/escrow.service";
import type { StuckEscrow } from "../types";
import { describeEscrowError, REFUND_REASON_MAX, validateRefundReason } from "../utils";

interface RefundEscrowDialogProps {
  escrow: StuckEscrow;
  onClose: () => void;
  /** Dipanggil setelah refund sukses atau konflik (antrean perlu disegarkan). */
  onChanged: () => void;
}

export function RefundEscrowDialog({ escrow, onClose, onChanged }: RefundEscrowDialogProps) {
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const lockRef = useRef(false);

  const submit = async () => {
    if (lockRef.current) return;
    const invalid = validateRefundReason(reason);
    if (invalid) {
      setValidationError(invalid);
      return;
    }
    if (!confirmed) {
      setValidationError("Centang konfirmasi sebelum melanjutkan.");
      return;
    }
    setValidationError(null);
    lockRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    try {
      const result = await refundEscrow(escrow.orderId, reason);
      toast.success(result.status === "already_refunded" ? "Escrow sudah di-refund sebelumnya." : "Escrow di-refund ke wallet UMKM.");
      onChanged();
      onClose();
    } catch (error) {
      const message = describeEscrowError(error);
      setSubmitError(message);
      toast.error(message);
      // 409 = status berubah (mis. kreator kirim versi baru); segarkan antrean.
      if (error instanceof AdminFunctionExecutionError && error.statusCode === 409) onChanged();
    } finally {
      lockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const reasonError = validationError?.includes("Alasan") ? validationError : undefined;

  return (
    <Dialog open onOpenChange={(open) => !open && !isSubmitting && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-2xl sm:p-6">
        <DialogHeader className="border-b border-stone-200/70 pb-4 pr-8">
          <DialogTitle className="break-all text-lg font-extrabold text-[#0c172b]">Refund escrow order {escrow.orderId}</DialogTitle>
          <DialogDescription className="text-xs text-stone-500">
            Dana escrow dikembalikan utuh ke wallet UMKM, order dibatalkan, dan kreator diberi notifikasi beserta alasanmu.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Info label="Jumlah dikembalikan" value={formatRupiah(escrow.amount)} />
            <Info label="Status order" value={escrow.orderStatus} />
            <Info label="Deliverable terbaru" value={`Versi ${escrow.deliverableVersion} (${escrow.deliverableStatus})`} />
            <Info label="Divalidasi invalid" value={escrow.validatedAt ? formatDateTime(escrow.validatedAt) : "-"} />
            <Info label="UMKM ID" value={escrow.umkmId} mono />
            <Info label="Kreator ID" value={escrow.creatorId} mono />
          </dl>

          {escrow.validationNotes && (
            <div className="rounded-xl border border-stone-200 bg-white p-3">
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-stone-400">Catatan validasi</p>
              <p className="mt-1 whitespace-pre-wrap break-words font-semibold text-stone-800">{escrow.validationNotes}</p>
            </div>
          )}

          <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-red-800" role="note">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p className="font-bold">
              Refund tidak bisa dibatalkan. Kreator tidak dibayar untuk order ini. Pastikan keputusan sudah final.
            </p>
          </div>

          {submitError && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 font-bold text-red-700">
              {submitError}
            </p>
          )}

          <Textarea
            id="refund-reason"
            label="Alasan refund (dicatat di audit dan dikirim ke kreator)"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={REFUND_REASON_MAX}
            required
            disabled={isSubmitting}
            className="resize-y"
            error={reasonError}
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
              Saya yakin me-refund {formatRupiah(escrow.amount)} untuk order {escrow.orderId}.
            </span>
          </label>
          {validationError && !reasonError && (
            <p role="alert" className="font-bold text-red-600">{validationError}</p>
          )}

          <div className="flex flex-col-reverse gap-2 border-t border-stone-200 pt-4 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={onClose} disabled={isSubmitting} className="h-11 rounded-xl border-stone-300 text-xs font-extrabold">
              Batal
            </Button>
            <Button
              onClick={() => void submit()}
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className="h-11 rounded-xl bg-red-600 px-5 text-xs font-extrabold text-white hover:bg-red-700"
            >
              {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Undo2 className="h-4 w-4" aria-hidden="true" />}
              {isSubmitting ? "Memproses..." : "Ya, Refund Escrow"}
            </Button>
          </div>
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
