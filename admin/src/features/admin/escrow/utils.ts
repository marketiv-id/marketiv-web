import { AdminFunctionExecutionError } from "@/lib/api/errors";

export const REFUND_REASON_MAX = 500;

/** Pesan validasi alasan refund; `null` bila valid. */
export function validateRefundReason(raw: string): string | null {
  const reason = raw.trim();
  if (!reason) return "Alasan refund wajib diisi.";
  if (reason.length > REFUND_REASON_MAX) return `Alasan refund maksimal ${REFUND_REASON_MAX} karakter.`;
  return null;
}

/** Pesan UI untuk error baca/tulis escrow (status HTTP diterjemahkan, pesan route dipertahankan). */
export function describeEscrowError(error: unknown): string {
  if (error instanceof AdminFunctionExecutionError) {
    if (error.statusCode === 401) return "Sesi admin berakhir. Muat ulang halaman lalu masuk kembali.";
    if (error.statusCode === 403) return error.message || "Akses ditolak.";
    if (error.statusCode === 409) return `${error.message} Segarkan antrean lalu periksa status terbaru.`;
    return error.message;
  }
  return error instanceof Error ? error.message : "Terjadi kesalahan. Coba lagi.";
}
