import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSupabase, type FakeSupabase } from "@/test/fake-supabase";

let db: FakeSupabase;
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));

const refundRoute = await import("../orders/[orderId]/refund/route");
const queueRoute = await import("../stuck-escrow-queue/route");

const ADMIN_ID = "33333333-3333-3333-3333-333333333333";

function loginAsAdmin() {
  db.setAuthUser({ id: ADMIN_ID, app_metadata: { role: "admin" } });
  db.tables.users = [{ id: ADMIN_ID, role: "admin", status: "active" }];
}
function loginAsCreator() {
  db.setAuthUser({ id: "c1", app_metadata: {} });
  db.tables.users = [{ id: "c1", role: "creator", status: "active" }];
}
const post = (body?: unknown) =>
  new Request("http://admin.test/api/admin/orders/o1/refund", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
const refund = (body: unknown, orderId = "order-1") => refundRoute.POST(post(body), { params: Promise.resolve({ orderId }) });
const queue = () => queueRoute.GET(new Request("http://admin.test/api/admin/stuck-escrow-queue"));
const rpcError = (code: string, message: string, hint?: string) => {
  throw Object.assign(new Error(message), { code, hint });
};

beforeEach(() => {
  db = createFakeSupabase({ users: [] });
});

describe("POST /api/admin/orders/[orderId]/refund", () => {
  it("401 tanpa sesi, 403 bukan admin; RPC tidak dipanggil", async () => {
    expect((await refund({ reason: "x" })).status).toBe(401);
    loginAsCreator();
    expect((await refund({ reason: "x" })).status).toBe(403);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [{}, "Alasan refund wajib diisi."],
    [{ reason: "   " }, "Alasan refund wajib diisi."],
    [{ reason: 123 }, "Alasan refund wajib diisi."],
    [{ reason: "x".repeat(501) }, "Alasan refund maksimal 500 karakter."],
    ["{rusak", "Format permintaan tidak valid."],
  ])("body %j → 400 tanpa memanggil RPC", async (body, error) => {
    loginAsAdmin();
    const res = await refund(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("400 orderId kosong / kepanjangan", async () => {
    loginAsAdmin();
    expect((await refund({ reason: "x" }, "  ")).status).toBe(400);
    expect((await refund({ reason: "x" }, "o".repeat(256))).status).toBe(400);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("200: argumen RPC dari sesi admin (bukan body) + alasan di-trim", async () => {
    loginAsAdmin();
    let args: Record<string, unknown> = {};
    db.setRpc("admin_refund_escrow", (a) => {
      args = a;
      return { status: "refunded", orderId: "order-1", escrowId: "esc-1", amount: 80000, reason: "x" };
    });
    const res = await refund({ reason: "  Deliverable tidak sesuai brief  ", p_admin_id: "penyusup" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "refunded", orderId: "order-1", escrowId: "esc-1", amount: 80000 });
    expect(args).toEqual({ p_admin_id: ADMIN_ID, p_order_id: "order-1", p_reason: "Deliverable tidak sesuai brief" });
  });

  it("200 idempoten: already_refunded", async () => {
    loginAsAdmin();
    db.setRpc("admin_refund_escrow", () => ({ status: "already_refunded", orderId: "order-1", escrowId: "esc-1" }));
    const res = await refund({ reason: "ulang" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "already_refunded", orderId: "order-1", escrowId: "esc-1", amount: null });
  });

  it.each([
    ["22023", "Alasan refund wajib diisi.", undefined, 400],
    ["42501", "Akses Admin ditolak.", undefined, 403],
    ["P0002", "Order tidak ditemukan.", undefined, 404],
    ["P0001", "Escrow berstatus released, tidak bisa di-refund.", "escrow_not_held", 409],
    ["P0001", "Refund hanya untuk order yang deliverable terbarunya divalidasi invalid oleh Admin.", "latest_not_invalid", 409],
  ])("error RPC %s (%s) → %i", async (code, message, hint, status) => {
    loginAsAdmin();
    db.setRpc("admin_refund_escrow", () => rpcError(code, message, hint));
    const res = await refund({ reason: "x" });
    expect(res.status).toBe(status);
    const body = await res.json();
    expect(body).toMatchObject({ error: message });
    if (hint) expect(body.reason).toBe(hint);
    else expect(body).not.toHaveProperty("reason");
  });

  it("409 P0001 tanpa hint dikenal → tanpa reason", async () => {
    loginAsAdmin();
    db.setRpc("admin_refund_escrow", () => rpcError("P0001", "Hal lain", "hint_lain"));
    const res = await refund({ reason: "x" });
    expect(res.status).toBe(409);
    expect(await res.json()).not.toHaveProperty("reason");
  });

  it("error tak dikenal → 500 generik tanpa bocor detail", async () => {
    loginAsAdmin();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.setRpc("admin_refund_escrow", () => rpcError("XX000", "detail internal rahasia"));
    const res = await refund({ reason: "x" });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("rahasia");
  });

  it("500 bila respons RPC tidak dikenal", async () => {
    loginAsAdmin();
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.setRpc("admin_refund_escrow", () => ({ status: "aneh" }));
    expect((await refund({ reason: "x" })).status).toBe(500);
  });
});

describe("GET /api/admin/stuck-escrow-queue", () => {
  it("401 tanpa sesi, 403 bukan admin", async () => {
    expect((await queue()).status).toBe(401);
    loginAsCreator();
    expect((await queue()).status).toBe(403);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("200: memetakan baris RPC, nilai tak valid jadi default aman", async () => {
    loginAsAdmin();
    db.setRpc("admin_stuck_escrow_queue", () => [
      {
        orderId: "o1", escrowId: "e1", amount: 80000, umkmId: "u1", creatorId: "c1", orderStatus: "in_progress",
        deliverableId: "d1", deliverableVersion: 2, deliverableStatus: "approved",
        validationNotes: "Video tidak sesuai", validatedAt: "2026-12-01T00:00:00Z",
      },
      { orderId: "o2", escrowId: "e2", amount: "bukan-angka", validationNotes: null },
    ]);
    const res = await queue();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(2);
    expect(body.items[0]).toMatchObject({ orderId: "o1", amount: 80000, deliverableVersion: 2, validationNotes: "Video tidak sesuai" });
    expect(body.items[1]).toMatchObject({ orderId: "o2", amount: 0, validationNotes: null, validatedAt: null, umkmId: "" });
  });

  it("200 kosong bila RPC mengembalikan bukan array", async () => {
    loginAsAdmin();
    db.setRpc("admin_stuck_escrow_queue", () => null);
    expect(await (await queue()).json()).toEqual({ items: [], total: 0 });
  });

  it("error RPC → status sesuai pemetaan", async () => {
    loginAsAdmin();
    db.setRpc("admin_stuck_escrow_queue", () => rpcError("42501", "Akses Admin ditolak."));
    expect((await queue()).status).toBe(403);
  });
});
