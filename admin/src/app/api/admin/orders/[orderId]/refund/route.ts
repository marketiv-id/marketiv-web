import { parseRefundEscrowBody, refundEscrow } from "@/server/admin/escrow-refund";
import { readJsonBody } from "@/server/body";
import { apiRoute } from "@/server/http";
import { requireAdmin } from "@/server/require-admin";

type Params = { params: Promise<{ orderId: string }> };

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/orders/[orderId]/refund — body `{ reason }` (wajib, maks 500).
 * → `{ status: refunded | already_refunded, orderId, escrowId, amount }`.
 * RPC `admin_refund_escrow` (0031): hanya bila validasi deliverable terbaru
 * `invalid`; refund penuh ke wallet UMKM; tidak bisa dibatalkan. 409 membawa
 * `reason` = `escrow_not_held` | `latest_not_invalid`.
 */
export function POST(request: Request, { params }: Params) {
  return apiRoute("admin.orders.refund", async () => {
    const { user, db } = await requireAdmin();
    const input = parseRefundEscrowBody(await readJsonBody(request));
    const { orderId } = await params;
    return refundEscrow(db, user.id, orderId, input);
  })(request);
}
