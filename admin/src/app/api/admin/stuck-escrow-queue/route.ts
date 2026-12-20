import { getStuckEscrowQueue } from "@/server/admin/escrow-refund";
import { apiRoute } from "@/server/http";
import { requireAdmin } from "@/server/require-admin";

/** GET /api/admin/stuck-escrow-queue — escrow `held` dengan deliverable terbaru `invalid` (RPC 0031). */
export const dynamic = "force-dynamic";

export const GET = apiRoute("admin.stuck-escrow-queue", async () => {
  const { db } = await requireAdmin();
  return getStuckEscrowQueue(db);
});
