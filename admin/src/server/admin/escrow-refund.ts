import "server-only";

import type { AdminSupabaseClient } from "@/lib/supabase/admin";

import { HttpError } from "../http";
import { throwIfRpcError } from "../rpc-error";

/**
 * Refund escrow yang tertahan setelah validasi `invalid` (kartu M-007, RPC 0031).
 * Aturan (admin aktif, deliverable terbaru invalid, alasan wajib) dan audit
 * `admin_actions` ada di RPC, satu transaksi dengan `refund_escrow`.
 */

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
  validatedAt: string;
}

type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;

async function call<T>(db: AdminSupabaseClient, fn: string, args?: Record<string, unknown>): Promise<T> {
  const rpc = db.rpc.bind(db) as unknown as Rpc;
  const { data, error } = await rpc(fn, args);
  throwIfRpcError(error);
  return data as T;
}

export async function getStuckEscrowQueue(db: AdminSupabaseClient): Promise<{ items: StuckEscrowItem[]; total: number }> {
  const items = (await call<StuckEscrowItem[] | null>(db, "admin_stuck_escrow_queue")) ?? [];
  return { items, total: items.length };
}

export function parseRefundBody(body: unknown): { reason: string } {
  const raw = body && typeof body === "object" ? (body as Record<string, unknown>).reason : undefined;
  const reason = typeof raw === "string" ? raw.trim().slice(0, 500) : "";
  if (!reason) throw new HttpError(400, "Alasan refund wajib diisi.");
  return { reason };
}

export function refundStuckEscrow(db: AdminSupabaseClient, adminId: string, orderId: string, input: { reason: string }) {
  if (!orderId?.trim()) throw new HttpError(400, "Order wajib diisi.");
  return call<{ status: "refunded" | "already_refunded"; orderId: string; escrowId: string; amount?: number }>(
    db,
    "admin_refund_escrow",
    { p_admin_id: adminId, p_order_id: orderId, p_reason: input.reason },
  );
}
