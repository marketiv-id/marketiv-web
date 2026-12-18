"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Undo2, Vault, XCircle } from "lucide-react";

import { canLoadProtectedAdminData, useAdminAuth } from "@/components/admin/AdminAuthBoundary";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { RefundEscrowDialog } from "@/features/admin/escrow/components/RefundEscrowDialog";
import { listStuckEscrows } from "@/features/admin/escrow/services/escrow.service";
import type { StuckEscrow } from "@/features/admin/escrow/types";
import { describeEscrowError } from "@/features/admin/escrow/utils";
import { formatDateTime, formatRupiah } from "@/lib/admin/formatters";

export default function AdminEscrowPage() {
  const { state } = useAdminAuth();
  const [items, setItems] = useState<StuckEscrow[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!canLoadProtectedAdminData(state)) return;
    setIsLoading(true);
    try {
      const queue = await listStuckEscrows();
      setItems(queue.items);
      setLoadError(null);
    } catch (error) {
      setLoadError(describeEscrowError(error));
    } finally {
      setIsLoading(false);
    }
  }, [state]);

  useEffect(() => {
    void Promise.resolve().then(loadData);
  }, [loadData]);

  const selected = selectedOrderId ? items.find((item) => item.orderId === selectedOrderId) ?? null : null;

  return (
    <div className="space-y-6 pb-12">
      <div className="relative overflow-hidden rounded-3xl border border-slate-800 bg-gradient-to-br from-[#0c172b] via-[#111e38] to-[#182747] p-6 text-white shadow-xl shadow-slate-900/10">
        <div className="relative z-10 flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-xs font-extrabold text-orange-400">
              <Vault className="h-3.5 w-3.5" aria-hidden="true" />
              Escrow Macet
            </div>
            <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">Refund Escrow</h1>
            <p className="max-w-2xl text-xs leading-relaxed text-slate-300 sm:text-sm">
              Order dengan escrow tertahan karena deliverable terbaru divalidasi invalid. Refund mengembalikan dana penuh ke
              wallet UMKM dan tidak bisa dibatalkan. Setiap refund tercatat di audit admin.
            </p>
          </div>
          <Button
            onClick={() => void loadData()}
            disabled={isLoading}
            className="h-11 self-start rounded-2xl border border-white/15 bg-white/10 px-5 text-xs font-extrabold text-white hover:bg-white/20 md:self-auto"
          >
            <RefreshCw className={`h-4 w-4 text-orange-400 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
            Segarkan Data
          </Button>
        </div>
      </div>

      {isLoading ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-3 rounded-2xl border-stone-200/90 bg-[#fffdf8] text-stone-500 shadow-xs" role="status" aria-live="polite">
          <Loader2 className="h-8 w-8 animate-spin text-orange-500" aria-hidden="true" />
          <p className="text-xs font-bold">Memuat antrean escrow...</p>
        </Card>
      ) : loadError ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-3 rounded-2xl border-red-200 bg-red-50 p-6 text-center text-red-700 shadow-xs" role="alert">
          <XCircle className="h-10 w-10 text-red-400" aria-hidden="true" />
          <p className="text-base font-extrabold">Antrean escrow gagal dimuat</p>
          <p className="max-w-xl text-xs text-red-600">{loadError}</p>
          <Button variant="outline" onClick={() => void loadData()} className="mt-1 h-9 rounded-xl border-red-300 bg-white text-xs font-extrabold text-red-700 hover:bg-red-100">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Coba Lagi
          </Button>
        </Card>
      ) : items.length === 0 ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-2 rounded-2xl border-stone-200/90 bg-[#fffdf8] p-6 text-center shadow-xs">
          <Vault className="h-10 w-10 text-stone-300" aria-hidden="true" />
          <p className="text-base font-extrabold text-stone-700">Tidak ada escrow macet</p>
          <p className="text-xs text-stone-500">Semua escrow dengan deliverable invalid sudah diselesaikan.</p>
        </Card>
      ) : (
        <>
          <div className="hidden w-full overflow-hidden rounded-2xl border border-stone-200/90 bg-[#fffdf8] shadow-xs md:block">
            <Table className="w-full min-w-[860px]">
              <caption className="sr-only">Daftar escrow macet kandidat refund</caption>
              <TableHeader className="border-b border-stone-200/80 bg-stone-50/90">
                <TableRow className="hover:bg-transparent">
                  {["Order", "Jumlah", "Deliverable", "Catatan validasi", "Divalidasi"].map((head) => (
                    <TableHead key={head} scope="col" className="px-4 py-3.5 text-[11px] font-extrabold uppercase tracking-wider text-stone-500">
                      {head}
                    </TableHead>
                  ))}
                  <TableHead scope="col" className="px-4 py-3.5 text-right text-[11px] font-extrabold uppercase tracking-wider text-stone-500">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.escrowId} className="border-b border-stone-100 hover:bg-orange-50/30">
                    <TableCell className="max-w-[200px] truncate px-4 py-3.5 font-mono text-xs font-bold text-stone-900" title={item.orderId}>{item.orderId}</TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-3.5 text-xs font-extrabold text-stone-900">{formatRupiah(item.amount)}</TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-3.5 text-xs text-stone-700">Versi {item.deliverableVersion} ({item.deliverableStatus})</TableCell>
                    <TableCell className="max-w-[260px] truncate px-4 py-3.5 text-xs text-stone-700" title={item.validationNotes ?? undefined}>{item.validationNotes ?? "-"}</TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-stone-500">{item.validatedAt ? formatDateTime(item.validatedAt) : "-"}</TableCell>
                    <TableCell className="px-4 py-3.5 text-right">
                      <Button size="sm" variant="outline" onClick={() => setSelectedOrderId(item.orderId)} aria-label={`Refund order ${item.orderId}`} className="h-9 rounded-xl border-red-200 px-3.5 text-xs font-extrabold text-red-700 hover:bg-red-50">
                        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Refund
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="space-y-3 md:hidden">
            {items.map((item) => (
              <li key={item.escrowId}>
                <Card className="space-y-3 rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-xs">
                  <p className="break-all font-mono text-sm font-extrabold text-stone-900">{item.orderId}</p>
                  <p className="text-sm font-extrabold text-stone-900">{formatRupiah(item.amount)}</p>
                  <p className="text-xs text-stone-600">Deliverable versi {item.deliverableVersion} ({item.deliverableStatus})</p>
                  {item.validationNotes && <p className="whitespace-pre-wrap break-words text-xs text-stone-700">{item.validationNotes}</p>}
                  <Button variant="outline" onClick={() => setSelectedOrderId(item.orderId)} aria-label={`Refund order ${item.orderId}`} className="h-11 w-full rounded-xl border-red-200 text-xs font-extrabold text-red-700 hover:bg-red-50">
                    <Undo2 className="h-4 w-4" aria-hidden="true" />
                    Refund
                  </Button>
                </Card>
              </li>
            ))}
          </ul>
        </>
      )}

      {selected && (
        <RefundEscrowDialog
          escrow={selected}
          onClose={() => setSelectedOrderId(null)}
          onChanged={() => void loadData()}
        />
      )}
    </div>
  );
}
