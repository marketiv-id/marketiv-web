/** Escrow `held` yang deliverable terbarunya divalidasi `invalid` (kandidat refund, M-007). */
export interface StuckEscrow {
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

export interface StuckEscrowQueue {
  items: StuckEscrow[];
  total: number;
}

export interface RefundEscrowResult {
  status: "refunded" | "already_refunded";
  orderId: string;
  escrowId: string;
  amount: number | null;
}
