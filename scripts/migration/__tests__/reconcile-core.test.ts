import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { CAMPAIGN_BRIEFS_V2_ID, TABLES } from "../mapping.ts";
import {
  classifyRejects,
  classifyUrl,
  distinctRejectsPerTable,
  groupRejects,
  ident,
  isRejectAllowed,
  ledgerDirection,
  mergeLosers,
  normalizeSourceTable,
  ORPHAN_RELATIONS,
  orphanSql,
  parseAllowReject,
  redact,
  redactDeep,
  rowCountDiff,
  scopeRejects,
  selected,
  sumBig,
  tally,
  toBig,
  URL_COLUMNS,
  verdict,
  wildcardAllows,
  type RejectRow,
} from "../lib/reconcile-core.ts";
import { buildMarkdown, buildReport } from "../lib/reconcile-report.ts";
import type { Check } from "../lib/reconcile-types.ts";
import { describeHead, headAll, isOk } from "../lib/reconcile-urls.ts";
import { OLD_URL_SQL_PATTERN } from "../lib/storage-url.ts";
import { startFileServer } from "./reconcile-fixture.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

const chk = (id: string, status: Check["status"], extra: Partial<Check> = {}): Check => ({
  id,
  title: `Cek ${id}`,
  status,
  expected: 0,
  actual: 0,
  detail: "ok",
  ...extra,
});

// ---------------------------------------------------------------------------------------------
// Perhitungan selisih + formula sumber = target + rejects
// ---------------------------------------------------------------------------------------------

test("rowCountDiff: sumber = target + rejects + gabungan", () => {
  assert.deepEqual(rowCountDiff({ source: 14, target: 14, rejects: 0, merged: 0 }), { accounted: 14, diff: 0, ok: true });
  assert.equal(rowCountDiff({ source: 14, target: 13, rejects: 1, merged: 0 }).ok, true);
  assert.equal(rowCountDiff({ source: 7, target: 6, rejects: 0, merged: 1 }).ok, true);
  // baris hilang tanpa penjelasan
  const lost = rowCountDiff({ source: 14, target: 13, rejects: 0, merged: 0 });
  assert.equal(lost.ok, false);
  assert.equal(lost.diff, 1);
  // target kelebihan baris
  assert.equal(rowCountDiff({ source: 5, target: 6, rejects: 0, merged: 0 }).diff, -1);
  // reject berlebih juga selisih (tidak boleh menutup selisih lain)
  assert.equal(rowCountDiff({ source: 5, target: 5, rejects: 1, merged: 0 }).ok, false);
});

test("mergeLosers: v2 menang, v1 dengan kunci sama kalah; baris tanpa kunci tak kalah", () => {
  const v1 = [
    { id: "a1", key: "c1" },
    { id: "a2", key: "c2" },
    { id: "a3", key: null },
  ];
  const v2 = [{ id: "b1", key: "c1" }];
  assert.deepEqual(mergeLosers([v1, v2]), ["a1"]);
  // duplikat di satu sumber: yang terakhir menang
  assert.deepEqual(mergeLosers([[{ id: "x", key: "k" }, { id: "y", key: "k" }]]), ["x"]);
  assert.deepEqual(mergeLosers([[], []]), []);
});

test("distinctRejectsPerTable: unik per (tabel, source_id); ID yang kalah gabung dikecualikan", () => {
  const rows: RejectRow[] = [
    { run_id: "r1", source_table: "campaign_briefs", source_id: "x1", reason: "fk" },
    { run_id: "r1", source_table: CAMPAIGN_BRIEFS_V2_ID, source_id: "x2", reason: "fk" },
    { run_id: "r1", source_table: "campaign_briefs", source_id: "x1", reason: "unique" }, // ID sama, alasan lain
    { run_id: "r1", source_table: "wallets", source_id: "w1", reason: "fk" },
  ];
  const m = distinctRejectsPerTable(rows, new Map([["campaign_briefs", new Set(["x2"])]]));
  assert.equal(m.get("campaign_briefs")?.size, 1);
  assert.equal(m.get("wallets")?.size, 1);
});

