import { DATA_SOURCE_CONFIG } from "@/config/data-source.config";
import { callApi } from "@/lib/api/call-api";
import { authErrorCode, authErrorMessage } from "@/lib/auth/auth-error";
import { mockDelay } from "@/lib/mock-delay";
import { createClient } from "@/lib/supabase/client";
import { appealSchema, type AppealInput } from "@/lib/validations/appeal.schema";
import { loginSchema, type LoginInput } from "@/lib/validations/auth.schema";
import { parseOrErrors } from "@/lib/validations/to-field-errors";
import { fail, failFromWriteError, failValidation, noData, ok } from "@/services/shared/service-result";
import type { ServiceResult } from "@/types/domain";

/**
 * Banding akun ditangguhkan/dihentikan → `POST /api/appeals` (M-009).
 *
 * Aturan (akun nonaktif, ≤ 14 hari sejak suspend, satu banding terbuka)
 * ditegakkan RPC `create_appeal`; pesan Indonesia-nya diteruskan ke UI.
 *
 * Login biasa MENGAKHIRI sesi akun ditangguhkan (auth.service `login`), jadi
 * akun seperti itu tidak punya sesi saat membuka halaman banding.
 * `submitAppealWithCredentials` masuk, mengirim banding, lalu SELALU keluar
 * lagi (sesi lokal) tanpa menyentuh logika login yang sudah ada.
 */

export interface AppealSubmitted {
  appealId: string;
  status: "submitted";
  /** ISO — target keputusan admin (7 hari sejak diajukan). */
  slaDecidedAt: string;
}

const MOCK_SLA_DAYS = 7;

function firstError(errors: Record<string, string>, fallback: string): string {
  return Object.values(errors)[0] ?? fallback;
}

/** Kirim banding memakai sesi yang sedang aktif. */
export async function submitAppeal(input: AppealInput): Promise<ServiceResult<AppealSubmitted>> {
  const parsed = parseOrErrors(appealSchema, input);
  if (!parsed.ok) {
    return failValidation(firstError(parsed.errors, "Data banding tidak valid."), noData<AppealSubmitted>());
  }

  if (DATA_SOURCE_CONFIG.useMockData) {
    await mockDelay(400);
    return ok({
      appealId: "mock-appeal",
      status: "submitted",
      slaDecidedAt: new Date(Date.now() + MOCK_SLA_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    });
  }

  try {
    const { reason, evidence } = parsed.data;
    const result = await callApi<AppealSubmitted>("createAppeal", {
      reason,
      ...(evidence ? { evidence } : {}),
    });
    return ok({ appealId: result.appealId, status: "submitted", slaDecidedAt: result.slaDecidedAt });
  } catch (error) {
    return failFromWriteError(error, noData<AppealSubmitted>(), undefined, "appeal.submit");
  }
}

/**
 * Masuk dengan email + password, kirim banding, lalu keluar.
 * Sesi tidak pernah dibiarkan hidup setelah pemanggilan ini.
 */
export async function submitAppealWithCredentials(
  credentials: LoginInput,
  input: AppealInput,
): Promise<ServiceResult<AppealSubmitted>> {
  const parsedCredentials = parseOrErrors(loginSchema, credentials);
  if (!parsedCredentials.ok) {
    return failValidation(
      firstError(parsedCredentials.errors, "Email dan password wajib diisi."),
      noData<AppealSubmitted>(),
    );
  }
  const parsedAppeal = parseOrErrors(appealSchema, input);
  if (!parsedAppeal.ok) {
    return failValidation(firstError(parsedAppeal.errors, "Data banding tidak valid."), noData<AppealSubmitted>());
  }

  if (DATA_SOURCE_CONFIG.useMockData) return submitAppeal(parsedAppeal.data);

  const supabase = createClient();
  const { error: signInError } = await supabase.auth.signInWithPassword(parsedCredentials.data);
  if (signInError) {
    return fail(
      authErrorMessage(signInError, "Gagal masuk. Periksa email dan password."),
      authErrorCode(signInError),
      noData<AppealSubmitted>(),
    );
  }

  try {
    return await submitAppeal(parsedAppeal.data);
  } finally {
    try {
      await supabase.auth.signOut({ scope: "local" });
    } catch {
      // Gagal keluar tidak boleh menutupi hasil banding.
    }
  }
}
