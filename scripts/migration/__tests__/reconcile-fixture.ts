/**
 * Alat bantu uji reconcile: dataset mini (SQL), server HTTP lokal untuk HEAD, penulis export/storage
 * tiruan di run-dir, dan RestApi berbasis pg (menguji jalur REST tanpa PostgREST).
 * Semua lokal (127.0.0.1); tidak menyentuh Appwrite/Supabase.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import pg from "pg";

import { CAMPAIGN_BRIEFS_V2_ID, TABLES } from "../mapping.ts";
import { KNOWN_BUCKETS } from "../lib/reconcile-source.ts";
import type { RestApi } from "../lib/reconcile-types.ts";
import type { RunDir } from "../lib/run-dir.ts";
import type { Row } from "../lib/types.ts";

export const U_A = "aaaaaaaa-0000-4000-8000-00000000000a";
export const U_B = "bbbbbbbb-0000-4000-8000-00000000000b";
export const U_C = "cccccccc-0000-4000-8000-00000000000c";
export const U_D = "dddddddd-0000-4000-8000-00000000000d";
/** Satu-satunya admin sah (ADMIN_ALLOWLIST di transform-rules.ts); di fixture = akun legacy milik U_C. */
export const ADMIN_LEGACY = "6a8cd8c4002ecd2aac61";

/** PII palsu yang TIDAK boleh muncul di laporan/log. */
export const PII = {
  email: "rahasia.pengguna@contoh-pii.test",
  bankAccount: "9988776655",
  holder: "Nama Pemilik Rekening",
  host: "host-pii.contoh.test",
};

export const DB_URL = process.env.SUPABASE_STAGING_DB_URL ?? "";
/** Hanya jalan bila URL DB menunjuk localhost (uji ini mengosongkan tabel). */
export function localDbUrl(): string | null {
  if (!DB_URL) return null;
  try {
    return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(new URL(DB_URL).hostname) ? DB_URL : null;
  } catch {
    return null;
  }
}

export interface FileServer {
  port: number;
  origin: string;
  hits: string[];
  close: () => Promise<void>;
}

/** Server HEAD/GET lokal: 200 untuk path yang diizinkan, 404 lainnya. `/405` menolak HEAD (uji fallback GET). */
export async function startFileServer(okPaths: Iterable<string>): Promise<FileServer> {
  const ok = new Set(okPaths);
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    const p = (req.url ?? "").split("?")[0];
    hits.push(`${req.method} ${p}`);
    if (p === "/405" && req.method === "HEAD") {
      res.writeHead(405).end();
      return;
    }
    if (p === "/405" || ok.has(p)) {
      res.writeHead(200, { "content-length": "1" });
      res.end(req.method === "HEAD" ? undefined : "x");
      return;
    }
    if (p === "/slow") return; // tidak pernah menjawab: uji timeout
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}

export const LOGO_PATH = `/storage/v1/object/public/logos/${U_A}/l1.png`;
export const THUMB_PATH = `/storage/v1/object/public/campaign-assets/${U_C}/t1.png`;
export const PRIVATE_SIGNED_PATH = `/storage/v1/object/sign/deliverables/${U_A}/f1.png`;

export function resetSql(): string {
  return `truncate auth.users, storage.objects, public.migration_rejects, public.otp_rate_limits restart identity cascade;`;
}