// ---------------------------------------------------------------------------------------------
// Pemetaan nama tabel
// ---------------------------------------------------------------------------------------------

test("normalizeSourceTable: nama Postgres, ID Appwrite, nama v2, auth", () => {
  assert.equal(normalizeSourceTable("campaign_briefs"), "campaign_briefs");
  assert.equal(normalizeSourceTable(CAMPAIGN_BRIEFS_V2_ID), "campaign_briefs");
  assert.equal(normalizeSourceTable("campaign_briefs_v2"), "campaign_briefs");
  assert.equal(normalizeSourceTable("USERS"), "users");
  assert.equal(normalizeSourceTable("auth"), "auth");
  assert.equal(normalizeSourceTable("auth/users"), "auth");
  assert.equal(normalizeSourceTable("tabel_ngawur"), null);
  // semua tabel mapping.ts bisa dinormalisasi dari nama Postgres maupun ID sumbernya
  for (const t of TABLES) {
    assert.equal(normalizeSourceTable(t.pg), t.pg);
    for (const s of t.sources) assert.equal(normalizeSourceTable(s), t.pg);
  }
});

// ---------------------------------------------------------------------------------------------
// Reject: lingkup, pengelompokan, allow-list
// ---------------------------------------------------------------------------------------------

test("scopeRejects: auto = HANYA run ini (tanpa fallback ke run lain); all dan run tertentu eksplisit", () => {
  const rows: RejectRow[] = [
    { run_id: "run-lama", source_table: "wallets", source_id: "1", reason: "fk", created_at: "2026-12-01T00:00:00Z" },
    { run_id: "run-baru", source_table: "wallets", source_id: "2", reason: "fk", created_at: "2026-12-10T00:00:00Z" },
    { run_id: "run-baru", source_table: "offers", source_id: "3", reason: "fk", created_at: "2026-12-10T00:00:00Z" },
  ];
  assert.deepEqual(scopeRejects(rows, "auto", "run-lama").runIds, ["run-lama"]);
  assert.equal(scopeRejects(rows, "auto", "run-lama").rows.length, 1);
  // run ini tidak punya reject: TIDAK memakai run terbaru milik run lain
  const none = scopeRejects(rows, "auto", "run-lain");
  assert.equal(none.rows.length, 0);
  assert.match(none.desc, /tidak ada reject/);
  assert.equal(scopeRejects(rows, "all", "x").rows.length, 3);
  assert.equal(scopeRejects(rows, "run-lama", "x").rows.length, 1);
  assert.equal(scopeRejects([], "auto", "x").rows.length, 0);
});

test("classifyRejects: reject hanya menjelaskan baris HILANG; id yang masih ada di target = parsial", () => {
  const rows: RejectRow[] = [
    { run_id: "r", source_table: "notifications", source_id: "n1", reason: "x" }, // n1 termuat
    { run_id: "r", source_table: "notifications", source_id: "n2", reason: "x" }, // n2 benar-benar hilang
    { run_id: "r", source_table: "users", source_id: "row-A", reason: "legacy_row_id:fk" }, // ada lewat legacy_users_row_id
    { run_id: "r", source_table: CAMPAIGN_BRIEFS_V2_ID, source_id: "bv1", reason: "x" }, // kalah gabung
    { run_id: "r", source_table: "tabel_ngawur", source_id: "z", reason: "x" },
  ];
  const target = new Map<string, Set<string>>([
    ["notifications", new Set(["n1"])],
    ["users", new Set(["uuid-1", "row-A"])],
    ["campaign_briefs", new Set()],
  ]);
  const c = classifyRejects(rows, target, new Map([["campaign_briefs", new Set(["bv1"])]]));
  assert.deepEqual([...(c.missing.get("notifications") ?? [])], ["n2"]);
  assert.deepEqual([...(c.partial.get("notifications") ?? [])], ["n1"]);
  assert.equal(c.missing.get("users"), undefined);
  assert.equal(c.partial.get("users")?.size, 1);
  assert.equal(c.missing.get("campaign_briefs"), undefined);
  assert.equal(c.missing.get("?tabel_ngawur")?.size, 1);
});

