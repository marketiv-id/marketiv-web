/**
 * Logika reset-target: kosongkan DATA target (local/staging) untuk gladi 2, TANPA menyentuh skema, migration,
 * bucket, policy, cron, publication, fungsi, view.
 *
 * Urutan (aman terhadap FK RESTRICT; diperiksa terhadap supabase/migrations):
 *   1. catatan/audit tanpa anak: admin_actions, payment_events, migration_rejects
 *   2. anak order: ratecard_deliverable_validations, revisions, deliverables
 *   3. uang: transactions, withdrawals, payments (RESTRICT ke orders/campaigns), escrows (RESTRICT ke orders), wallets
 *   4. orders (RESTRICT ke offers/users), lalu chat: messages, offers, conversations
 *   5. campaign: fraud_checks, campaign_submissions (RESTRICT), campaign_claims, campaign_assets, campaign_briefs, campaigns (RESTRICT ke users)
 *   6. rate_card_packages, rate_cards
 *   7. data user: user_files, user_storage_usage, profil, appeals, notifications, ai_requests, otp_rate_limits
 *   8. legacy_user_map, public.users, lalu auth.users (cascade; tabel anak sudah kosong)
 * Verifikasi akhir: semua tabel public 0 baris dan auth.users 0, kalau tidak exit 1.
 *
 * Storage: objek dihapus HANYA lewat Storage API (supabase-js remove per bucket). DELETE langsung di storage.objects
 * diblokir di Supabase asli; untuk target LOCAL lewat pg diperbolehkan (shim harness). Bucket tidak dihapus.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

/** Urutan hapus tabel public (anak → induk). Harus memuat SEMUA tabel public (diverifikasi saat jalan). */
export const RESET_ORDER: readonly string[] = [
  "admin_actions",
  "payment_events",
  "migration_rejects",
  "ratecard_deliverable_validations",
  "revisions",
  "deliverables",
  "transactions",
  "withdrawals",
  "payments",
  "escrows",
  "wallets",
  "orders",
  "messages",
  "offers",
  "conversations",
  "fraud_checks",
  "campaign_submissions",
  "campaign_claims",
  "campaign_assets",
  "campaign_briefs",
  "campaigns",
  "rate_card_packages",
  "rate_cards",
  "user_files",
  "user_storage_usage",
  "creator_portfolios",
  "creator_social_accounts",
  "creator_profiles",
  "umkm_profiles",
  "appeals",
  "notifications",
  "ai_requests",
  "otp_rate_limits",
  "legacy_user_map",
  "users",
];

const q = (ident: string): string => `"${ident.replaceAll('"', '""')}"`;

/** Kolom untuk filter delete massal lewat REST (PostgREST menolak DELETE tanpa filter). */
const PK: Record<string, string> = { legacy_user_map: "legacy_user_id" };

export interface StorageApi {
  listBuckets(): Promise<string[]>;
  /** Isi satu "folder" (prefix); entri tanpa id = folder. */
  list(bucket: string, prefix: string, limit: number, offset: number): Promise<{ name: string; isFolder: boolean }[]>;
  remove(bucket: string, paths: string[]): Promise<void>;
}

/** Adapter supabase-js → StorageApi. */
export function storageApiFromClient(admin: SupabaseClient): StorageApi {
  return {
    async listBuckets() {
      const { data, error } = await admin.storage.listBuckets();
      if (error) throw new Error("listBuckets gagal");
      return (data ?? []).map((b) => b.id);
    },
    async list(bucket, prefix, limit, offset) {
      const { data, error } = await admin.storage.from(bucket).list(prefix, { limit, offset });
      if (error) throw new Error("list storage gagal");
      return (data ?? []).map((o) => ({ name: o.name, isFolder: o.id === null }));
    },
    async remove(bucket, paths) {
      const { error } = await admin.storage.from(bucket).remove(paths);
      if (error) throw new Error("remove storage gagal");
    },
  };
}

/** Hapus semua objek satu bucket lewat Storage API (rekursif per folder, halaman 100). Mengembalikan jumlah objek. */
export async function wipeBucket(api: StorageApi, bucket: string): Promise<number> {
  let removed = 0;
  const walk = async (prefix: string): Promise<void> => {
    const doneFolders = new Set<string>();
    for (;;) {
      // Selalu ambil halaman pertama: objek yang sudah dihapus menggeser sisanya (hindari offset yang melompat).
      const page = await api.list(bucket, prefix, 100, 0);
      if (page.length === 0) return;
      const files = page.filter((e) => !e.isFolder).map((e) => (prefix ? `${prefix}/${e.name}` : e.name));
      const folders = page.filter((e) => e.isFolder && !doneFolders.has(e.name)).map((e) => e.name);
      for (const f of folders) {
        await walk(prefix ? `${prefix}/${f}` : f);
        doneFolders.add(f);
      }
      if (files.length > 0) {
        await api.remove(bucket, files);
        removed += files.length;
      } else if (folders.length === 0) {
        return; // hanya folder yang sudah dikosongkan (folder kosong hilang sendiri di Storage)
      }
    }
  };
  await walk("");
  return removed;
}

