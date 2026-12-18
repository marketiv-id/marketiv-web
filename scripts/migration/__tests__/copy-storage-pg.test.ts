/**
 * Uji integrasi copy-storage di Postgres LOKAL (local-pg, skema migration asli + shim storage).
 * Dilewati otomatis bila SUPABASE_STAGING_DB_URL kosong. Hanya localhost (assertDbUrl local).
 * Fixture dibuat lewat SQL dengan ID berawalan `i4-` dan dibersihkan di akhir.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import pg from "pg";

import { PgDb, PgStoragePort, URL_COLUMNS } from "../lib/copy-storage-ports.ts";
import { runCopyStorage, type CopyStorageOptions } from "../lib/copy-storage-run.ts";
import { EXIT, GuardError } from "../lib/exit.ts";
import { assertDbUrl } from "../lib/guard.ts";
import { OLD_URL_SQL_PATTERN } from "../lib/storage-url.ts";
import { APP, oldUrl, sha, SUPA, tmpRun, writeExport } from "./copy-storage-mock.ts";

const DB_URL = process.env.SUPABASE_STAGING_DB_URL;
const U1 = "a4a4a4a4-0000-4000-8000-000000000001";
const U2 = "a4a4a4a4-0000-4000-8000-000000000002";
const U3 = "a4a4a4a4-0000-4000-8000-000000000003";
const pdf = Buffer.from("%PDF-1.4 isi-kontrak-integrasi");

const opts = { skip: DB_URL ? false : "SUPABASE_STAGING_DB_URL kosong (uji integrasi dilewati)" };

async function withDb(fn: (pool: pg.Pool, root: string, tmp: ReturnType<typeof tmpRun>) => Promise<void>): Promise<void> {
  assertDbUrl({ target: "local", dbUrl: DB_URL as string });
  const pool = new pg.Pool({ connectionString: DB_URL, max: 4 });
  const tmp = tmpRun();
  const root = path.join(tmp.base, "local-storage");
  const admin = await pool.connect();
  try {
    await admin.query("set session_replication_role = replica"); // fixture minimal tanpa rantai FK order/paket
    await cleanup(admin);
    await fixture(admin);
    await fn(pool, root, tmp);
  } finally {
    await cleanup(admin).catch(() => undefined);
    admin.release();
    await pool.end();
    tmp.cleanup();
  }
}

async function cleanup(c: pg.PoolClient): Promise<void> {
  const q = (s: string, v: unknown[] = []) => c.query(s, v);
  for (const t of ["ratecard_deliverable_validations", "deliverables", "appeals", "campaign_assets", "creator_portfolios", "campaigns", "creator_profiles", "umkm_profiles", "user_files"]) {
    await q(`delete from public.${t} where id like 'i4-%'`);
  }
  await q("delete from storage.objects where name like 'a4a4a4a4-%'");
  await q("delete from public.legacy_user_map where legacy_user_id like 'i4-%'");
  await q("delete from public.migration_rejects where run_id like '%-test-local'");
  await q("delete from public.users where id = any($1::uuid[])", [[U1, U2, U3]]);
  await q("delete from auth.users where id = any($1::uuid[])", [[U1, U2, U3]]);
}

async function fixture(c: pg.PoolClient): Promise<void> {
  const q = (s: string, v: unknown[] = []) => c.query(s, v);
  for (const [i, id] of [U1, U2, U3].entries()) {
    await q("insert into auth.users (id) values ($1)", [id]);
    await q("insert into public.users (id, role, email) values ($1, $2, $3)", [id, i === 0 ? "umkm" : "creator", `i4-user${i}@contoh.test`]);
    await q("insert into public.legacy_user_map (legacy_user_id, user_id) values ($1, $2)", [`i4-legacy${i + 1}`, id]);
  }
  await q("insert into public.user_files (id, user_id, storage_file_id, bucket_id, file_name, mime_type, size_bytes, status) values " +
    "('i4-ufc2', $1, 'i4c2', 'campaign-assets', 'kontrak.pdf', 'application/pdf', $3, 'active')," +
    "('i4-ufd1', $1, 'i4d1', 'deliverables', 'hasil.mp4', 'video/mp4', 10, 'active')," +
    "('i4-ufyatim', $1, 'i4tak-ada', 'user-files', 'x.pdf', 'application/pdf', 10, 'active')," +
    "('i4-ufdel', $1, 'i4dihapus', 'user-files', 'y.pdf', 'application/pdf', 10, 'deleted')," +
    "('i4-uffe1', $2, 'i4fe1', 'fraud-evidence', 'b.pdf', 'application/pdf', 10, 'active')", [U2, U3, pdf.length]);
  await q("insert into public.umkm_profiles (id, user_id, business_name, logo_url) values ('i4-p1', $1, 'Toko Uji', $2)", [U1, oldUrl("logos", "i4l1")]);
  await q("insert into public.creator_profiles (id, user_id, display_name, avatar_url, banner_url) values ('i4-cp1', $1, 'Kreator Uji', $2, $3)", [U2, oldUrl("avatars", "i4a1", "preview"), oldUrl("creator-banners", "i4b1", "download", null)]);
  await q("insert into public.campaigns (id, umkm_id, title, category, type, thumbnail_url) values ('i4-k1', $1, 'Kampanye', 'kuliner', 'ugc', $2), ('i4-k2', $1, 'Kampanye 2', 'kuliner', 'ugc', $3), ('i4-k3', $1, 'Kampanye 3', 'kuliner', 'ugc', '')", [U1, oldUrl("campaign-assets", "i4c1"), oldUrl("campaign-assets", "i4c2")]);
  await q("insert into public.creator_portfolios (id, creator_id, title, thumbnail_url, portfolio_url) values ('i4-pf1', $1, 'Portofolio', $2, $3)", [U2, oldUrl("portfolios", "i4pf1"), "https://www.tiktok.com/@kreator/video/1"]);
  await q("insert into public.campaign_assets (id, campaign_id, source, type, file_url) values ('i4-ca1', 'i4-k1', 'external', 'link', 'https://drive.google.com/file/d/xyz/view'), ('i4-ca2', 'i4-k1', 'storage', 'image', $1)", [oldUrl("campaign-assets", "i4c1", "download")]);
  await q("insert into public.deliverables (id, order_id, source, file_url, file_id) values ('i4-dl1', 'i4-order', 'storage', $1, 'i4-ufd1'), ('i4-dl2', 'i4-order', 'storage', $2, 'i4d1'), ('i4-dl3', 'i4-order', 'external_url', 'https://example.com/hasil', null)", [oldUrl("deliverables", "i4d1"), oldUrl("deliverables", "i4d1", "download")]);
  await q("insert into public.ratecard_deliverable_validations (id, deliverable_id, order_id, deliverable_version, source_snapshot, evidence_url_snapshot, status, reviewed_by) values ('i4-v1', 'i4-dl1', 'i4-order', 1, 'storage', $1, 'valid', $2)", [oldUrl("deliverables", "i4d1"), U1]);
  await q("insert into public.appeals (id, user_id, action_ref, reason, evidence, deadline_at, sla_decided_at) values ('i4-ap1', $1, 'ref', 'alasan', $2, now(), now())", [U2, `bukti ${oldUrl("fraud-evidence", "i4fe1", "view")}, mohon ditinjau`]);
}

/** Snapshot seluruh baris fixture (termasuk updated_at) untuk membuktikan run kedua tidak mengubah apa pun. */
async function snapshot(pool: pg.Pool): Promise<string> {
  const out: Record<string, unknown> = {};
  for (const t of ["user_files", "umkm_profiles", "creator_profiles", "campaigns", "creator_portfolios", "campaign_assets", "deliverables", "ratecard_deliverable_validations", "appeals"]) {
    out[t] = (await pool.query(`select * from public.${t} where id like 'i4-%' order by id`)).rows;
  }
  out.objects = (await pool.query("select bucket_id, name, metadata from storage.objects where name like 'a4a4a4a4-%' order by bucket_id, name")).rows;
  return JSON.stringify(out);
}