test("isRejectAllowed: awalan sebelum ':' (sama dengan transform-load) + wildcardAllows", () => {
  const a = parseAllowReject("transactions:unique_violation,wallets:wallet_tanpa_ledger,offers:*,*:mature_pending_ambigu");
  assert.equal(isRejectAllowed(a, "transactions", "unique_violation:transactions_reference_type_reference_id_type_key"), true);
  assert.equal(isRejectAllowed(a, "transactions", "unique_violationX"), false);
  assert.equal(isRejectAllowed(a, "wallets", "wallet_selisih_ledger"), false);
  assert.equal(isRejectAllowed(a, "messages", "mature_pending_ambigu"), true);
  assert.deepEqual(wildcardAllows(a).map((x) => `${x.table}:${x.reason}`), ["offers:*", "*:mature_pending_ambigu"]);
  assert.deepEqual(wildcardAllows(parseAllowReject("offers:fk_violation")), []);
});

test("groupRejects: hitungan per tabel+alasan, dedupe, tabel tak dikenal ditandai ?", () => {
  const g = groupRejects([
    { run_id: "r", source_table: "offers", source_id: "1", reason: "orphan" },
    { run_id: "r", source_table: "offers", source_id: "2", reason: "orphan" },
    { run_id: "r", source_table: "offers", source_id: "2", reason: "orphan" },
    { run_id: "r", source_table: "offers", source_id: "3", reason: "unique" },
    { run_id: "r", source_table: "ngawur", source_id: "9", reason: "orphan" },
  ]);
  const find = (t: string, r: string) => g.find((x) => x.table === t && x.reason === r);
  assert.equal(find("offers", "orphan")?.count, 2);
  assert.equal(find("offers", "unique")?.count, 1);
  assert.equal(find("?ngawur", "orphan")?.count, 1);
});

test("parseAllowReject/isRejectAllowed", () => {
  const a = parseAllowReject("offers:orphan,campaign_briefs_v2:*, wallets:fk:detail");
  assert.equal(a.length, 3);
  assert.equal(isRejectAllowed(a, "offers", "orphan"), true);
  assert.equal(isRejectAllowed(a, "offers", "unique"), false);
  assert.equal(isRejectAllowed(a, "campaign_briefs", "apa saja"), true); // ID v2 dinormalisasi
  assert.equal(isRejectAllowed(a, "wallets", "fk:detail"), true); // alasan boleh memuat ':'
  assert.equal(isRejectAllowed(a, "messages", "orphan"), false);
  assert.equal(isRejectAllowed(parseAllowReject("*:*"), "apa", "saja"), true);
  assert.deepEqual(parseAllowReject(undefined), []);
  assert.throws(() => parseAllowReject("tanpa-titik-dua"));
  assert.throws(() => parseAllowReject("tabel_ngawur:x"));
  assert.throws(() => parseAllowReject("offers:"));
});

// ---------------------------------------------------------------------------------------------
// Angka uang + arah ledger
// ---------------------------------------------------------------------------------------------

test("toBig/sumBig: presisi bigint, null/NaN = 0", () => {
  assert.equal(toBig("9007199254740993"), 9007199254740993n);
  assert.equal(toBig(15000.4), 15000n);
  assert.equal(toBig(null), 0n);
  assert.equal(toBig(undefined), 0n);
  assert.equal(toBig("abc"), 0n);
  assert.equal(toBig(Number.NaN), 0n);
  assert.equal(sumBig([1, "2", null, 3n]), 6n);
});

