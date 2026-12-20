"use client";

import { useCallback, useEffect, useState } from "react";
import { Eye, Loader2, RefreshCw, Search, ShieldBan, XCircle } from "lucide-react";

import { canLoadProtectedAdminData, useAdminAuth } from "@/components/admin/AdminAuthBoundary";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/admin/formatters";
import { AccountStatusBadge, KycStatusBadge } from "@/features/admin/moderation/components/ModerationBadges";
import { UserModerationDialog } from "@/features/admin/moderation/components/UserModerationDialog";
import { listModerationUsers, LIST_LIMIT } from "@/features/admin/moderation/services/moderation.service";
import type { ModerationUser, UserStatusFilter } from "@/features/admin/moderation/types";

const FILTERS: Array<{ value: UserStatusFilter; label: string }> = [
  { value: "all", label: "Semua" },
  { value: "active", label: "Aktif" },
  { value: "suspended", label: "Ditangguhkan" },
  { value: "terminated", label: "Dihentikan" },
];

export default function AdminUsersPage() {
  const { state, session } = useAdminAuth();
  const [users, setUsers] = useState<ModerationUser[]>([]);
  const [filter, setFilter] = useState<UserStatusFilter>("all");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!canLoadProtectedAdminData(state)) return;
    setIsLoading(true);
    try {
      setUsers(await listModerationUsers({ status: filter, search }));
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Gagal memuat daftar akun.");
    } finally {
      setIsLoading(false);
    }
  }, [filter, search, state]);

  useEffect(() => {
    void Promise.resolve().then(loadData);
  }, [loadData]);

  const selected = selectedId ? users.find((item) => item.id === selectedId) ?? null : null;

  return (
    <div className="space-y-6 pb-12">
      <div className="relative overflow-hidden rounded-3xl border border-slate-800 bg-gradient-to-br from-[#0c172b] via-[#111e38] to-[#182747] p-6 text-white shadow-xl shadow-slate-900/10">
        <div className="relative z-10 flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-xs font-extrabold text-orange-400">
              <ShieldBan className="h-3.5 w-3.5" aria-hidden="true" />
              Moderasi Akun
            </div>
            <h1 className="text-2xl font-black tracking-tight text-white sm:text-3xl">Akun &amp; KYC</h1>
            <p className="max-w-2xl text-xs leading-relaxed text-slate-300 sm:text-sm">
              Tangguhkan atau pulihkan akun dan verifikasi KYC. Setiap aksi tercatat di audit admin.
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

      <Card className="space-y-4 rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-xs">
        <form
          role="search"
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(searchInput);
          }}
        >
          <div className="flex-1">
            <Input
              id="user-search"
              type="search"
              label="Cari email atau User ID"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              maxLength={100}
              placeholder="nama@contoh.com atau UUID"
            />
          </div>
          <Button type="submit" className="h-11 rounded-xl bg-[#0c172b] px-5 text-xs font-extrabold text-white hover:bg-[#12213a]">
            <Search className="h-4 w-4" aria-hidden="true" />
            Cari
          </Button>
        </form>
        <div className="flex items-center gap-2 overflow-x-auto pb-1" role="group" aria-label="Filter status akun">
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
          <p className="text-xs font-bold">Memuat daftar akun...</p>
        </Card>
      ) : loadError ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-3 rounded-2xl border-red-200 bg-red-50 p-6 text-center text-red-700 shadow-xs" role="alert">
          <XCircle className="h-10 w-10 text-red-400" aria-hidden="true" />
          <p className="text-base font-extrabold">Daftar akun gagal dimuat</p>
          <p className="max-w-xl text-xs text-red-600">{loadError}</p>
          <Button variant="outline" onClick={() => void loadData()} className="mt-1 h-9 rounded-xl border-red-300 bg-white text-xs font-extrabold text-red-700 hover:bg-red-100">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Coba Lagi
          </Button>
        </Card>
      ) : users.length === 0 ? (
        <Card className="flex h-72 flex-col items-center justify-center gap-2 rounded-2xl border-stone-200/90 bg-[#fffdf8] p-6 text-center shadow-xs">
          <p className="text-base font-extrabold text-stone-700">Tidak ada akun ditemukan</p>
          <p className="text-xs text-stone-500">Ubah filter atau kata kunci pencarian.</p>
        </Card>
      ) : (
        <>
          <div className="hidden w-full overflow-hidden rounded-2xl border border-stone-200/90 bg-[#fffdf8] shadow-xs md:block">
            <Table className="w-full min-w-[820px]">
              <caption className="sr-only">Daftar akun pengguna</caption>
              <TableHeader className="border-b border-stone-200/80 bg-stone-50/90">
                <TableRow className="hover:bg-transparent">
                  {["Email", "Peran", "Status", "KYC", "Terdaftar"].map((head) => (
                    <TableHead key={head} scope="col" className="px-4 py-3.5 text-[11px] font-extrabold uppercase tracking-wider text-stone-500">
                      {head}
                    </TableHead>
                  ))}
                  <TableHead scope="col" className="px-4 py-3.5 text-right text-[11px] font-extrabold uppercase tracking-wider text-stone-500">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {users.map((user) => (
                  <TableRow key={user.id} className="border-b border-stone-100 hover:bg-orange-50/30">
                    <TableCell className="max-w-[260px] truncate px-4 py-3.5 text-xs font-bold text-stone-900" title={user.email}>{user.email}</TableCell>
                    <TableCell className="px-4 py-3.5 text-xs text-stone-700">{user.role}</TableCell>
                    <TableCell className="px-4 py-3.5"><AccountStatusBadge status={user.status} /></TableCell>
                    <TableCell className="px-4 py-3.5"><KycStatusBadge status={user.kycStatus} /></TableCell>
                    <TableCell className="whitespace-nowrap px-4 py-3.5 font-mono text-[11px] text-stone-500">{formatDateTime(user.createdAt)}</TableCell>
                    <TableCell className="px-4 py-3.5 text-right">
                      <Button size="sm" variant="outline" onClick={() => setSelectedId(user.id)} aria-label={`Kelola ${user.email}`} className="h-9 rounded-xl border-stone-200 px-3.5 text-xs font-extrabold">
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        Kelola
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="space-y-3 md:hidden">
            {users.map((user) => (
              <li key={user.id}>
                <Card className="space-y-3 rounded-2xl border-stone-200/90 bg-[#fffdf8] p-4 shadow-xs">
                  <p className="break-all text-sm font-extrabold text-stone-900">{user.email}</p>
                  <div className="flex flex-wrap gap-2">
                    <AccountStatusBadge status={user.status} />
                    <KycStatusBadge status={user.kycStatus} />
                  </div>
                  <Button variant="outline" onClick={() => setSelectedId(user.id)} aria-label={`Kelola ${user.email}`} className="h-11 w-full rounded-xl text-xs font-extrabold">
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    Kelola
                  </Button>
                </Card>
              </li>
            ))}
          </ul>
          {users.length >= LIST_LIMIT && (
            <p className="text-center text-xs font-bold text-stone-500">
              Menampilkan {LIST_LIMIT} akun terbaru. Persempit dengan filter atau pencarian.
            </p>
          )}
        </>
      )}

      {selected && (
        <UserModerationDialog
          user={selected}
          currentAdminId={session?.userId ?? null}
          onClose={() => setSelectedId(null)}
          onChanged={() => void loadData()}
        />
      )}
    </div>
  );
}