async function residual(pool: pg.Pool): Promise<number> {
  let n = 0;
  for (const s of URL_COLUMNS) {
    const r = await pool.query(`select count(*)::int as n from public.${s.table} where ${s.column} ~ $1`, [OLD_URL_SQL_PATTERN]);
    n += r.rows[0].n;
  }
  return n;
}

function exportFixture(tmp: ReturnType<typeof tmpRun>): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>();
  const f = (id: string, extra: Record<string, unknown> = {}) => {
    const content = Buffer.from(`isi-integrasi-${id}`);
    blobs.set(id, content);
    return { id, content, owner: "i4-legacy1", ...extra };
  };
  writeExport(tmp.run, {
    logos: [f("i4l1")],
    avatars: [f("i4a1", { owner: "i4-legacy2", mime: "image/jpeg", name: "a.jpg" })],
    "creator-banners": [f("i4b1", { owner: "i4-legacy2" })],
    portfolios: [f("i4pf1", { owner: "i4-legacy2" })],
    "campaign-assets": [f("i4c1"), { id: "i4c2", name: "kontrak.pdf", mime: "application/pdf", content: pdf, owner: "i4-legacy2" }],
    deliverables: [f("i4d1", { owner: "i4-legacy2", mime: "video/mp4", name: "h.mp4" })],
    "fraud-evidence": [f("i4fe1", { owner: "i4-legacy3", mime: "application/pdf", name: "b.pdf" })],
    "user-files": [{ id: "i4tak-terdaftar", owner: null, mime: "application/pdf", name: "z.pdf" }],
  });
  return blobs;
}

