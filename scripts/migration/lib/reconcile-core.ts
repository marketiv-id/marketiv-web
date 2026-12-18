/**
 * Logika MURNI reconcile (tanpa DB/jaringan/berkas): perhitungan selisih, formula sumber = target + rejects,
 * pemetaan nama tabel, relasi yatim, klasifikasi URL, verdict, redaksi PII.
 */
import { TABLES, CAMPAIGN_BRIEFS_V2_ID } from "../mapping.ts";
import { OLD_URL_RE } from "./storage-url.ts";
import type { Check, CheckStatus, Shown } from "./reconcile-types.ts";

// ---------------------------------------------------------------------------------------------
// Angka uang: BigInt supaya Σ rupiah tidak kehilangan presisi.
// ---------------------------------------------------------------------------------------------

/** Angka dari JSON sumber (number/string) atau hasil pg (string bigint) ke BigInt. null/NaN/kosong = 0. */
export function toBig(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return Number.isFinite(v) ? BigInt(Math.round(v)) : 0n;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (!Number.isFinite(n)) return 0n;
    return /^-?\d+$/.test(v.trim()) ? BigInt(v.trim()) : BigInt(Math.round(n));
  }
  return 0n;
}

export function sumBig(values: Iterable<unknown>): bigint {
  let s = 0n;
  for (const v of values) s += toBig(v);
  return s;
}

// ---------------------------------------------------------------------------------------------
// Arah ledger (cermin TS dari private.ledger_direction, migration 0025). Dipakai backend REST;
// uji integrasi memastikan cermin ini sama dengan fungsi SQL.
// ---------------------------------------------------------------------------------------------

export const LEDGER_DIRECTION: Readonly<Record<string, number>> = {
  release: 1,
  refund: 1,
  withdrawal_reversal: 1,
  mature: 1,
  withdrawal: -1,
  payment: 0,
  fee: 0,
};

export function ledgerDirection(type: string): number {
  return LEDGER_DIRECTION[type] ?? 0;
}

// ---------------------------------------------------------------------------------------------
// Pemetaan nama tabel Appwrite -> Postgres (dari mapping.ts)
// ---------------------------------------------------------------------------------------------

/** Tabel Postgres yang dimuat dari export (urutan = mapping.ts). */
export const MAPPED_PG_TABLES: readonly string[] = TABLES.map((t) => t.pg);

/** Tabel tanpa sumber Appwrite: SKIP dengan alasan. */
export const NO_SOURCE_TABLES: Readonly<Record<string, string>> = {
  admin_actions: "tabel baru (jejak audit Supabase), tidak ada padanan di Appwrite",
  payment_events: "tabel baru (log webhook Midtrans), tidak ada padanan di Appwrite",
  legacy_user_map: "dijelaskan lewat baris akun Auth (auth)",
  migration_rejects: "tabel meta migrasi, tidak ada padanan di Appwrite",
};

/** Tabel yang sengaja tidak dimigrasi. */
export const NOT_MIGRATED_TABLES: Readonly<Record<string, string>> = {
  otp_rate_limits: "sengaja tidak dimigrasi (state OTP sementara; OTP lama tidak dipakai di Supabase Auth)",
};

const ALIAS = new Map<string, string>();
function addAlias(alias: string, pg: string): void {
  ALIAS.set(alias.toLowerCase(), pg);
}
for (const t of TABLES) {
  addAlias(t.pg, t.pg);
  for (const s of t.sources) addAlias(s, t.pg);
}
addAlias("campaign_briefs_v2", "campaign_briefs");
addAlias(CAMPAIGN_BRIEFS_V2_ID, "campaign_briefs");
for (const a of ["auth", "auth/users", "auth.users", "auth_users", "legacy_user_map"]) addAlias(a, "auth");

/**
 * Nama tabel di migration_rejects.source_table (ID Appwrite, nama Appwrite, atau nama Postgres)
 * -> nama tabel Postgres kanonik. `auth` = akun Auth. null = tidak dikenal.
 */
