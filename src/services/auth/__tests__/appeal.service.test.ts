import { beforeEach, describe, expect, it, vi } from "vitest";

import { FunctionExecutionError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  callApi: vi.fn(),
  mockDelay: vi.fn(),
  useMockData: false,
  order: [] as string[],
  signInWithPassword: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/lib/api/call-api", () => ({ callApi: mocks.callApi }));
vi.mock("@/lib/mock-delay", () => ({ mockDelay: mocks.mockDelay }));
vi.mock("@/config/data-source.config", () => ({
  DATA_SOURCE_CONFIG: {
    get useMockData() {
      return mocks.useMockData;
    },
  },
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signInWithPassword: mocks.signInWithPassword, signOut: mocks.signOut } }),
}));

const { submitAppeal, submitAppealWithCredentials } = await import("../appeal.service");

const created = { appealId: "appeal-1", status: "submitted", slaDecidedAt: "2026-12-25T00:00:00.000Z", notificationId: "n1" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.useMockData = false;
  mocks.order = [];
  mocks.signInWithPassword.mockImplementation(async () => {
    mocks.order.push("signIn");
    return { error: null };
  });
  mocks.signOut.mockImplementation(async () => {
    mocks.order.push("signOut");
    return { error: null };
  });
  mocks.callApi.mockImplementation(async () => {
    mocks.order.push("callApi");
    return created;
  });
});

describe("submitAppeal", () => {
  it("memanggil POST /api/appeals (createAppeal) dengan alasan dan bukti ter-trim", async () => {
    const result = await submitAppeal({ reason: "  Saya tidak melanggar  ", evidence: " https://bukti.test/a " });

    expect(mocks.callApi).toHaveBeenCalledWith("createAppeal", {
      reason: "Saya tidak melanggar",
      evidence: "https://bukti.test/a",
    });
    expect(result).toEqual({
      success: true,
      data: { appealId: "appeal-1", status: "submitted", slaDecidedAt: "2026-12-25T00:00:00.000Z" },
    });
  });

  it("tidak mengirim evidence bila kosong", async () => {
    await submitAppeal({ reason: "alasan", evidence: "   " });
    expect(mocks.callApi).toHaveBeenCalledWith("createAppeal", { reason: "alasan" });
  });

  it("menolak alasan kosong atau terlalu panjang tanpa memanggil server", async () => {
    const empty = await submitAppeal({ reason: "   " });
    expect(empty).toMatchObject({ success: false, code: "validation", error: "Alasan banding wajib diisi." });

    const long = await submitAppeal({ reason: "x".repeat(1001) });
    expect(long).toMatchObject({ success: false, code: "validation", error: "Alasan banding maksimal 1000 karakter." });

    const longEvidence = await submitAppeal({ reason: "ok", evidence: "x".repeat(2049) });
    expect(longEvidence).toMatchObject({ success: false, code: "validation" });

    expect(mocks.callApi).not.toHaveBeenCalled();
  });

  it("meneruskan pesan aturan dari server (mis. batas 14 hari)", async () => {
    mocks.callApi.mockRejectedValueOnce(
      new FunctionExecutionError("Batas waktu banding telah berakhir.", 403, "forbidden"),
    );
    const result = await submitAppeal({ reason: "alasan" });
    expect(result).toMatchObject({ success: false, code: "forbidden", error: "Batas waktu banding telah berakhir." });
  });

  it("banding terbuka sudah ada (409) → validation dengan pesan server", async () => {
    mocks.callApi.mockRejectedValueOnce(
      new FunctionExecutionError("Anda sudah memiliki banding yang sedang diproses.", 409, "validation"),
    );
    const result = await submitAppeal({ reason: "alasan" });
    expect(result).toMatchObject({
      success: false,
      code: "validation",
      error: "Anda sudah memiliki banding yang sedang diproses.",
    });
  });

  it("gagal jaringan → pesan dari callApi", async () => {
    mocks.callApi.mockRejectedValueOnce(new FunctionExecutionError("Tidak dapat terhubung ke server.", 0, "server"));
    const result = await submitAppeal({ reason: "alasan" });
    expect(result).toMatchObject({ success: false, code: "server", error: "Tidak dapat terhubung ke server." });
  });

  it("mode mock: tidak memanggil API", async () => {
    mocks.useMockData = true;
    const result = await submitAppeal({ reason: "alasan" });
    expect(result.success).toBe(true);
    expect(result.data.appealId).toBe("mock-appeal");
    expect(mocks.callApi).not.toHaveBeenCalled();
  });
});

describe("submitAppealWithCredentials", () => {
  const credentials = { email: "user@example.test", password: "rahasia-aman" };

  it("masuk → kirim banding → keluar, berurutan", async () => {
    const result = await submitAppealWithCredentials(credentials, { reason: "alasan" });

    expect(result.success).toBe(true);
    expect(mocks.order).toEqual(["signIn", "callApi", "signOut"]);
    expect(mocks.signInWithPassword).toHaveBeenCalledWith(credentials);
    expect(mocks.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("tetap keluar bila banding ditolak server", async () => {
    mocks.callApi.mockRejectedValueOnce(
      new FunctionExecutionError("Akun Anda berstatus aktif, tidak bisa banding.", 403, "forbidden"),
    );
    const result = await submitAppealWithCredentials(credentials, { reason: "alasan" });

    expect(result).toMatchObject({ success: false, error: "Akun Anda berstatus aktif, tidak bisa banding." });
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });

  it("gagal keluar tidak menutupi hasil banding", async () => {
    mocks.signOut.mockRejectedValueOnce(new Error("network"));
    const result = await submitAppealWithCredentials(credentials, { reason: "alasan" });
    expect(result.success).toBe(true);
  });

  it("kredensial salah: tidak mengirim banding dan tidak ada sesi untuk diakhiri", async () => {
    mocks.signInWithPassword.mockResolvedValueOnce({
      error: { name: "AuthApiError", status: 400, code: "invalid_credentials", message: "Invalid login credentials" },
    });
    const result = await submitAppealWithCredentials(credentials, { reason: "alasan" });

    expect(result.success).toBe(false);
    expect(mocks.callApi).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it("validasi input sebelum menyentuh Supabase", async () => {
    const noEmail = await submitAppealWithCredentials({ email: "", password: "x" }, { reason: "alasan" });
    expect(noEmail).toMatchObject({ success: false, code: "validation" });
    const noReason = await submitAppealWithCredentials(credentials, { reason: "" });
    expect(noReason).toMatchObject({ success: false, code: "validation" });
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });

  it("mode mock: tanpa Supabase", async () => {
    mocks.useMockData = true;
    const result = await submitAppealWithCredentials(credentials, { reason: "alasan" });
    expect(result.success).toBe(true);
    expect(mocks.signInWithPassword).not.toHaveBeenCalled();
  });
});
