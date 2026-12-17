"use client";

import { useCallback, useEffect, useState } from "react";

import { canLoadProtectedAdminData, useAdminAuth } from "@/components/admin/AdminAuthBoundary";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatDateTime, formatRupiah } from "@/lib/admin/formatters";

import { getStuckEscrowQueue, refundStuckEscrow, type StuckEscrowItem } from "./service";

/**
 * Escrow `held` yang deliverable terbarunya divalidasi invalid (M-007). Tanpa
 * refund, dana UMKM tertahan selamanya karena release butuh validasi `valid`.
 */
export function StuckEscrowSection() {
  const { state } = useAdminAuth();
  const [items, setItems] = useState<StuckEscrowItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!canLoadProtectedAdminData(state)) return;
    setLoading(true);
    try {
      setItems(await getStuckEscrowQueue());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal memuat escrow tertahan.");
    } finally {
      setLoading(false);
    }
  }, [state]);

  useEffect(() => {
    void Promise.resolve().then(load);
  }, [load]);

  const refund = async (item: StuckEscrowItem) => {
    const reason = (reasons[item.orderId] || "").trim();
    if (!reason) {
      setError("Alasan refund wajib diisi.");
      return;
    }
    const ok = window.confirm(
      `Kembalikan ${formatRupiah(item.amount)} ke wallet UMKM dan batalkan order ${item.orderId}? Tindakan ini tidak bisa dibatalkan.`,
    );
    if (!ok) return;
    setBusy(item.orderId);
    try {
      await refundStuckEscrow(item.orderId, reason);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refund gagal.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-black">Escrow tertahan</h2>
          <p className="text-sm text-muted-foreground">
            Deliverable terbaru sudah divalidasi invalid, tapi dana masih ditahan. Refund mengembalikan dana utuh ke UMKM
            dan membatalkan order.
          </p>
        </div>
        <Button variant="outline" onClick={load} disabled={loading}>
          Segarkan
        </Button>
      </div>
      {error && <Card className="border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</Card>}
      {loading ? (
        <Card className="p-6 text-sm">Memuat escrow tertahan...</Card>
      ) : items.length === 0 ? (
        <Card className="p-6 text-sm">Tidak ada escrow tertahan.</Card>
      ) : (
        items.map((item) => (
          <Card key={item.orderId} className="space-y-3 p-5">
            <div>
              <p className="font-bold">
                Order {item.orderId} · {formatRupiah(item.amount)}
              </p>
              <p className="text-xs text-muted-foreground">
                Deliverable versi {item.deliverableVersion} ({item.deliverableStatus}) · divalidasi invalid{" "}
                {formatDateTime(item.validatedAt)} · status order {item.orderStatus}
              </p>
            </div>
            {item.validationNotes && <p className="text-sm">Catatan validasi: {item.validationNotes}</p>}
            <textarea
              value={reasons[item.orderId] || ""}
              onChange={(e) => setReasons({ ...reasons, [item.orderId]: e.target.value })}
              placeholder="Alasan refund (wajib, tercatat di audit admin)"
              className="min-h-20 w-full rounded border p-2 text-sm"
              maxLength={500}
            />
            <Button variant="destructive" disabled={busy === item.orderId} onClick={() => refund(item)}>
              Refund ke UMKM
            </Button>
          </Card>
        ))
      )}
    </section>
  );
}
