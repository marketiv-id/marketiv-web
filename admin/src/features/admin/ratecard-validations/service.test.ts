import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubFetch } from "@/test/fetch-mock";

const createExecution = vi.fn();
vi.mock("@/lib/admin/appwrite", () => ({ functions: { createExecution }, FUNCTION_IDS: {} }));

const { reviewRateCardDeliverable, getStuckEscrowQueue, refundStuckEscrow } = await import("./service");
let api: ReturnType<typeof stubFetch>;

describe("reviewRateCardDeliverable (route)", () => {
  beforeEach(() => {
    api = stubFetch();
    createExecution.mockReset();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("POST route dengan deliverableId di path; Appwrite tidak dipanggil", async () => {
    api.respond(200, { success: true, deliverableId: "d 1", decision: "invalid", reviewedAt: "2026-11-23T00:00:00Z" });
    await expect(reviewRateCardDeliverable("d 1", "invalid", "Buram")).resolves.toMatchObject({ decision: "invalid" });
    expect(api.calls).toEqual([{ url: "/api/admin/ratecard-deliverables/d%201/review", method: "POST" }]);
    expect(JSON.parse(String((api.fn.mock.calls[0][1] as RequestInit).body))).toEqual({ decision: "invalid", notes: "Buram" });
    expect(createExecution).not.toHaveBeenCalled();
  });

  it("409 diteruskan dengan pesan route", async () => {
    api.respond(409, { error: "Deliverable sudah memiliki keputusan final." });
    await expect(reviewRateCardDeliverable("d1", "valid", "")).rejects.toMatchObject({
      statusCode: 409,
      message: "Deliverable sudah memiliki keputusan final.",
    });
  });

  it("deliverableId kosong → 400 tanpa request", async () => {
    await expect(reviewRateCardDeliverable("", "valid", "")).rejects.toMatchObject({ statusCode: 400 });
    expect(api.calls).toHaveLength(0);
  });
});

describe("escrow tertahan (M-007)", () => {
  beforeEach(() => {
    api = stubFetch();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("GET antrean → items", async () => {
    api.respond(200, { items: [{ orderId: "o1", amount: 70000 }], total: 1 });
    await expect(getStuckEscrowQueue()).resolves.toEqual([{ orderId: "o1", amount: 70000 }]);
    expect(api.calls).toEqual([{ url: "/api/admin/escrow-refund-queue", method: "GET" }]);
  });

  it("POST refund dengan orderId di path dan alasan di body", async () => {
    api.respond(200, { status: "refunded", orderId: "o1", escrowId: "e1", amount: 70000 });
    await expect(refundStuckEscrow("o1", "Tidak sesuai")).resolves.toMatchObject({ status: "refunded" });
    expect(api.calls).toEqual([{ url: "/api/admin/orders/o1/refund-escrow", method: "POST" }]);
    expect(JSON.parse(String((api.fn.mock.calls[0][1] as RequestInit).body))).toEqual({ reason: "Tidak sesuai" });
  });
});
