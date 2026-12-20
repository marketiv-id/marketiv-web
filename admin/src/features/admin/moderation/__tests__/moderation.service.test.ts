import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AdminFunctionExecutionError } from "@/lib/api/errors";
import { createFakeSupabase } from "@/test/fake-supabase";
import { stubFetch } from "@/test/fetch-mock";

import {
  describeModerationError,
  listModerationAppeals,
  listModerationUsers,
  ModerationReadError,
  reviewAppeal,
  suspendUser,
  unsuspendUser,
  verifyUserKyc,
} from "../services/moderation.service";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

const reader = (db: ReturnType<typeof createFakeSupabase>) => db as unknown as Parameters<typeof listModerationUsers>[1];

describe("listModerationUsers", () => {
  const seed = {
    users: [
      { id: USER_ID, email: "satu@example.test", role: "creator", status: "active", kyc_status: "none", suspended_at: null, created_at: "2026-01-02T00:00:00Z" },
      { id: OTHER_ID, email: "dua@example.test", role: "umkm", status: "suspended", kyc_status: "verified", suspended_at: "2026-02-01T00:00:00Z", created_at: "2026-01-01T00:00:00Z" },
    ],
  };

  it("memetakan baris dan mengurutkan terbaru dulu", async () => {
    const db = createFakeSupabase(seed);
    const users = await listModerationUsers({}, reader(db));
    expect(users.map((u) => u.id)).toEqual([USER_ID, OTHER_ID]);
    expect(users[1]).toMatchObject({ status: "suspended", kycStatus: "verified", suspendedAt: "2026-02-01T00:00:00Z" });
  });

  it("filter status", async () => {
    const db = createFakeSupabase(seed);
    const users = await listModerationUsers({ status: "suspended" }, reader(db));
    expect(users.map((u) => u.id)).toEqual([OTHER_ID]);
    expect(db.calls[0].filters).toContain("status.eq.suspended");
  });

  it("cari email memakai ilike dengan wildcard di-escape", async () => {
    const db = createFakeSupabase(seed);
    await listModerationUsers({ search: "50%_off" }, reader(db));
    expect(db.calls[0].filters).toContain("email.ilike.%50\\%\\_off%");
  });

  it("cari UUID memakai eq id", async () => {
    const db = createFakeSupabase(seed);
    const users = await listModerationUsers({ search: USER_ID.toUpperCase() }, reader(db));
    expect(db.calls[0].filters).toContain(`id.eq.${USER_ID}`);
    expect(users).toHaveLength(1);
  });

  it("nilai tak dikenal jatuh ke default aman", async () => {
    const db = createFakeSupabase({ users: [{ ...seed.users[0], status: "weird", kyc_status: "weird" }] });
    const [user] = await listModerationUsers({}, reader(db));
    expect(user.status).toBe("active");
    expect(user.kycStatus).toBe("none");
  });

  it("error baca → pesan generik", async () => {
    const db = createFakeSupabase(seed);
    db.failTable("users", { code: "42501", message: "detail internal" });
    await expect(listModerationUsers({}, reader(db))).rejects.toThrow(new ModerationReadError("Gagal memuat daftar akun."));
  });
});

