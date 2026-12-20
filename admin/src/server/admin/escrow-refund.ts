import "server-only";

import type { AdminSupabaseClient } from "@/lib/supabase/admin";

import { HttpError } from "../http";
import { throwIfRpcError } from "../rpc-error";

/**
 * M-007: refund escrow oleh Admin (opsi A, keputusan pemilik 2026-12-18).
 *
 * Aturan ada di RPC `admin_refund_escrow` (0031), satu transaksi dengan row
 * lock order → escrow (sama dengan `refund_escrow`/`release_escrow`):
 *   - hanya Admin aktif;
 *   - hanya bila escrow `held` DAN validasi Admin atas deliverable TERBARU = `invalid`;
 *   - alasan wajib (disimpan di `admin_actions` + dikirim ke kreator);
 *   - refund PENUH ke wallet UMKM, order `cancelled`, tidak bisa dibatalkan.
 * Panggilan ulang pada escrow yang sudah `refunded` idempoten (`already_refunded`).
 *
 * Antrean: RPC `admin_stuck_escrow_queue` (hanya service_role) → daftar escrow
 * `held` yang deliverable terbarunya `invalid`.
 */

export const REFUND_REASON_MAX = 500;

/** Kode `hint` RPC yang diteruskan ke klien sebagai `reason` (409). */
const REFUND_REJECT_HINTS = new Set(["escrow_not_held", "latest_not_invalid"]);

export interface RefundEscrowInput {
  reason: string;
}

export interface RefundEscrowResult {
  status: "refunded" | "already_refunded";
  orderId: string;
  escrowId: string;
  amount: number | null;
}

export interface StuckEscrowItem {
  orderId: string;
  escrowId: string;
  amount: number;
  umkmId: string;
  creatorId: string;
  orderStatus: string;
  deliverableId: string;
  deliverableVersion: number;
  deliverableStatus: string;
  validationNotes: string | null;
  validatedAt: string | null;
}

export function assertOrderId(orderId: string): string {
  const id = typeof orderId === "string" ? orderId.trim() : "";
  if (!id || id.length > 255) throw new HttpError(400, "orderId tidak valid.");
  return id;
}

export function parseRefundEscrowBody(body: unknown): RefundEscrowInput {
  const input = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) throw new HttpError(400, "Alasan refund wajib diisi.");
  if (reason.length > REFUND_REASON_MAX) {
    throw new HttpError(400, `Alasan refund maksimal ${REFUND_REASON_MAX} karakter.`);
  }
  return { reason };
}

type RpcError = { code?: string; message?: string; hint?: string | null };
type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: RpcError | null }>;

function rpcOf(db: AdminSupabaseClient): Rpc {
  return db.rpc.bind(db) as unknown as Rpc;
}

const record = (value: unknown): Record<string, unknown> =>
  (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

export async function refundEscrow(
  db: AdminSupabaseClient,
  adminId: string,
  orderId: string,
  input: RefundEscrowInput,
): Promise<RefundEscrowResult> {
  const id = assertOrderId(orderId);
  const { data, error } = await rpcOf(db)("admin_refund_escrow", {
    p_admin_id: adminId,
    p_order_id: id,
    p_reason: input.reason,
  });
  if (error?.code === "P0001" && error.hint && REFUND_REJECT_HINTS.has(error.hint)) {
    throw new HttpError(409, error.message || "Escrow tidak bisa di-refund.", "validation", error.hint);
  }
  throwIfRpcError(error);

  const row = record(data);
  if (row.status !== "refunded" && row.status !== "already_refunded") {
    throw new HttpError(500, "Respons refund escrow tidak valid.", "server");
  }
  return {
    status: row.status,
    orderId: typeof row.orderId === "string" ? row.orderId : id,
    escrowId: typeof row.escrowId === "string" ? row.escrowId : "",
    amount: typeof row.amount === "number" ? row.amount : null,
  };
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const nullableStr = (value: unknown): string | null => str(value) || null;
const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

export async function getStuckEscrowQueue(db: AdminSupabaseClient): Promise<{ items: StuckEscrowItem[]; total: number }> {
  const { data, error } = await rpcOf(db)("admin_stuck_escrow_queue");
  throwIfRpcError(error);
  const rows = Array.isArray(data) ? data : [];
  const items = rows.map((raw): StuckEscrowItem => {
    const row = record(raw);
    return {
      orderId: str(row.orderId),
      escrowId: str(row.escrowId),
      amount: num(row.amount),
      umkmId: str(row.umkmId),
      creatorId: str(row.creatorId),
      orderStatus: str(row.orderStatus),
      deliverableId: str(row.deliverableId),
      deliverableVersion: num(row.deliverableVersion),
      deliverableStatus: str(row.deliverableStatus),
      validationNotes: nullableStr(row.validationNotes),
      validatedAt: nullableStr(row.validatedAt),
    };
  });
  return { items, total: items.length };
}
