import { callAdminApi } from "@/lib/api/call-api";

import type { RefundEscrowResult, StuckEscrow, StuckEscrowQueue } from "../types";
import { validateRefundReason } from "../utils";

/**
 * Refund escrow macet (M-007). Baca dan tulis lewat Route Handler admin
 * (RPC 0031 hanya `service_role`, jadi browser tidak bisa memanggilnya langsung):
 *   GET  /api/admin/stuck-escrow-queue
 *   POST /api/admin/orders/:orderId/refund
 */

export async function listStuckEscrows(): Promise<StuckEscrowQueue> {
  return callAdminApi("getStuckEscrowQueue", {}, isStuckEscrowQueue, "Gagal memuat antrean escrow.");
}

export async function refundEscrow(orderIdRaw: string, reasonRaw: string): Promise<RefundEscrowResult> {
  const orderId = orderIdRaw.trim();
  if (!orderId) throw new Error("Order tidak valid.");
  const invalid = validateRefundReason(reasonRaw);
  if (invalid) throw new Error(invalid);
  return callAdminApi(
    "refundEscrow",
    { orderId, reason: reasonRaw.trim() },
    isRefundResponse,
    "Gagal me-refund escrow.",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isStuckEscrow(value: unknown): value is StuckEscrow {
  if (!isRecord(value)) return false;
  return typeof value.orderId === "string"
    && typeof value.escrowId === "string"
    && typeof value.amount === "number"
    && Number.isFinite(value.amount)
    && typeof value.umkmId === "string"
    && typeof value.creatorId === "string"
    && typeof value.orderStatus === "string"
    && typeof value.deliverableId === "string"
    && typeof value.deliverableVersion === "number"
    && typeof value.deliverableStatus === "string"
    && isNullableString(value.validationNotes)
    && isNullableString(value.validatedAt);
}

function isStuckEscrowQueue(value: unknown): value is StuckEscrowQueue {
  return isRecord(value)
    && Array.isArray(value.items)
    && value.items.every(isStuckEscrow)
    && typeof value.total === "number";
}

function isRefundResponse(value: unknown): value is RefundEscrowResult {
  return isRecord(value)
    && (value.status === "refunded" || value.status === "already_refunded")
    && typeof value.orderId === "string"
    && typeof value.escrowId === "string"
    && (value.amount === null || typeof value.amount === "number");
}