const base = (tmp: ReturnType<typeof tmpRun>): CopyStorageOptions => ({
  run: tmp.run,
  kind: "test",
  target: "local",
  phase: "all",
  dryRun: false,
  resume: false,
  concurrency: 4,
  allowReject: [],
  supabaseUrl: SUPA,
  appOrigin: APP,
  retry: { attempts: 2, baseMs: 1 },
  echo: false,
  // file tanpa owner = reject yang memang diharapkan di fixture
});

test("integrasi pg: upload + rewrite memetakan semuanya, tidak ada pola lama, run kedua tidak mengubah apa pun", opts, async () => {
  await withDb(async (pool, root, tmp) => {
    exportFixture(tmp);
    const db = new PgDb(pool);
    const storage = new PgStoragePort(pool, root, "local");
    const allow = ["owner_tidak_diketahui", "user_files_tanpa_file_terupload", "deliverable_file_id_tanpa_user_files"];

    const r1 = await runCopyStorage({ db, storage }, { ...base(tmp), allowReject: allow });
    assert.equal(r1.exitCode, EXIT.OK);
    assert.equal(r1.upload?.uploaded, 8);
    assert.equal(r1.upload?.rejected, 1); // user-files/i4tak-terdaftar: owner tak diketahui
    assert.equal(r1.upload?.movedToPrivate, 1);
    assert.equal(r1.rewrite?.residualTotal, 0);
    assert.equal(await residual(pool), 0, "sisa pola lama di DB harus 0");

    // Objek + blob lokal: HEAD/ukuran terukur.
    const objs = await pool.query("select bucket_id, name, (metadata->>'size')::int as size, metadata->>'mimetype' as mime from storage.objects where name like 'a4a4a4a4-%' order by bucket_id, name");
    assert.equal(objs.rows.length, 8);
    const c2 = objs.rows.find((o) => o.name === `${U2}/i4c2.pdf`);
    assert.equal(c2?.bucket_id, "user-files", "privat nyasar pindah ke user-files");
    assert.equal(c2?.mime, "application/pdf");
    assert.equal(fs.readFileSync(path.join(root, "user-files", U2, "i4c2.pdf")).toString(), pdf.toString());
    assert.equal(sha(fs.readFileSync(path.join(root, "logos", U1, "i4l1.png"))), sha(Buffer.from("isi-integrasi-i4l1")));
    assert.deepEqual(await storage.head("logos", `${U1}/i4l1.png`), { size: Buffer.from("isi-integrasi-i4l1").length });
    assert.equal(await storage.head("logos", `${U1}/tidak-ada.png`), null);

    // user_files + deliverables
    const uf = await pool.query("select id, storage_file_id, bucket_id from public.user_files where id like 'i4-%' order by id");
    const ufm = Object.fromEntries(uf.rows.map((x) => [x.id, [x.storage_file_id, x.bucket_id]]));
    assert.deepEqual(ufm["i4-ufc2"], [`${U2}/i4c2.pdf`, "user-files"]);
    assert.deepEqual(ufm["i4-ufd1"], [`${U2}/i4d1.mp4`, "deliverables"]);
    assert.deepEqual(ufm["i4-ufyatim"], ["i4tak-ada", "user-files"], "yatim dibiarkan (di-reject)");
    assert.deepEqual(ufm["i4-ufdel"], ["i4dihapus", "user-files"], "deleted dilewati");
    const dl = await pool.query("select id, file_id, file_url from public.deliverables where id like 'i4-%' order by id");
    assert.equal(dl.rows[0].file_id, "i4-ufd1");
    assert.equal(dl.rows[1].file_id, "i4-ufd1", "file_id berisi ID storage lama dipetakan ke user_files.id");
    assert.equal(dl.rows[0].file_url, `${APP}/api/files/i4-ufd1/url?redirect=1`);
    assert.equal(dl.rows[2].file_url, "https://example.com/hasil");

    // URL: publik vs privat vs eksternal
    const one = async (sql: string): Promise<string> => (await pool.query(sql)).rows[0].v;
    assert.equal(await one("select logo_url v from public.umkm_profiles where id='i4-p1'"), `${SUPA}/storage/v1/object/public/logos/${U1}/i4l1.png`);
    assert.equal(await one("select avatar_url v from public.creator_profiles where id='i4-cp1'"), `${SUPA}/storage/v1/object/public/avatars/${U2}/i4a1.jpg`);
    assert.equal(await one("select thumbnail_url v from public.campaigns where id='i4-k2'"), `${APP}/api/files/i4-ufc2/url?redirect=1`);
    assert.equal(await one("select portfolio_url v from public.creator_portfolios where id='i4-pf1'"), "https://www.tiktok.com/@kreator/video/1");
    assert.equal(await one("select file_url v from public.campaign_assets where id='i4-ca1'"), "https://drive.google.com/file/d/xyz/view");
    assert.equal(await one("select thumbnail_url v from public.campaigns where id='i4-k3'"), "");
    const ap = await one("select evidence v from public.appeals where id='i4-ap1'");
    assert.ok(ap.startsWith("bukti ") && ap.endsWith(", mohon ditinjau") && !ap.includes("/storage/buckets/"), "teks sekitar URL dipertahankan");
    assert.ok(ap.includes(`${APP}/api/files/i4-uffe1/url?redirect=1`), "evidence fraud-evidence -> referensi privat");
    assert.deepEqual(ufm["i4-uffe1"], [`${U3}/i4fe1.pdf`, "fraud-evidence"]);

    // run kedua: tidak ada perubahan apa pun (termasuk updated_at)
    const before = await snapshot(pool);
    const r2 = await runCopyStorage({ db, storage }, { ...base(tmp), allowReject: allow });
    assert.equal(r2.upload?.uploaded, 0);
    assert.equal(r2.upload?.skipped, 8);
    assert.equal(r2.rewrite?.urlsRewritten, 0);
    assert.equal(r2.rewrite?.userFilesRemapped, 0);
    assert.equal(r2.rewrite?.deliverableFileIdsRemapped, 0);
    assert.equal(await snapshot(pool), before);
    assert.equal(await residual(pool), 0);
  });
});