/** Dataset mini: 4 akun Auth (3 berprofil + 1 tanpa baris users = A5), wallet+ledger konsisten, escrow held, payment paid, withdrawal requested. */
export function seedSql(origin: string): string {
  const q = (s: string): string => s.replace(/'/g, "''");
  return `
insert into auth.users (id, email) values
  ('${U_A}', '${PII.email}'), ('${U_B}', 'b@contoh-pii.test'), ('${U_C}', 'c@contoh-pii.test'), ('${U_D}', 'd@contoh-pii.test');
select public.provision_user('${U_A}', 'umkm', '${PII.email}', null, null, true);
select public.provision_user('${U_B}', 'creator', 'b@contoh-pii.test', null, null, true);
select public.provision_user('${U_C}', 'umkm', 'c@contoh-pii.test', null, null, true);
insert into public.legacy_user_map (legacy_user_id, user_id, legacy_users_row_id) values
  ('leg-A', '${U_A}', 'row-A'), ('leg-B', '${U_B}', 'row-B'), ('${ADMIN_LEGACY}', '${U_C}', 'row-C'), ('leg-D', '${U_D}', null);
update public.users set role = 'admin' where id = '${U_C}';
update public.umkm_profiles set logo_url = '${q(origin)}${LOGO_PATH}' where user_id = '${U_A}';
insert into public.campaigns (id, umkm_id, title, category, type, status, thumbnail_url)
  values ('c1', '${U_C}', 'Kampanye', 'food', 'ugc', 'draft', '${q(origin)}${THUMB_PATH}');
insert into public.campaign_briefs (id, campaign_id) values ('b1', 'c1');
insert into public.campaign_assets (id, campaign_id, source, type, file_url)
  values ('ca1', 'c1', 'external', 'link', 'https://${PII.host}/materi');
insert into public.rate_cards (id, creator_id, title) values ('rc1', '${U_B}', 'Kartu');
insert into public.rate_card_packages (id, rate_card_id, name, description, output, delivery_days, price)
  values ('p1', 'rc1', 'Paket', 'd', 'o', 3, 100000);
insert into public.conversations (id, umkm_id, creator_id) values ('cv1', '${U_A}', '${U_B}');
insert into public.offers (id, conversation_id, umkm_id, creator_id, title, price, deadline, package_id, status) values
  ('o1', 'cv1', '${U_A}', '${U_B}', 'Tawaran 1', 100000, now() + interval '7 days', 'p1', 'accepted'),
  ('o2', 'cv1', '${U_A}', '${U_B}', 'Tawaran 2', 98000, now() + interval '7 days', 'p1', 'accepted');
update public.conversations set offer_id = 'o1' where id = 'cv1';
insert into public.orders (id, offer_id, package_id, creator_id, umkm_id, amount, status) values
  ('or1', 'o1', 'p1', '${U_B}', '${U_A}', 100000, 'escrow'),
  ('or2', 'o2', 'p1', '${U_B}', '${U_A}', 98000, 'completed');
insert into public.escrows (id, order_id, amount, status) values ('e1', 'or1', 100000, 'held'), ('e2', 'or2', 98000, 'released');
insert into public.payments (id, user_id, order_id, amount, total_amount, fee_amount, purpose, gateway_reference, status, paid_at)
  values ('pay1', '${U_A}', 'or1', 100000, 102000, 2000, 'order', 'gw-1', 'paid', now());
insert into public.withdrawals (id, user_id, amount, payout_method, provider_name, account_number, account_name, status, requester_role)
  values ('w1', '${U_B}', 30000, 'bank', 'BANK-UJI', '${PII.bankAccount}', '${PII.holder}', 'requested', 'creator');
insert into public.transactions (id, user_id, amount, type, reference_id, reference_type, status) values
  ('t1', '${U_B}', 98000, 'release', 'e2', 'escrow', 'completed'),
  ('t2', '${U_B}', 2000, 'fee', 'e2', 'escrow', 'completed'),
  ('t3', '${U_B}', 30000, 'withdrawal', 'w1', 'withdrawal', 'pending'),
  ('t4', '${U_A}', 102000, 'payment', 'pay1', 'payment', 'completed');
update public.wallets set balance = 68000 where user_id = '${U_B}';
-- id wallet = $id legacy (seperti transform-load: walletId(user, legacy.id))
update public.wallets set id = 'wl-A' where user_id = '${U_A}';
update public.wallets set id = 'wl-B' where user_id = '${U_B}';
update public.wallets set id = 'wl-C' where user_id = '${U_C}';
insert into public.user_files (id, user_id, storage_file_id, bucket_id, file_name, mime_type, size_bytes)
  values ('uf1', '${U_A}', '${U_A}/f1.png', 'deliverables', 'f.png', 'image/png', 10);
insert into public.deliverables (id, order_id, source, file_url, file_id, status)
  values ('d1', 'or1', 'storage', '${q(origin)}/api/files/uf1/url?redirect=1', 'f1', 'submitted');
insert into storage.objects (bucket_id, name) values
  ('logos', '${U_A}/l1.png'), ('campaign-assets', '${U_C}/t1.png'), ('deliverables', '${U_A}/f1.png');
`;
}

export async function resetAndSeed(pool: pg.Pool, origin: string): Promise<void> {
  await pool.query(resetSql());
  await pool.query(seedSql(origin));
}

/** Server HEAD untuk path publik valid. */
export const SERVED_PATHS = [LOGO_PATH, THUMB_PATH];

// ---------------------------------------------------------------------------------------------
// Export tiruan di run-dir (bentuk sama dengan export-appwrite / export-storage)
// ---------------------------------------------------------------------------------------------

const sha = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");

export interface ExportOverrides {
  /** Status sumber withdrawal w1 (default requested). */
  withdrawalStatus?: string;
  /** Tambahan baris sumber per ID tabel Appwrite (simulasi baris yang hilang di target). */
  extraRows?: Record<string, number>;
  /** Kurangi `rows` manifest satu tabel (simulasi baris sumber hilang). */
  manifestRows?: Record<string, number>;
}

function writeJsonl(file: string, rows: Row[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""), { mode: 0o600 });
}

