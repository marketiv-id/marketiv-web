import { z } from "zod";

/**
 * Banding akun nonaktif (M-009). Batas panjang mengikuti route
 * `POST /api/appeals` (`src/server/appeals/create-appeal.ts`) dan kolom
 * `public.appeals`: alasan 1..1000, bukti ≤ 2048.
 */
export const APPEAL_REASON_MAX = 1000;
export const APPEAL_EVIDENCE_MAX = 2048;

export const appealSchema = z.object({
  reason: z
    .string({ error: "Alasan banding wajib diisi." })
    .trim()
    .min(1, "Alasan banding wajib diisi.")
    .max(APPEAL_REASON_MAX, `Alasan banding maksimal ${APPEAL_REASON_MAX} karakter.`),
  evidence: z
    .string()
    .trim()
    .max(APPEAL_EVIDENCE_MAX, `Bukti maksimal ${APPEAL_EVIDENCE_MAX} karakter.`)
    .optional(),
});
export type AppealInput = z.infer<typeof appealSchema>;
