"use client";

import { useCallback, useEffect, useState } from "react";
import { Eye, Gavel, Loader2, RefreshCw, XCircle } from "lucide-react";

import { canLoadProtectedAdminData, useAdminAuth } from "@/components/admin/AdminAuthBoundary";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/admin/formatters";
import { AppealReviewDialog } from "@/features/admin/moderation/components/AppealReviewDialog";
import { AccountStatusBadge, AppealStatusBadge } from "@/features/admin/moderation/components/ModerationBadges";
import { listModerationAppeals, LIST_LIMIT } from "@/features/admin/moderation/services/moderation.service";
import type { AppealFilter, ModerationAppeal } from "@/features/admin/moderation/types";
import { isAppealOverdue, isOpenAppeal } from "@/features/admin/moderation/utils";

const FILTERS: Array<{ value: AppealFilter; label: string }> = [
  { value: "open", label: "Perlu ditinjau" },
  { value: "approved", label: "Disetujui" },
  { value: "rejected", label: "Ditolak" },
  { value: "all", label: "Semua" },
];

export default function AdminAppealsPage() {
  const { state } = useAdminAuth();
  const [appeals, setAppeals] = useState<ModerationAppeal[]>([]);
  const [filter, setFilter] = useState<AppealFilter>("open");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!canLoadProtectedAdminData(state)) return;
    setIsLoading(true);
    try {
      setAppeals(await listModerationAppeals(filter));
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Gagal memuat daftar banding.");
    } finally {
      setIsLoading(false);
    }
  }, [filter, state]);

  useEffect(() => {
    void Promise.resolve().then(loadData);
  }, [loadData]);

  const selected = selectedId ? appeals.find((item) => item.id === selectedId) ?? null : null;

  return (
    <div className="space-y-6 pb-12">
      <div className="relative overflow-hidden rounded-3xl border border-slate-800 bg-gradient-to-br from-[#0c172b] via-[#111e38] to-[#182747] p-6 text-white shadow-xl shadow-slate-900/10">
        <div className="relative z-10 flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-xs font-extrabold text-orange-400">
              <Gavel className="h-3.5 w-3.5" aria-hidden="true" />
              Banding Akun
            </div>
            <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">Review Banding</h1>
            <p className="max-w-2xl text-xs leading-relaxed text-slate-300 sm:text-sm">
              Putuskan banding atas penangguhan akun. Persetujuan memulihkan akun; target keputusan 7 hari sejak diajukan.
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

      <Card className="rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-xs">
        <div className="flex items-center gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter status banding">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={filter === item.value}
              onClick={() => setFilter(item.value)}
              className={`min-h-11 shrink-0 whitespace-nowrap rounded-xl px-4 py-2 text-xs font-extrabold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2 ${
                filter === item.value ? "bg-[#0c172b] text-white shadow-md shadow-[#0c172b]/15" : "bg-stone-100/80 text-stone-700 hover:bg-stone-200/70"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </Card>

      {isLoading ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-3 rounded-2xl border-stone-200/90 bg-[#fffdf8] text-stone-500 shadow-xs" role="status" aria-live="polite">
          <Loader2 className="h-8 w-8 animate-spin text-orange-500" aria-hidden="true" />
          <p className="text-xs font-bold">Memuat daftar banding...</p>
        </Card>
      ) : loadError ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-3 rounded-2xl border-red-200 bg-red-50 p-6 text-center text-red-700 shadow-xs" role="alert">
          <XCircle className="h-10 w-10 text-red-400" aria-hidden="true" />
          <p className="text-base font-extrabold">Daftar banding gagal dimuat</p>
          <p className="max-w-xl text-xs text-red-600">{loadError}</p>
          <Button variant="outline" onClick={() => void loadData()} className="mt-1 h-9 rounded-xl border-red-300 bg-white text-xs font-extrabold text-red-700 hover:bg-red-100">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Coba Lagi
          </Button>
        </Card>
      ) : appeals.length === 0 ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-2 rounded-2xl border-stone-200/90 bg-[#fffdf8] p-6 text-center shadow-xs">
          <Gavel className="h-10 w-10 text-stone-300" aria-hidden="true" />
          <p className="text-base font-extrabold text-stone-700">Tidak ada banding</p>
          <p className="text-xs text-stone-500">Belum ada banding pada filter ini.</p>
        </Card>
      ) : (
        <>
          <div className="hidden w-full overflow-hidden rounded-2xl border border-stone-200/90 bg-[#fffdf8] shadow-xs md:block">
            <Table className="w-full min-w-[860px]">
              <caption className="sr-only">Daftar banding akun</caption>
              <TableHeader className="border-b border-stone-200/80 bg-stone-50/90">
                <TableRow className="hover:bg-transparent">
                  {["Akun", "Status akun", "Diajukan", "Target SLA", "Status banding"].map((head) => (
                    <TableHead key={head} scope="col" className="px-4 py-3.5 text-[11px] font-extrabold uppercase tracking-wider text-stone-500">
                      {head}
                    </TableHead>
                  ))}
                  <TableHead scope="col" className="px-4 py-3.5 text-right text-[11px] font-extrabold uppercase tracking-wider text-stone-500">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {appeals.map((appeal) => (
                  <TableRow key={appeal.id} className="border-b border-stone-100 hover:bg-orange-50/30">
                    <TableCell className="max-w-[240px] truncate px-4 py-3.5 text-xs font-bold text-stone-900" title={appeal.userEmail ?? appeal.userId}>
                      {appeal.userEmail ?? appeal.userId}
                    </TableCell>
                    <TableCell className="px-4 py-3.5">{appeal.userStatus ? <AccountStatusBadge status={appeal.userStatus} /> : "-"}</TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-stone-500">{formatDateTime(appeal.createdAt)}</TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-stone-500">
                      {formatDateTime(appeal.slaDecidedAt)}
                      {isOpenAppeal(appeal.status) && isAppealOverdue(appeal.slaDecidedAt) && (
                        <span className="ml-1 font-sans font-extrabold text-red-600">(lewat)</span>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-3.5"><AppealStatusBadge status={appeal.status} /></TableCell>
                    <TableCell className="px-4 py-3.5 text-right">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setSelectedId(appeal.id)}
                        aria-label={`Tinjau banding ${appeal.userEmail ?? appeal.userId}`}
                        className="h-9 rounded-xl border-stone-200 px-3.5 text-xs font-extrabold"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        {isOpenAppeal(appeal.status) ? "Tinjau" : "Detail"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="space-y-3 md:hidden">
            {appeals.map((appeal) => (
              <li key={appeal.id}>
                <Card className="space-y-3 rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-xs">
                  <p className="break-all text-sm font-extrabold text-stone-900">{appeal.userEmail ?? appeal.userId}</p>
                  <div className="flex flex-wrap gap-2">
                    <AppealStatusBadge status={appeal.status} />
                    {appeal.userStatus && <AccountStatusBadge status={appeal.userStatus} />}
                  </div>
                  <p className="text-[11px] text-stone-500">Diajukan {formatDateTime(appeal.createdAt)}</p>
                  <Button variant="outline" onClick={() => setSelectedId(appeal.id)} className="h-11 w-full rounded-xl text-xs font-extrabold">
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    {isOpenAppeal(appeal.status) ? "Tinjau" : "Detail"}
                  </Button>
                </Card>
              </li>
            ))}
          </ul>
          {appeals.length >= LIST_LIMIT && (
            <p className="text-center text-xs font-bold text-stone-500">Menampilkan {LIST_LIMIT} banding pertama pada filter ini.</p>
          )}
        </>
      )}

      {selected && <AppealReviewDialog appeal={selected} onClose={() => setSelectedId(null)} onChanged={() => void loadData()} />}
    </div>
  );
}