/** Tulis export/ dan storage/ sesuai dataset mini. Jumlah baris generik diambil dari DB (sumber = target). */
export async function writeExport(run: RunDir, pool: pg.Pool, o: ExportOverrides = {}): Promise<void> {
  const counts = new Map<string, number>();
  for (const t of TABLES) counts.set(t.pg, Number((await pool.query(`select count(*)::int as n from public.${t.pg}`)).rows[0].n));
  const tables: Record<string, { name: string; rows: number; sha256: string }> = {};
  const totals: Record<string, number> = {};
  const put = (id: string, rows: Row[]): void => {
    const extra = o.extraRows?.[id] ?? 0;
    const all = [...rows];
    for (let i = 0; i < extra; i++) all.push({ $id: `${id}-extra-${i}` });
    writeJsonl(run.p("export", "tables", `${id}.jsonl`), all);
    const n = o.manifestRows?.[id] ?? all.length;
    tables[id] = { name: id, rows: n, sha256: sha(id) };
    totals[id] = n;
  };
  const generic = (id: string, n: number): Row[] => Array.from({ length: n }, (_, i) => ({ $id: `${id}-${i}` }));

  for (const t of TABLES) {
    const n = counts.get(t.pg) ?? 0;
    switch (t.pg) {
      case "users":
        put("users", [
          { $id: "row-A", userId: "leg-A", email: PII.email },
          { $id: "row-B", userId: "leg-B" },
          { $id: "row-C", userId: ADMIN_LEGACY },
        ]);
        break;
      case "wallets":
        put("wallets", [
          { $id: "wl-A", userId: "leg-A", balance: 0, pendingBalance: 0 },
          { $id: "wl-B", userId: "leg-B", balance: 68000, pendingBalance: 0 },
          { $id: "wl-C", userId: ADMIN_LEGACY, balance: 0, pendingBalance: 0 },
        ]);
        break;
      case "escrows":
        put("escrows", [
          { $id: "e1", status: "held", amount: 100000 },
          { $id: "e2", status: "released", amount: 98000 },
        ]);
        break;
      case "payments":
        put("payments", [{ $id: "pay1", status: "paid", amount: 100000, total_amount: 102000 }]);
        break;
      case "withdrawals":
        put("withdrawals", [{ $id: "w1", status: o.withdrawalStatus ?? "requested", amount: 30000, accountNumber: PII.bankAccount }]);
        break;
      case "campaign_briefs":
        // v1 + v2 untuk campaign yang sama: v2 menang, v1 = "gabungan" (1 baris).
        put("campaign_briefs", [{ $id: "bv1", campaignId: "c1" }]);
        put(CAMPAIGN_BRIEFS_V2_ID, [{ $id: "bv2", campaignId: "c1" }]);
        break;
      case "orders":
        put("orders", (await pool.query(`select id, amount::text as amount, status from public.orders order by id`)).rows.map((r) => ({ $id: r.id, amount: Number(r.amount), status: r.status })));
        break;
      case "transactions":
        put(
          "transactions",
          (await pool.query(`select id, type, amount::text as amount, status from public.transactions order by id`)).rows.map((r) => ({ $id: r.id, type: r.type, amount: Number(r.amount), status: r.status })),
        );
        break;
      case "campaigns":
        // A1: di sumber campaign `active` tanpa payment paid; transform menurunkannya jadi draft (+ sisa budget 0).
        put(
          "campaigns",
          (await pool.query(`select id, budget::text as budget from public.campaigns order by id`)).rows.map((r) => ({ $id: r.id, budget: Number(r.budget), status: "active", spentAmount: 0, remainingBudget: 0 })),
        );
        break;
      case "offers":
        put("offers", (await pool.query(`select id, deadline from public.offers order by id`)).rows.map((r) => ({ $id: r.id, deadline: (r.deadline as Date).toISOString() })));
        break;
      case "otp_rate_limits":
        put("otp_rate_limits", []);
        break;
      default:
        put(t.sources[0], generic(t.sources[0], n));
    }
  }
  const auth = ["leg-A", "leg-B", ADMIN_LEGACY, "leg-D"].map((id) => ({ $id: id, email: `${id}@${PII.host}`, password: "HASH-RAHASIA", name: PII.holder }));
  writeJsonl(run.p("export", "auth", "users.jsonl"), auth);
  fs.writeFileSync(
    run.p("export", "manifest.json"),
    JSON.stringify({
      source: { endpointHost: "appwrite.contoh.test", projectId: "p", databaseId: "d" },
      appwrite: "staging",
      startedAt: "2026-12-17T00:00:00.000Z",
      finishedAt: "2026-12-17T00:01:00.000Z",
      tables,
      appwriteTotals: totals,
      authUsers: auth.length,
      authUsersTotal: auth.length,
      complete: true,
    }),
    { mode: 0o600 },
  );
  writeStorageManifest(run, { logos: 1, "campaign-assets": 1, deliverables: 1 });
}

