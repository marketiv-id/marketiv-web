import { parseRefundBody, refundStuckEscrow } from "@/server/admin/escrow-refund";
import { readJsonBody } from "@/server/body";
import { apiRoute } from "@/server/http";
import { requireAdmin } from "@/server/require-admin";

type Params = { params: Promise<{ orderId: string }> };

export const dynamic = "force-dynamic";

/** POST /api/admin/orders/[orderId]/refund-escrow — `{ reason }` → RPC `admin_refund_escrow` (M-007). */
export function POST(request: Request, { params }: Params) {
  return apiRoute("admin.orders.refund-escrow", async () => {
    const { user, db } = await requireAdmin();
    const input = parseRefundBody(await readJsonBody(request));
    const { orderId } = await params;
    return refundStuckEscrow(db, user.id, orderId, input);
  })(request);
}