test("integrasi pg: reject tercatat di migration_rejects (run_id, tanpa URL) dan exit 1", opts, async () => {
  await withDb(async (pool, root, tmp) => {
    exportFixture(tmp);
    const db = new PgDb(pool);
    const storage = new PgStoragePort(pool, root, "local");
    // Hapus registry file fraud-evidence: URL bukti privat jadi tak bisa dirujuk => reject (bukan crash).
    await pool.query("delete from public.user_files where id = 'i4-uffe1'");
    const r = await runCopyStorage({ db, storage }, base(tmp));
    assert.equal(r.exitCode, EXIT.REJECTS);
    const rej = await pool.query("select source_table, source_id, reason, detail from public.migration_rejects where run_id = $1 order by source_table, source_id, reason", [tmp.run.runId]);
    const reasons = rej.rows.map((x) => `${x.source_table}|${x.reason}`);
    assert.ok(reasons.includes("storage/user-files|owner_tidak_diketahui"));
    assert.ok(reasons.includes("copy-storage/user_files.storage_file_id|user_files_tanpa_file_terupload"));
    assert.ok(reasons.includes("copy-storage/appeals.evidence|file_privat_tanpa_user_files"), reasons.join(","));
    assert.ok(!JSON.stringify(rej.rows).includes("http"));
    // idempoten: run kedua tidak menambah baris (unique run/source/reason)
    const n1 = rej.rows.length;
    await runCopyStorage({ db, storage }, base(tmp));
    const n2 = (await pool.query("select count(*)::int n from public.migration_rejects where run_id = $1", [tmp.run.runId])).rows[0].n;
    assert.equal(n2, n1);
    // URL yang di-reject tetap utuh (tak ada UPDATE parsial)
    const ap = (await pool.query("select evidence from public.appeals where id='i4-ap1'")).rows[0].evidence as string;
    assert.ok(ap.includes("/storage/buckets/fraud-evidence/files/i4fe1/view"));
    // exit 1 tetap, karena rejects ada di luar allow-list
    assert.equal(r.rewrite?.residualUnexplained, 0);
  });
});

test("integrasi pg: size_mismatch bila blob tujuan beda ukuran (HEAD dari berkas lokal)", opts, async () => {
  await withDb(async (pool, root, tmp) => {
    exportFixture(tmp);
    const db = new PgDb(pool);
    const storage = new PgStoragePort(pool, root, "local");
    await runCopyStorage({ db, storage }, { ...base(tmp), phase: "upload" });
    fs.appendFileSync(path.join(root, "logos", U1, "i4l1.png"), "tambahan"); // objek tujuan "berubah"
    const r = await runCopyStorage({ db, storage }, { ...base(tmp), phase: "upload" });
    assert.equal(r.upload?.rejectsByReason.size_mismatch, 1);
    assert.equal(r.upload?.uploaded, 0);
  });
});