export interface ResetCounts {
  tables: Record<string, number>;
  authUsers: number;
  storageObjects: number | null;
}

export interface ResetResult {
  before: ResetCounts;
  after: ResetCounts;
  storageRemoved: number;
  path: "pg" | "rest";
  ok: boolean;
}

export interface ResetDeps {
  target: "local" | "staging";
  pool: pg.Pool | null;
  admin: SupabaseClient;
  storage: StorageApi;
  dryRun: boolean;
}

async function pgCounts(pool: pg.Pool): Promise<ResetCounts> {
  const tablesRes = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1");
  const tables: Record<string, number> = {};
  for (const r of tablesRes.rows as { table_name: string }[]) {
    const c = await pool.query(`SELECT count(*)::int AS n FROM public.${q(r.table_name)}`);
    tables[r.table_name] = (c.rows[0] as { n: number }).n;
  }
  const au = await pool.query("SELECT count(*)::int AS n FROM auth.users");
  const so = await pool.query("SELECT count(*)::int AS n FROM storage.objects");
  return { tables, authUsers: (au.rows[0] as { n: number }).n, storageObjects: (so.rows[0] as { n: number }).n };
}

async function restCounts(admin: SupabaseClient): Promise<ResetCounts> {
  const tables: Record<string, number> = {};
  for (const t of RESET_ORDER) {
    const { count, error } = await admin.from(t).select("*", { count: "exact", head: true });
    if (error) throw new Error(`hitung ${t} gagal (code=${error.code ?? "?"})`);
    tables[t] = count ?? 0;
  }
  let authUsers = 0;
  for (let page = 1; page <= 1000; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("listUsers gagal");
    authUsers += data.users.length;
    if (data.users.length < 1000) break;
  }
  return { tables, authUsers, storageObjects: null };
}

export async function runReset(d: ResetDeps): Promise<ResetResult> {
  const path: "pg" | "rest" = d.pool ? "pg" : "rest";
  const before = d.pool ? await pgCounts(d.pool) : await restCounts(d.admin);

  if (d.pool) {
    const known = new Set(RESET_ORDER);
    const unknown = Object.keys(before.tables).filter((t) => !known.has(t));
    if (unknown.length > 0) {
      // Tabel baru yang belum masuk urutan: jangan menebak urutan FK-nya.
      throw new Error(`reset-target: tabel public tidak dikenal di RESET_ORDER: ${unknown.join(", ")}`);
    }
  }
  if (d.dryRun) return { before, after: before, storageRemoved: 0, path, ok: true };

  // --- data (atomik lewat pg; per-tabel lewat REST) ---
  const deleteAuthUsersViaApi = async (): Promise<void> => {
    for (let guard = 0; guard < 10_000; guard++) {
      const { data, error } = await d.admin.auth.admin.listUsers({ page: 1, perPage: 200 });
      if (error) throw new Error("listUsers gagal");
      if (data.users.length === 0) return;
      for (const u of data.users) {
        const { error: delErr } = await d.admin.auth.admin.deleteUser(u.id);
        if (delErr) throw new Error("deleteUser gagal");
      }
    }
  };
  if (d.pool) {
    const c = await d.pool.connect();
    try {
      await c.query("BEGIN");
      for (const t of RESET_ORDER) await c.query(`DELETE FROM public.${q(t)}`);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK");
      throw err;
    } finally {
      c.release();
    }
    // auth.users terpisah: public.users sudah kosong, jadi tidak ada yang menghalangi cascade. Bila role koneksi
    // tidak boleh menulis auth.users (42501), pakai Admin API.
    try {
      await d.pool.query("DELETE FROM auth.users");
    } catch (err) {
      if ((err as { code?: string }).code !== "42501") throw err;
      await deleteAuthUsersViaApi();
    }
  } else {
    for (const t of RESET_ORDER) {
      const col = PK[t] ?? "id";
      const { error } = await d.admin.from(t).delete().not(col, "is", null);
      if (error) throw new Error(`hapus ${t} gagal (code=${error.code ?? "?"})`);
    }
    await deleteAuthUsersViaApi();
  }

  // --- storage ---
  let storageRemoved = 0;
  if (d.pool && d.target === "local") {
    // Harness lokal (shim): tabel biasa, aman. Di Supabase asli DELETE langsung diblokir, makanya hanya LOCAL.
    const r = await d.pool.query("DELETE FROM storage.objects");
    storageRemoved = r.rowCount ?? 0;
  } else {
    for (const bucket of await d.storage.listBuckets()) storageRemoved += await wipeBucket(d.storage, bucket);
  }

  const after = d.pool ? await pgCounts(d.pool) : await restCounts(d.admin);
  const ok = Object.values(after.tables).every((n) => n === 0) && after.authUsers === 0 && (after.storageObjects ?? 0) === 0;
  return { before, after, storageRemoved, path, ok };
}