export function normalizeSourceTable(name: string): string | null {
  return ALIAS.get(name.trim().toLowerCase()) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Formula sumber = target + rejects (+ gabungan)
// ---------------------------------------------------------------------------------------------

export interface RowCountInput {
  /** Jumlah baris di sumber (Σ manifest rows semua sumber tabel itu). */
  source: number;
  target: number;
  /** Reject unik (tabel+source_id) yang menjelaskan baris sumber tak masuk target. */
  rejects: number;
  /** Baris sumber yang sah dibuang karena digabung (campaign_briefs v1+v2: v2 menang). */
  merged: number;
  /** Baris target yang sengaja dibuat transform-load tanpa sumber (backfill user_storage_usage). Default 0. */
  backfilled?: number;
}

export interface RowCountResult {
  /** (target - backfilled) + rejects + merged. */
  accounted: number;
  /** source - accounted. 0 = cocok; > 0 baris hilang; < 0 target kelebihan. */
  diff: number;
  ok: boolean;
}

export function rowCountDiff(i: RowCountInput): RowCountResult {
  const accounted = i.target - (i.backfilled ?? 0) + i.rejects + i.merged;
  const diff = i.source - accounted;
  return { accounted, diff, ok: diff === 0 };
}

/**
 * Baris sumber yang kalah saat penggabungan (kunci `dedupBy` sama): urutan sumber = prioritas naik
 * (yang terakhir menang). Mengembalikan `$id` baris yang kalah, untuk dibedakan dari reject sungguhan.
 */
export function mergeLosers(sources: Array<Array<{ id: string; key: string | null }>>): string[] {
  const winner = new Map<string, string>();
  const all: Array<{ id: string; key: string }> = [];
  for (const rows of sources) {
    for (const r of rows) {
      if (!r.key) continue;
      winner.set(r.key, r.id); // yang terakhir menang
      all.push({ id: r.id, key: r.key });
    }
  }
  return all.filter((r) => winner.get(r.key) !== r.id).map((r) => r.id);
}

// ---------------------------------------------------------------------------------------------
// migration_rejects
// ---------------------------------------------------------------------------------------------

export interface RejectRow {
  run_id: string;
  source_table: string;
  source_id: string;
  reason: string;
  created_at?: string | Date | null;
}

/**
 * auto (default): HANYA reject dengan run_id = run ini; tak ada reject run ini = tak ada reject (tanpa fallback ke
 * run lain, supaya reject basi dari run lama tidak bisa menutup selisih run ini). all: semua run (eksplisit).
 * selain itu: run_id persis.
 */
export function scopeRejects(rows: RejectRow[], scope: string, runId: string): { rows: RejectRow[]; runIds: string[]; desc: string } {
  const runIds = (xs: RejectRow[]): string[] => [...new Set(xs.map((r) => r.run_id))].sort();
  if (scope === "all") return { rows, runIds: runIds(rows), desc: "semua run" };
  const id = scope === "auto" ? runId : scope;
  const sel = rows.filter((r) => r.run_id === id);
  const label = scope === "auto" ? `run ini (${id})` : `run ${id}`;
  return { rows: sel, runIds: runIds(sel), desc: sel.length > 0 ? label : `${label}: tidak ada reject` };
}

export interface RejectGroup {
  /** Tabel Postgres kanonik, atau `?<nama mentah>` bila tak dikenal. */
  table: string;
  reason: string;
  count: number;
  ids: string[];
}

export function groupRejects(rows: RejectRow[]): RejectGroup[] {
  const m = new Map<string, RejectGroup>();
  const seen = new Set<string>();
  for (const r of rows) {
    const table = normalizeSourceTable(r.source_table) ?? `?${r.source_table}`;
    const dedupe = `${table}|${r.source_id}|${r.reason}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const key = `${table}|${r.reason}`;
    const g = m.get(key) ?? { table, reason: r.reason, count: 0, ids: [] };
    g.count++;
    g.ids.push(r.source_id);
    m.set(key, g);
  }
  return [...m.values()].sort((a, b) => (a.table + a.reason < b.table + b.reason ? -1 : 1));
}

/** Reject unik per tabel kanonik (tabel+source_id), mengabaikan ID yang dikecualikan (mis. kalah gabung). */
export function distinctRejectsPerTable(rows: RejectRow[], exclude: ReadonlyMap<string, ReadonlySet<string>> = new Map()): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const table = normalizeSourceTable(r.source_table) ?? `?${r.source_table}`;
    if (exclude.get(table)?.has(r.source_id)) continue;
    const set = out.get(table) ?? new Set<string>();
    set.add(r.source_id);
    out.set(table, set);
  }
  return out;
}

/**
 * Pisahkan reject per tabel kanonik menjadi (1) HILANG: source_id TIDAK ada di target -> boleh menjelaskan baris
 * sumber yang hilang, dan (2) PARSIAL: source_id ada di target (baris tetap termuat; reject hanya flag kolom/tahap,
 * mis. conversations.offer_id fk, user_files shared_with_order, wallet_* flag) -> TIDAK boleh dihitung sebagai hilang.
 * `exclude` = ID yang sudah dijelaskan lain (kalah gabung).
 */
export function classifyRejects(
  rows: RejectRow[],
  targetIds: ReadonlyMap<string, ReadonlySet<string>>,
  exclude: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): { missing: Map<string, Set<string>>; partial: Map<string, Set<string>> } {
  const missing = new Map<string, Set<string>>();
  const partial = new Map<string, Set<string>>();
  for (const r of rows) {
    const table = normalizeSourceTable(r.source_table) ?? `?${r.source_table}`;
    if (exclude.get(table)?.has(r.source_id)) continue;
    const dest = targetIds.get(table)?.has(r.source_id) ? partial : missing;
    const set = dest.get(table) ?? new Set<string>();
    set.add(r.source_id);
    dest.set(table, set);
  }
  return { missing, partial };
}

export interface AllowEntry {
  table: string;
  /** `*` = semua alasan. */
  reason: string;
}

/** `tabel:alasan,tabel2:*` -> entri. Tabel dinormalisasi; `*` = semua tabel. Salah format = Error. */
export function parseAllowReject(spec: string | undefined): AllowEntry[] {
  if (!spec) return [];
  return spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf(":");
      if (i <= 0 || i === s.length - 1) throw new Error(`--allow-reject harus berbentuk tabel:alasan (dapat: ${s.slice(0, 40)})`);
      const rawTable = s.slice(0, i).trim();
      const table = rawTable === "*" ? "*" : normalizeSourceTable(rawTable);
      if (!table) throw new Error(`--allow-reject: tabel tidak dikenal: ${rawTable.slice(0, 40)}`);
      return { table, reason: s.slice(i + 1).trim() };
    });
}

/** Alasan persis, `*`, atau awalan sebelum ":" (sama dengan transform-load: `unique_violation` mengizinkan `unique_violation:*`). */
export function isRejectAllowed(allow: readonly AllowEntry[], table: string, reason: string): boolean {
  return allow.some((a) => (a.table === "*" || a.table === table) && (a.reason === "*" || a.reason === reason || reason.startsWith(`${a.reason}:`)));
}

/** Entri yang mengizinkan semua alasan/tabel (`tabel:*` atau `*:*`). Ditolak di mode --cutover. */
export function wildcardAllows(allow: readonly AllowEntry[]): AllowEntry[] {
  return allow.filter((a) => a.table === "*" || a.reason === "*");
}

// ---------------------------------------------------------------------------------------------
// Relasi yatim: 50 relasi REL (spikes/audit-appwrite.mjs) diterjemahkan ke kolom/tabel Postgres.
// ---------------------------------------------------------------------------------------------

export interface OrphanRelation {
  id: string;
  /** `tabel.kolom` di Postgres. */
  table: string;
  col: string;
  colType: "uuid" | "text";
  /** Tabel induk di public, atau `auth.users`. */
  ref: string;
  refSchema: "public" | "auth";
  /** Padanan REL Appwrite (tabel.kolom -> induk), untuk penelusuran ke audit. */
  appwrite: string;
}

const rel = (table: string, col: string, ref: string, appwrite: string, colType: "uuid" | "text" = "text"): Omit<OrphanRelation, "id"> => ({
  table,
  col,
  colType,
  ref: ref === "auth" ? "users" : ref,
  refSchema: ref === "auth" && table === "users" ? "auth" : "public",
  appwrite,
});

/** Urutan = urutan REL di audit-appwrite.mjs (baris 150-200). Kolom user (uuid) -> public.users(id). */
const RELATIONS_RAW: Array<Omit<OrphanRelation, "id">> = [
  rel("users", "id", "auth", "users.userId->auth", "uuid"),
  rel("appeals", "user_id", "auth", "appeals.userId->auth", "uuid"),
  rel("umkm_profiles", "user_id", "auth", "umkm_profiles.userId->auth", "uuid"),
  rel("creator_profiles", "user_id", "auth", "creator_profiles.userId->auth", "uuid"),
  rel("creator_social_accounts", "creator_id", "auth", "creator_social_accounts.creatorId->auth", "uuid"),
  rel("creator_portfolios", "creator_id", "auth", "creator_portfolios.creatorId->auth", "uuid"),
  rel("user_storage_usage", "user_id", "auth", "user_storage_usage.userId->auth", "uuid"),
  rel("user_files", "user_id", "auth", "user_files.userId->auth", "uuid"),
  rel("campaigns", "umkm_id", "auth", "campaigns.umkmId->auth", "uuid"),
  rel("campaign_assets", "campaign_id", "campaigns", "campaign_assets.campaignId->campaigns"),
  rel("campaign_briefs", "campaign_id", "campaigns", "campaign_briefs.campaignId->campaigns"),
  rel("campaign_briefs", "campaign_id", "campaigns", "briefs_v2.campaignId->campaigns (digabung ke campaign_briefs)"),
  rel("campaign_claims", "campaign_id", "campaigns", "campaign_claims.campaignId->campaigns"),
  rel("campaign_claims", "creator_id", "auth", "campaign_claims.creatorId->auth", "uuid"),
  rel("campaign_submissions", "claim_id", "campaign_claims", "campaign_submissions.claimId->campaign_claims"),
  rel("campaign_submissions", "campaign_id", "campaigns", "campaign_submissions.campaignId->campaigns"),
  rel("campaign_submissions", "creator_id", "auth", "campaign_submissions.creatorId->auth", "uuid"),
  rel("fraud_checks", "submission_id", "campaign_submissions", "fraud_checks.submissionId->campaign_submissions"),
  rel("rate_cards", "creator_id", "auth", "rate_cards.creatorId->auth", "uuid"),
  rel("rate_card_packages", "rate_card_id", "rate_cards", "rate_card_packages.rateCardId->rate_cards"),
  rel("conversations", "umkm_id", "auth", "conversations.umkm_id->auth", "uuid"),
  rel("conversations", "creator_id", "auth", "conversations.creator_id->auth", "uuid"),
  rel("conversations", "offer_id", "offers", "conversations.offer_id->offers"),
  rel("messages", "conversation_id", "conversations", "messages.conversation_id->conversations"),
  rel("messages", "sender_id", "auth", "messages.sender_id->auth", "uuid"),
  rel("messages", "offer_id", "offers", "messages.offer_id->offers"),
  rel("offers", "conversation_id", "conversations", "offers.conversationId->conversations"),
  rel("offers", "umkm_id", "auth", "offers.umkmId->auth", "uuid"),
  rel("offers", "creator_id", "auth", "offers.creatorId->auth", "uuid"),
  rel("offers", "package_id", "rate_card_packages", "offers.packageId->rate_card_packages"),
  rel("orders", "offer_id", "offers", "orders.offerId->offers"),
  rel("orders", "package_id", "rate_card_packages", "orders.packageId->rate_card_packages"),
  rel("orders", "creator_id", "auth", "orders.creatorId->auth", "uuid"),
  rel("orders", "umkm_id", "auth", "orders.umkmId->auth", "uuid"),
  rel("deliverables", "order_id", "orders", "deliverables.orderId->orders"),
  rel("revisions", "order_id", "orders", "revisions.orderId->orders"),
  rel("revisions", "requested_by", "auth", "revisions.requestedBy->auth", "uuid"),
  rel("ratecard_deliverable_validations", "deliverable_id", "deliverables", "ratecard_deliverable_validations.deliverableId->deliverables"),
  rel("ratecard_deliverable_validations", "order_id", "orders", "ratecard_deliverable_validations.orderId->orders"),
  rel("ratecard_deliverable_validations", "reviewed_by", "auth", "ratecard_deliverable_validations.reviewedBy->auth", "uuid"),
  rel("wallets", "user_id", "auth", "wallets.userId->auth", "uuid"),
  rel("payments", "user_id", "auth", "payments.user_id->auth", "uuid"),
  rel("payments", "order_id", "orders", "payments.order_id->orders"),
  rel("payments", "campaign_id", "campaigns", "payments.campaign_id->campaigns"),
  rel("transactions", "user_id", "auth", "transactions.userId->auth", "uuid"),
  rel("escrows", "order_id", "orders", "escrows.orderId->orders"),
  rel("withdrawals", "user_id", "auth", "withdrawals.userId->auth", "uuid"),
  rel("withdrawals", "processed_by", "auth", "withdrawals.processed_by->auth", "uuid"),
  rel("notifications", "user_id", "auth", "notifications.userId->auth", "uuid"),
  rel("ai_requests", "user_id", "auth", "ai_requests.userId->auth", "uuid"),
];

export const ORPHAN_RELATIONS: readonly OrphanRelation[] = RELATIONS_RAW.map((r, i) => ({ ...r, id: `rel-${String(i + 1).padStart(2, "0")}` }));

const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
/** Nama tabel/kolom yang disisipkan ke SQL harus identifier polos (tidak pernah dari input luar). */
export function ident(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`identifier SQL tidak aman: ${name.slice(0, 40)}`);
  return name;
}

/** SQL anti-join satu relasi. Hasil: satu baris {n int, ids text[]} (maks 50 ID contoh). Tanpa parameter. */
export function orphanSql(r: OrphanRelation): string {
  const t = ident(r.table);
  const c = ident(r.col);
  const ref = `${ident(r.refSchema)}.${ident(r.ref)}`;
  const notEmpty = r.colType === "text" ? ` and t.${c} <> ''` : "";
  return (
    `with o as (select t.id::text as id from public.${t} t where t.${c} is not null${notEmpty} ` +
    `and not exists (select 1 from ${ref} x where x.id = t.${c})) ` +
    `select (select count(*) from o)::int as n, array(select id from o order by id limit 50) as ids`
  );
}

/** Ledger polimorfik: reference_id harus menunjuk baris yang ada di tabel sesuai reference_type. */
export const LEDGER_ORPHAN_SQL =
  `with o as (select t.id from public.transactions t where t.reference_id is not null and not (case t.reference_type ` +
  `when 'payment' then exists (select 1 from public.payments x where x.id = t.reference_id) ` +
  `when 'escrow' then exists (select 1 from public.escrows x where x.id = t.reference_id) ` +
  `when 'withdrawal' then exists (select 1 from public.withdrawals x where x.id = t.reference_id) ` +
  `when 'campaign' then exists (select 1 from public.campaigns x where x.id = t.reference_id) ` +
  `when 'campaign_submission' then exists (select 1 from public.campaign_submissions x where x.id = t.reference_id) ` +
  `when 'order' then exists (select 1 from public.orders x where x.id = t.reference_id) ` +
  `when 'transaction' then exists (select 1 from public.transactions x where x.id = t.reference_id) ` +
  `else true end)) ` +
  `select (select count(*) from o)::int as n, array(select id from o order by id limit 50) as ids`;

/** user_files aktif -> objek Storage: `storage_file_id` = path objek (`<user_id>/<legacy_file_id>.<ext>`) di bucket yang sama (semantik app: src/server/files). */
export const USER_FILES_STORAGE_ORPHAN_SQL =
  `with o as (select f.id from public.user_files f where f.status = 'active' and not exists (select 1 from storage.objects x ` +
  `where x.bucket_id = f.bucket_id and x.name = f.storage_file_id)) ` +
  `select (select count(*) from o)::int as n, array(select id from o order by id limit 50) as ids`;

// ---------------------------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------------------------

export interface UrlColumn {
  table: string;
  col: string;
  /** appeals.evidence adalah teks bebas: hanya yang tampak URL yang diperiksa. */
  freeText?: boolean;
}

/** Sama dengan daftar copy-storage (+ evidence_url_snapshot dan appeals.evidence). */
export const URL_COLUMNS: readonly UrlColumn[] = [
  { table: "umkm_profiles", col: "logo_url" },
  { table: "creator_profiles", col: "avatar_url" },
  { table: "creator_profiles", col: "banner_url" },
  { table: "campaigns", col: "thumbnail_url" },
  { table: "creator_portfolios", col: "thumbnail_url" },
  { table: "creator_portfolios", col: "portfolio_url" },
  { table: "campaign_assets", col: "file_url" },
  { table: "deliverables", col: "file_url" },
  { table: "ratecard_deliverable_validations", col: "evidence_url_snapshot" },
  { table: "appeals", col: "evidence", freeText: true },
];

export type UrlClass =
  | { kind: "old" }
  | { kind: "private"; userFileId: string }
  | { kind: "public"; url: string }
  | { kind: "external" }
  | { kind: "text" };

const PRIVATE_RE = /\/api\/files\/([^/?#\s]+)\/url(?:[?#]|$)/;

/**
 * Klasifikasi satu nilai kolom URL. Hanya host di `allowedHosts` yang boleh di-HEAD; host lain = external
 * (dilewati, dihitung). Pola Appwrite lama selalu `old` (tidak pernah di-fetch).
 */
export function classifyUrl(value: string, o: { allowedHosts: readonly string[]; freeText?: boolean }): UrlClass {
  const v = value.trim();
  if (OLD_URL_RE.test(v)) return { kind: "old" };
  const priv = PRIVATE_RE.exec(v);
  if (priv && (v.startsWith("/") || /^https?:\/\//i.test(v))) return { kind: "private", userFileId: decodeURIComponent(priv[1]) };
  if (o.freeText && !/^https?:\/\//i.test(v)) return { kind: "text" };
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return { kind: "external" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { kind: "external" };
  return o.allowedHosts.includes(u.hostname.toLowerCase()) ? { kind: "public", url: u.toString() } : { kind: "external" };
}

// ---------------------------------------------------------------------------------------------
// Verdict + redaksi
// ---------------------------------------------------------------------------------------------

export interface Tally {
  PASS: number;
  FAIL: number;
  WARN: number;
  SKIP: number;
  /** SKIP yang dihitung WARN (backend tak mampu). */
  skipAsWarn: number;
}

export function tally(checks: readonly Check[]): Tally {
  const t: Tally = { PASS: 0, FAIL: 0, WARN: 0, SKIP: 0, skipAsWarn: 0 };
  for (const c of checks) {
    t[c.status]++;
    if (c.status === "SKIP" && c.countsAsWarn) t.skipAsWarn++;
  }
  return t;
}

/** NO-GO bila ada FAIL. Dengan failOnWarn, WARN dan SKIP-yang-dihitung-WARN juga NO-GO. */
export function verdict(checks: readonly Check[], failOnWarn: boolean): { go: boolean; exitCode: 0 | 1; reasons: string[] } {
  const t = tally(checks);
  const reasons: string[] = [];
  if (t.FAIL > 0) reasons.push(`${t.FAIL} cek FAIL`);
  if (failOnWarn && t.WARN + t.skipAsWarn > 0) reasons.push(`${t.WARN + t.skipAsWarn} cek WARN/SKIPPED (--fail-on-warn)`);
  const go = reasons.length === 0;
  return { go, exitCode: go ? 0 : 1, reasons };
}

const REDACTIONS: Array<[RegExp, string]> = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]"],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]+/gi, "[url]"],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, "[token]"],
  [/\b(?:sb_secret_|sb_publishable_|sk-|SG\.)[A-Za-z0-9_.-]{8,}/g, "[key]"],
];

/** Pagar terakhir: buang email, URL, token dari teks apa pun yang masuk laporan/log. */
export function redact(text: string): string {
  let s = text;
  for (const [re, to] of REDACTIONS) s = s.replace(re, to);
  return s;
}

/** Redaksi rekursif untuk objek JSON laporan. Angka/boolean/null tak berubah. */
export function redactDeep<T>(v: T): T {
  if (typeof v === "string") return redact(v) as T;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x)) as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redactDeep(x)])) as T;
  }
  return v;
}

// ---------------------------------------------------------------------------------------------
// Pembantu pembuat cek
// ---------------------------------------------------------------------------------------------

/** Nama subset: `a`, `b-wallet`, `a-rows` -> true bila cek `id` terpilih. Kosong = semua. */
export function selected(only: readonly string[] | undefined, id: string): boolean {
  if (!only || only.length === 0) return true;
  const letter = id.split("-")[0];
  return only.some((o) => o.toLowerCase() === id || o.toLowerCase() === letter);
}

export function worst(statuses: readonly CheckStatus[]): CheckStatus {
  if (statuses.includes("FAIL")) return "FAIL";
  if (statuses.includes("WARN")) return "WARN";
  if (statuses.includes("PASS")) return "PASS";
  return "SKIP";
}

export function show(v: Shown): string {
  if (v === null) return "-";
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k}=${x}`).join(", ");
  return String(v);
}