test("ledgerDirection: cermin private.ledger_direction (0025)", () => {
  for (const t of ["release", "refund", "withdrawal_reversal", "mature"]) assert.equal(ledgerDirection(t), 1);
  assert.equal(ledgerDirection("withdrawal"), -1);
  for (const t of ["payment", "fee", "tak-dikenal"]) assert.equal(ledgerDirection(t), 0);
});

// ---------------------------------------------------------------------------------------------
// Relasi yatim
// ---------------------------------------------------------------------------------------------

test("ORPHAN_RELATIONS: 50 relasi, sama persis dengan REL di audit-appwrite.mjs", () => {
  assert.equal(ORPHAN_RELATIONS.length, 50);
  assert.equal(new Set(ORPHAN_RELATIONS.map((r) => r.id)).size, 50);
  const audit = fs.readFileSync(path.join(here, "..", "spikes", "audit-appwrite.mjs"), "utf8");
  const block = /const REL = \[([\s\S]*?)\n\];/.exec(audit)?.[1] ?? "";
  const entries = [...block.matchAll(/\["([^"]+)",\s*"([^"]+)",\s*"([^"]+)"\]/g)].map((m) => `${m[1] === CAMPAIGN_BRIEFS_V2_ID ? "briefs_v2" : m[1]}.${m[2]}->${m[3]}`);
  assert.equal(entries.length, 50);
  // label audit (Appwrite) dipertahankan di tiap relasi; urutan dan isi harus sama.
  assert.deepEqual(
    ORPHAN_RELATIONS.map((r) => r.appwrite.replace(/ \(.*$/, "")),
    entries,
  );
});

test("orphanSql: anti-join valid; kolom teks memeriksa string kosong, uuid tidak", () => {
  const text = ORPHAN_RELATIONS.find((r) => r.table === "orders" && r.col === "offer_id")!;
  const uuid = ORPHAN_RELATIONS.find((r) => r.table === "wallets")!;
  assert.match(orphanSql(text), /t\.offer_id <> ''/);
  assert.doesNotMatch(orphanSql(uuid), /<> ''/);
  assert.match(orphanSql(uuid), /not exists \(select 1 from public\.users x where x\.id = t\.user_id\)/);
  const usersRel = ORPHAN_RELATIONS.find((r) => r.table === "users")!;
  assert.match(orphanSql(usersRel), /from auth\.users x/);
  for (const r of ORPHAN_RELATIONS) assert.match(orphanSql(r), /^with o as \(select t\.id::text/);
  assert.throws(() => ident("x; drop table users"));
  assert.throws(() => ident("Users"));
});

// ---------------------------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------------------------

test("classifyUrl: pola lama, privat, publik (host diizinkan), eksternal, teks bebas", () => {
  const allowed = ["abc.supabase.co", "127.0.0.1"];
  const old = "https://sgp.cloud.appwrite.io/v1/storage/buckets/logos/files/f1/view?project=p1";
  assert.equal(classifyUrl(old, { allowedHosts: allowed }).kind, "old");
  const priv = classifyUrl("https://app.contoh.id/api/files/uf1/url?redirect=1", { allowedHosts: allowed });
  assert.deepEqual(priv, { kind: "private", userFileId: "uf1" });
  assert.deepEqual(classifyUrl("/api/files/uf2/url", { allowedHosts: allowed }), { kind: "private", userFileId: "uf2" });
  const pub = classifyUrl("https://abc.supabase.co/storage/v1/object/public/logos/u/f.png", { allowedHosts: allowed });
  assert.equal(pub.kind, "public");
  assert.equal(classifyUrl("http://127.0.0.1:1234/x", { allowedHosts: allowed }).kind, "public");
  assert.equal(classifyUrl("https://instagram.com/akun", { allowedHosts: allowed }).kind, "external");
  assert.equal(classifyUrl("instagram.com/akun", { allowedHosts: allowed }).kind, "external");
  assert.equal(classifyUrl("ftp://abc.supabase.co/x", { allowedHosts: allowed }).kind, "external");
  assert.equal(classifyUrl("bukti berupa teks biasa", { allowedHosts: allowed, freeText: true }).kind, "text");
  // pola lama tetap terdeteksi walau kolom teks bebas
  assert.equal(classifyUrl(old, { allowedHosts: allowed, freeText: true }).kind, "old");
});

test("URL_COLUMNS: daftar kolom copy-storage + evidence", () => {
  const keys = URL_COLUMNS.map((c) => `${c.table}.${c.col}`);
  for (const k of [
    "umkm_profiles.logo_url",
    "creator_profiles.avatar_url",
    "creator_profiles.banner_url",
    "campaigns.thumbnail_url",
    "creator_portfolios.thumbnail_url",
    "creator_portfolios.portfolio_url",
    "campaign_assets.file_url",
    "deliverables.file_url",
    "ratecard_deliverable_validations.evidence_url_snapshot",
    "appeals.evidence",
  ]) {
    assert.ok(keys.includes(k), k);
  }
  assert.match("https://x/storage/buckets/b/files/f/view", new RegExp(OLD_URL_SQL_PATTERN));
});

// ---------------------------------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------------------------------

test("verdict: satu FAIL = NO-GO; WARN/SKIP-dihitung-WARN hanya NO-GO dengan --fail-on-warn", () => {
  const ok = [chk("a", "PASS"), chk("b", "SKIP")]; // SKIP biasa (tak berlaku) tidak masalah
  assert.deepEqual(verdict(ok, true), { go: true, exitCode: 0, reasons: [] });
  const oneFail = [chk("a", "PASS"), chk("b", "FAIL")];
  assert.equal(verdict(oneFail, false).exitCode, 1);
  assert.equal(verdict(oneFail, false).go, false);
  const warn = [chk("a", "WARN")];
  assert.equal(verdict(warn, false).exitCode, 0);
  assert.equal(verdict(warn, true).exitCode, 1);
  const skipWarn = [chk("f", "SKIP", { countsAsWarn: true })];
  assert.equal(verdict(skipWarn, false).exitCode, 0);
  assert.equal(verdict(skipWarn, true).exitCode, 1);
  assert.equal(tally([...ok, ...skipWarn, ...oneFail]).skipAsWarn, 1);
});

test("selected: subset cek lewat huruf awal atau ID penuh", () => {
  assert.equal(selected(undefined, "b-wallet"), true);
  assert.equal(selected([], "b-wallet"), true);
  assert.equal(selected(["b"], "b-wallet"), true);
  assert.equal(selected(["B"], "b-wallet"), true);
  assert.equal(selected(["b-wallet"], "b-wallet"), true);
  assert.equal(selected(["a"], "b-wallet"), false);
});

// ---------------------------------------------------------------------------------------------
// Redaksi PII + pembentuk laporan
// ---------------------------------------------------------------------------------------------

test("redact: email, URL, token dibuang; ID/UUID/nominal tetap", () => {
  const dirty =
    "gagal untuk budi@contoh.id di https://x.supabase.co/storage/v1/object/public/a/b.png dan postgres://u:pw@h/db token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc sk-1234567890abcdef";
  const clean = redact(dirty);
  assert.doesNotMatch(clean, /budi@contoh\.id|supabase\.co|postgres:\/\/|eyJ|sk-1234/);
  const keep = "user aaaaaaaa-0000-4000-8000-00000000000a selisih 1500000000 tabel campaign_briefs id 6ab530d00018edb50097";
  assert.equal(redact(keep), keep);
  assert.deepEqual(redactDeep({ a: ["x@y.zz", 5, null, { b: "https://h/p" }] }), { a: ["[email]", 5, null, { b: "[url]" }] });
});

test("buildReport/buildMarkdown: ringkasan GO/NO-GO, tabel cek, detail, durasi, tanpa PII", () => {
  const meta = {
    runId: "20261217T000000Z-test-local",
    target: "local",
    backend: "pg" as const,
    startedAt: "2026-12-17T00:00:00.000Z",
    finishedAt: "2026-12-17T00:00:02.000Z",
    durationMs: 2000,
    cutover: false,
    failOnWarn: false,
    allowReject: ["offers:orphan"],
    rejectsScope: "auto",
  };
  const checks: Check[] = [
    chk("a-rows", "PASS", { items: ["OK users: sumber=3 target=3 rejects=0"], ms: 12 }),
    chk("b-wallet", "FAIL", {
      expected: { ledger: "68000" },
      actual: { balanceTarget: "68001" },
      detail: "1 selisih. hubungi pii@contoh.id https://rahasia.contoh.test/x",
      items: ["SELISIH user aaaaaaaa-0000-4000-8000-00000000000a: balance=68001 ledger=68000 diff=1"],
      ms: 3,
    }),
    chk("f-storage-files", "SKIP", { countsAsWarn: true, detail: "SKIPPED (backend REST)" }),
  ];
  const r = buildReport(meta, checks);
  assert.equal(r.verdict, "NO-GO");
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.counts, { PASS: 1, FAIL: 1, WARN: 0, SKIP: 1, SKIP_COUNTED_AS_WARN: 1 });
  const md = buildMarkdown(r);
  assert.match(md, /^# Reconcile 20261217T000000Z-test-local/);
  assert.match(md, /## NO-GO {2}\(exit 1\)/);
  assert.match(md, /\| b-wallet \| Cek b-wallet \| \*\*FAIL\*\* \|/);
  assert.match(md, /SELISIH user aaaaaaaa-0000-4000-8000-00000000000a/);
  assert.match(md, /durasi 2\.0 dtk/);
  assert.match(md, /Total: 2000 ms/);
  assert.match(md, /\(dihitung WARN\)/);
  assert.doesNotMatch(md, /pii@contoh\.id|rahasia\.contoh\.test/);
  assert.doesNotMatch(JSON.stringify(r), /pii@contoh\.id|rahasia\.contoh\.test/);
  const go = buildReport({ ...meta, only: ["a"] }, [chk("a-rows", "PASS")]);
  assert.equal(go.verdict, "GO");
  assert.match(buildMarkdown(go), /SUBSET/);
});

// ---------------------------------------------------------------------------------------------
// HEAD massal (server HTTP lokal 127.0.0.1)
// ---------------------------------------------------------------------------------------------

test("headAll: 200/404, fallback GET saat HEAD 405, timeout, error tak membocorkan URL", async () => {
  const srv = await startFileServer(["/ok"]);
  try {
    const urls = [`${srv.origin}/ok`, `${srv.origin}/hilang`, `${srv.origin}/405`, `${srv.origin}/slow`, "http://127.0.0.1:1/tidak-ada"];
    const res = await headAll(urls, { concurrency: 2, timeoutMs: 300, retries: 0 });
    assert.equal(isOk(res.get(urls[0])), true);
    assert.equal(res.get(urls[1])?.status, 404);
    assert.equal(isOk(res.get(urls[2])), true, "HEAD 405 -> GET rentang 1 byte");
    assert.equal(res.get(urls[3])?.status, null);
    assert.equal(res.get(urls[4])?.status, null);
    for (const u of urls) assert.doesNotMatch(describeHead(res.get(u)), /127\.0\.0\.1|http/);
    assert.ok(srv.hits.includes("HEAD /ok"));
    assert.ok(!srv.hits.includes("GET /ok"), "memakai HEAD, bukan GET");
  } finally {
    await srv.close();
  }
});

test("headAll: retry untuk 5xx dan URL sama hanya di-HEAD sekali", async () => {
  let n = 0;
  const fake = (async () => {
    n++;
    return new Response(null, { status: n === 1 ? 503 : 200 });
  }) as unknown as typeof fetch;
  const res = await headAll(["http://x.test/a", "http://x.test/a"], { fetch: fake, retries: 1 });
  assert.equal(res.size, 1);
  assert.equal(res.get("http://x.test/a")?.status, 200);
  assert.equal(n, 2);
});
