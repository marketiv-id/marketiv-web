import { getStuckEscrowQueue } from "@/server/admin/escrow-refund";
import { apiRoute } from "@/server/http";
import { requireAdmin } from "@/server/require-admin";

/** GET /api/admin/escrow-refund-queue — escrow held dengan deliverable terbaru invalid (M-007). */
export const dynamic = "force-dynamic";

export const GET = apiRoute("admin.escrow-refund-queue", async () => {
  const { db } = await requireAdmin();
  return getStuckEscrowQueue(db);
});