test("PgStoragePort hanya untuk target local; path berbahaya ditolak", opts, async () => {
  const pool = new pg.Pool({ connectionString: DB_URL, max: 1 });
  try {
    assert.throws(() => new PgStoragePort(pool, "/tmp/x", "staging"), GuardError);
    const s = new PgStoragePort(pool, "/tmp/local-storage-uji", "local");
    await assert.rejects(() => s.head("logos", "../../etc/passwd"));
    await assert.rejects(() => s.head("logos", "a/b/c.png"));
    await assert.rejects(() => s.head("bukan-bucket", `${U1}/a.png`));
  } finally {
    await pool.end();
  }
});

// ---------------------------------------------------------------------------------------------
// CLI (proses sungguhan): kabel flag/env/guard + exit code kontrak
// ---------------------------------------------------------------------------------------------

const SCRIPT = path.resolve(import.meta.dirname, "..", "copy-storage.ts");

function cli(args: string[], env: Record<string, string>): { code: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", ...env },
    timeout: 60_000,
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("CLI: local + pg (PgStoragePort) end-to-end, exit code, tanpa kebocoran URL di stdout/stderr", opts, async () => {
  await withDb(async (pool, _root, tmp) => {
    exportFixture(tmp);
    const env = {
      SUPABASE_STAGING_DB_URL: DB_URL as string,
      SUPABASE_URL: "http://127.0.0.1:54321",
      MIGRATION_DATA_ROOT: tmp.base,
    };
    const args = ["--target", "local", "--run-dir", tmp.run.root, "--allow-reject", "owner_tidak_diketahui,user_files_tanpa_file_terupload"];

    // APP_ORIGIN tak diset + ada URL privat => exit 5, tak ada yang ditulis.
    const noApp = cli(args, env);
    assert.equal(noApp.code, EXIT.PREREQ, noApp.stderr);
    assert.ok((await residual(pool)) > 0);

    const ok = cli(args, { ...env, APP_ORIGIN: APP });
    assert.equal(ok.code, EXIT.OK, ok.stderr);
    const out = JSON.parse(ok.stdout) as { exitCode: number; upload: { uploaded: number }; rewrite: { residualTotal: number } };
    assert.equal(out.exitCode, 0);
    assert.equal(out.upload.uploaded, 8);
    assert.equal(out.rewrite.residualTotal, 0);
    assert.equal(await residual(pool), 0);
    assert.ok(fs.existsSync(path.join(tmp.base, "local-storage", "user-files", U2, "i4c2.pdf")));
    for (const s of [ok.stderr, ok.stdout, noApp.stderr]) assert.ok(!s.includes("/storage/buckets/") && !s.includes("@contoh.test"));

    // dry-run setelah selesai: semua skipped, exit 0
    const dry = cli([...args, "--dry-run"], { ...env, APP_ORIGIN: APP });
    assert.equal(dry.code, EXIT.OK, dry.stderr);
    assert.equal((JSON.parse(dry.stdout) as { upload: { skipped: number } }).upload.skipped, 8);
  });
});

test("CLI: flag salah => exit 2; prod dengan env lokal tercampur / staging tanpa ref terpin => exit 3", opts, () => {
  const env = { SUPABASE_STAGING_DB_URL: DB_URL as string, SUPABASE_URL: "http://127.0.0.1:54321" };
  assert.equal(cli(["--target", "production", "--run-dir", "/tmp/x"], env).code, EXIT.USAGE);
  assert.equal(cli(["--target", "prod", "--run-dir", "/tmp/x"], env).code, EXIT.GUARD); // env lokal (SUPABASE_URL/DB) tercampur di prod
  assert.equal(cli(["--target", "local", "--phase", "ngawur", "--run-dir", "/tmp/x"], env).code, EXIT.USAGE);
  assert.equal(cli(["--target", "local", "--storage", "pg", "--bogus"], env).code, EXIT.USAGE);
  // staging: ref terpin tak ada => guard (3), tanpa koneksi apa pun.
  const g = cli(["--target", "staging", "--run-dir", "/tmp/x", "--confirm-ref", "abc"], { ...env, SUPABASE_SERVICE_ROLE_KEY: "uji" });
  assert.equal(g.code, EXIT.GUARD, g.stderr);
});