export function writeStorageManifest(run: RunDir, files: Record<string, number>, complete = true): void {
  const buckets: Record<string, { files: number; bytes: number; sha256ofIndex: string; appwriteTotal: number }> = {};
  for (const b of KNOWN_BUCKETS) {
    const n = files[b] ?? 0;
    buckets[b] = { files: n, bytes: n * 10, sha256ofIndex: sha(b), appwriteTotal: n };
  }
  fs.mkdirSync(run.p("storage"), { recursive: true });
  fs.writeFileSync(
    run.p("storage", "manifest.json"),
    JSON.stringify({
      source: { endpointHost: "appwrite.contoh.test", projectId: "p" },
      appwrite: "staging",
      startedAt: "2026-12-17T00:00:00.000Z",
      finishedAt: "2026-12-17T00:01:00.000Z",
      buckets,
      totals: { files: Object.values(files).reduce((s, n) => s + n, 0), bytes: 0, failed: 0 },
      complete,
    }),
    { mode: 0o600 },
  );
}

export function editManifest(run: RunDir, fn: (m: Record<string, any>) => void): void {
  const f = run.p("export", "manifest.json");
  const m = JSON.parse(fs.readFileSync(f, "utf8"));
  fn(m);
  fs.writeFileSync(f, JSON.stringify(m));
}

/** RestApi berbasis pg: menguji jalur REST (count/select/listBuckets) tanpa PostgREST. */
export function pgBackedRest(pool: pg.Pool): RestApi {
  const id = (s: string): string => {
    if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error("identifier");
    return s;
  };
  return {
    async count(table) {
      return Number((await pool.query(`select count(*)::int as n from public.${id(table)}`)).rows[0].n);
    },
    async select(table, columns, orderBy) {
      return (await pool.query(`select ${columns.map(id).join(", ")} from public.${id(table)} order by ${id(orderBy)}`)).rows;
    },
    async listBuckets() {
      return (await pool.query(`select id from storage.buckets order by id`)).rows.map((r) => String(r.id));
    },
  };
}
