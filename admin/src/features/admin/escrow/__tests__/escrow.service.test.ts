import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AdminFunctionExecutionError } from "@/lib/api/errors";
import { stubFetch } from "@/test/fetch-mock";

import { listStuckEscrows, refundEscrow } from "../services/escrow.service";
import { describeEscrowError, REFUND_REASON_MAX, validateRefundReason } from "../utils";

const item = {
  orderId: "o1", escrowId: "e1", amount: 80000, umkmId: "u1", creatorId: "c1", orderStatus: "in_progress",
  deliverableId: "d1", deliverableVersion: 1, deliverableStatus: "approved",
  validationNotes: null, validatedAt: "2026-12-01T00:00:00Z",
};

let api: ReturnType<typeof stubFetch>;
beforeEach(() => {
  api = stubFetch();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("listStuckEscrows", () => {
  it("GET antrean dan memvalidasi bentuk", async () => {
    api.respond(200, { items: [item], total: 1 });
    expect(await listStuckEscrows()).toEqual({ items: [item], total: 1 });
    expect(api.calls[0]).toEqual({ url: "/api/admin/stuck-escrow-queue", method: "GET" });
  });

  it("respons tidak valid → 502", async () => {
    api.respond(200, { items: [{ orderId: "o1" }], total: 1 });
    await expect(listStuckEscrows()).rejects.toMatchObject({ statusCode: 502 });
  });

  it("403 meneruskan pesan route", async () => {
    api.respond(403, { error: "Akses Admin ditolak.", code: "forbidden" });
    await expect(listStuckEscrows()).rejects.toMatchObject({ statusCode: 403, message: "Akses Admin ditolak." });
  });
});

describe("refundEscrow", () => {
  it("POST ke path order dengan alasan ter-trim; orderId tidak ikut body", async () => {
    api.respond(200, { status: "refunded", orderId: "o 1/x", escrowId: "e1", amount: 80000 });
    const result = await refundEscrow(" o 1/x ", "  Tidak sesuai  ");
    expect(result.status).toBe("refunded");
    expect(api.calls[0]).toEqual({ url: "/api/admin/orders/o%201%2Fx/refund", method: "POST" });
    expect(api.bodies[0]).toEqual({ reason: "Tidak sesuai" });
  });

  it("menolak alasan kosong / kepanjangan / order kosong tanpa fetch", async () => {
    await expect(refundEscrow("o1", "   ")).rejects.toThrow("Alasan refund wajib diisi.");
    await expect(refundEscrow("o1", "x".repeat(REFUND_REASON_MAX + 1))).rejects.toThrow("maksimal 500");
    await expect(refundEscrow("  ", "x")).rejects.toThrow("Order tidak valid.");
    expect(api.fn).not.toHaveBeenCalled();
  });

  it("409 → AdminFunctionExecutionError dengan pesan route", async () => {
    api.respond(409, { error: "Refund hanya untuk order yang deliverable terbarunya divalidasi invalid oleh Admin.", code: "validation", reason: "latest_not_invalid" });
    await expect(refundEscrow("o1", "x")).rejects.toMatchObject({ statusCode: 409 });
  });

  it("respons tidak valid → 502", async () => {
    api.respond(200, { status: "aneh" });
    await expect(refundEscrow("o1", "x")).rejects.toMatchObject({ statusCode: 502 });
  });

  it("error jaringan → status 0", async () => {
    api.networkError();
    await expect(refundEscrow("o1", "x")).rejects.toMatchObject({ statusCode: 0 });
  });
});

describe("utils", () => {
  it("validateRefundReason", () => {
    expect(validateRefundReason("")).toBe("Alasan refund wajib diisi.");
    expect(validateRefundReason("  ")).toBe("Alasan refund wajib diisi.");
    expect(validateRefundReason("x".repeat(501))).toContain("maksimal 500");
    expect(validateRefundReason("x".repeat(500))).toBeNull();
    expect(validateRefundReason("  ok  ")).toBeNull();
  });

  it("describeEscrowError menerjemahkan status", () => {
    expect(describeEscrowError(new AdminFunctionExecutionError(401, "x"))).toContain("Sesi admin berakhir");
    expect(describeEscrowError(new AdminFunctionExecutionError(403, ""))).toBe("Akses ditolak.");
    expect(describeEscrowError(new AdminFunctionExecutionError(409, "Sudah berubah."))).toContain("Segarkan antrean");
    expect(describeEscrowError(new AdminFunctionExecutionError(500, "Gagal"))).toBe("Gagal");
    expect(describeEscrowError(new Error("boom"))).toBe("boom");
    expect(describeEscrowError("aneh")).toBe("Terjadi kesalahan. Coba lagi.");
  });
});