describe("listModerationAppeals", () => {
  const appeal = (id: string, status: string, patch: Record<string, unknown> = {}) => ({
    id,
    user_id: USER_ID,
    action_ref: "unknown",
    reason: "Saya tidak melanggar",
    evidence: null,
    status,
    decision: null,
    deadline_at: "2026-03-01T00:00:00Z",
    sla_decided_at: "2026-02-08T00:00:00Z",
    decided_at: null,
    created_at: "2026-02-01T00:00:00Z",
    users: { email: "satu@example.test", status: "suspended" },
    ...patch,
  });
  const seed = {
    appeals: [appeal("a1", "submitted"), appeal("a2", "under_review"), appeal("a3", "approved"), appeal("a4", "rejected")],
  };

  it("open = submitted + under_review, sertakan email akun", async () => {
    const db = createFakeSupabase(seed);
    const appeals = await listModerationAppeals("open", reader(db));
    expect(appeals.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(appeals[0]).toMatchObject({ userEmail: "satu@example.test", userStatus: "suspended" });
  });

  it("filter approved / rejected / all", async () => {
    const db = createFakeSupabase(seed);
    expect((await listModerationAppeals("approved", reader(db))).map((a) => a.id)).toEqual(["a3"]);
    expect((await listModerationAppeals("rejected", reader(db))).map((a) => a.id)).toEqual(["a4"]);
    expect(await listModerationAppeals("all", reader(db))).toHaveLength(4);
  });

  it("relasi users berupa array atau null tetap aman", async () => {
    const db = createFakeSupabase({
      appeals: [appeal("a1", "submitted", { users: [{ email: "arr@example.test", status: "active" }] }), appeal("a2", "submitted", { users: null })],
    });
    const appeals = await listModerationAppeals("all", reader(db));
    expect(appeals[0].userEmail).toBe("arr@example.test");
    expect(appeals[1].userEmail).toBeNull();
  });

  it("error baca → pesan generik", async () => {
    const db = createFakeSupabase(seed);
    db.failTable("appeals", { code: "42501", message: "detail internal" });
    await expect(listModerationAppeals("open", reader(db))).rejects.toThrow("Gagal memuat daftar banding.");
  });
});

describe("aksi tulis", () => {
  let api: ReturnType<typeof stubFetch>;
  beforeEach(() => {
    api = stubFetch();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("suspendUser POST ke route suspend dengan status + alasan ter-trim", async () => {
    api.respond(200, { status: "terminated", deadlineAt: "2026-03-01T00:00:00Z", notificationId: "n1" });
    const result = await suspendUser(USER_ID, "terminated", "  spam  ");
    expect(result).toEqual({ status: "terminated", deadlineAt: "2026-03-01T00:00:00Z" });
    expect(api.calls[0]).toEqual({ url: `/api/admin/users/${USER_ID}/suspend`, method: "POST" });
    expect(api.bodies[0]).toEqual({ status: "terminated", reason: "spam" });
  });

  it("suspendUser menolak alasan kosong/terlalu panjang tanpa memanggil server", async () => {
    await expect(suspendUser(USER_ID, "suspended", "   ")).rejects.toThrow("Alasan wajib diisi.");
    await expect(suspendUser(USER_ID, "suspended", "x".repeat(501))).rejects.toThrow("maksimal 500");
    expect(api.calls).toHaveLength(0);
  });

  it("suspendUser: respons tidak valid → 502", async () => {
    api.respond(200, { status: "active" });
    await expect(suspendUser(USER_ID, "suspended", "alasan")).rejects.toMatchObject({ statusCode: 502 });
  });

  it("unsuspendUser kirim catatan hanya bila ada", async () => {
    api.respond(200, { status: "active", notificationId: "n" }).respond(200, { status: "active", notificationId: "n" });
    await unsuspendUser(USER_ID);
    await unsuspendUser(USER_ID, " maaf ");
    expect(api.calls[0].url).toBe(`/api/admin/users/${USER_ID}/unsuspend`);
    expect(api.bodies[0]).toEqual({});
    expect(api.bodies[1]).toEqual({ note: "maaf" });
  });

  it("verifyUserKyc melaporkan alreadyVerified", async () => {
    api.respond(200, { status: "ok", userId: USER_ID, kyc_status: "verified", alreadyVerified: true });
    expect(await verifyUserKyc(USER_ID)).toEqual({ alreadyVerified: true });
    expect(api.calls[0].url).toBe(`/api/admin/users/${USER_ID}/verify-kyc`);
  });

  it("reviewAppeal setujui tanpa catatan", async () => {
    api.respond(200, { status: "approved", notificationId: "n" });
    await reviewAppeal("appeal-1", "approved");
    expect(api.calls[0]).toEqual({ url: "/api/admin/appeals/appeal-1/review", method: "POST" });
    expect(api.bodies[0]).toEqual({ decision: "approved" });
  });

  it("reviewAppeal tolak wajib alasan", async () => {
    await expect(reviewAppeal("appeal-1", "rejected", "  ")).rejects.toThrow("Alasan penolakan wajib diisi.");
    expect(api.calls).toHaveLength(0);
    api.respond(200, { status: "rejected", notificationId: "n" });
    await reviewAppeal("appeal-1", "rejected", "bukti kurang");
    expect(api.bodies[0]).toEqual({ decision: "rejected", note: "bukti kurang" });
  });

  it("reviewAppeal: status respons tidak sesuai keputusan → 502", async () => {
    api.respond(200, { status: "rejected", notificationId: "n" });
    await expect(reviewAppeal("appeal-1", "approved")).rejects.toMatchObject({ statusCode: 502 });
  });

  it("error route (409) diteruskan dengan pesannya", async () => {
    api.respond(409, { error: "Appeal is already decided" });
    await expect(reviewAppeal("appeal-1", "approved")).rejects.toMatchObject({ statusCode: 409, message: "Appeal is already decided" });
  });
});

describe("describeModerationError", () => {
  it("menerjemahkan status HTTP", () => {
    expect(describeModerationError(new AdminFunctionExecutionError(401, "Unauthorized"))).toMatch(/Sesi admin berakhir/);
    expect(describeModerationError(new AdminFunctionExecutionError(403, "Akses Admin ditolak."))).toBe("Akses Admin ditolak.");
    expect(describeModerationError(new AdminFunctionExecutionError(409, "User is already active"))).toMatch(/^User is already active.*Segarkan/);
    expect(describeModerationError(new AdminFunctionExecutionError(0, "Tidak dapat terhubung"))).toBe("Tidak dapat terhubung");
    expect(describeModerationError(new Error("boom"))).toBe("boom");
    expect(describeModerationError("x")).toBe("Terjadi kesalahan. Coba lagi.");
  });
});
