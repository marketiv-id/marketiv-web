/**
 * Uji integrasi reconcile di Postgres lokal (harness local-pg). Skip otomatis bila SUPABASE_STAGING_DB_URL
 * kosong atau tidak menunjuk localhost (uji ini MENGOSONGKAN tabel). Jalankan:
 *   export SUPABASE_STAGING_DB_URL=$(local-pg.sh url)   # cluster lokal sendiri
 *   npm test
 * Server HEAD = server HTTP lokal 127.0.0.1 buatan uji. Tidak ada jaringan Appwrite/Supabase.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { ledgerDirection } from "../lib/reconcile-core.ts";
import { pgDb, restDb } from "../lib/reconcile-data.ts";
import { runReconcile, type ReconcileResult } from "../lib/reconcile-run.ts";
import type { Check, Db } from "../lib/reconcile-types.ts";
import { readJson } from "../lib/manifest.ts";
import { tmpRun } from "./export-mock.ts";
import {
  editManifest,
  localDbUrl,
  pgBackedRest,
  PII,
  PRIVATE_SIGNED_PATH,
  resetAndSeed,
  SERVED_PATHS,
  startFileServer,
  U_A,
  U_B,
  U_D,
  writeExport,
  writeStorageManifest,
  type ExportOverrides,
  type FileServer,
} from "./reconcile-fixture.ts";

const URL_DB = localDbUrl();
const SKIP = URL_DB ? false : "SUPABASE_STAGING_DB_URL tidak diset / bukan localhost";
const here = path.dirname(fileURLToPath(import.meta.url));
const MIG_DIR = path.join(here, "..");

let pool: pg.Pool;
let lockClient: pg.PoolClient;
let srv: FileServer;

before(async () => {
  if (SKIP) return;
  pool = new pg.Pool({ connectionString: URL_DB as string, max: 4 });
  // Satu pemegang DB pada satu waktu (uji lain yang mengosongkan tabel tidak boleh berbarengan).
  lockClient = await pool.connect();
  await lockClient.query("select pg_advisory_lock(9000001)");
  srv = await startFileServer([...SERVED_PATHS, PRIVATE_SIGNED_PATH]);
});

after(async () => {
  if (SKIP) return;
  await srv.close();
  await lockClient.query("select pg_advisory_unlock(9000001)");
  lockClient.release();
  await pool.end();
});

interface Scenario {
  exportOverrides?: ExportOverrides;
  /** Ubah DB setelah seed. */
  mutate?: (p: pg.Pool) => Promise<void>;
  /** Ubah run-dir setelah export tiruan ditulis. */
  mutateRun?: (run: ReturnType<typeof tmpRun>["run"]) => void;
  backend?: "pg" | "rest";
  cutover?: boolean;
  failOnWarn?: boolean;
  allowReject?: string[];
  rejectsScope?: string;
  only?: string[];
  signedCheck?: boolean;
  signUrl?: (bucket: string, userId: string, fileId: string) => Promise<string | null>;
  dryRun?: boolean;
}

async function scenario(s: Scenario = {}): Promise<{ res: ReconcileResult; by: (id: string) => Check; run: ReturnType<typeof tmpRun>["run"]; cleanup: () => void }> {
  await resetAndSeed(pool, srv.origin);
  srv.hits.length = 0;
  const t = tmpRun();
  await writeExport(t.run, pool, s.exportOverrides);
  await s.mutate?.(pool);
  s.mutateRun?.(t.run);
  const db: Db = s.backend === "rest" ? restDb(pgBackedRest(pool)) : pgDb(pool);
  const res = await runReconcile({
    run: t.run,
    kind: "test",
    targetName: "local",
    db,
    cutover: s.cutover ?? false,
    failOnWarn: s.failOnWarn ?? false,
    allowReject: s.allowReject ?? [],
    rejectsScope: s.rejectsScope ?? "auto",
    only: s.only,
    allowedHosts: ["127.0.0.1"],
    signedCheck: s.signedCheck ?? false,
    signUrl: s.signUrl,
    headTimeoutMs: 2000,
    dryRun: s.dryRun,
  });
  const by = (id: string): Check => {
    const c = res.report.checks.find((x) => x.id === id);
    assert.ok(c, `cek ${id} ada`);
    return c;
  };
  return { res, by, run: t.run, cleanup: t.cleanup };
}

const statuses = (r: ReconcileResult): Record<string, string> => Object.fromEntries(r.report.checks.map((c) => [c.id, c.status]));
const text = (c: Check): string => [c.detail, ...(c.items ?? [])].join("\n");

// ---------------------------------------------------------------------------------------------

test("GO: dataset konsisten -> semua cek PASS, exit 0, laporan md+json, tanpa PII, HEAD (bukan GET)", { skip: SKIP }, async () => {
  const { res, by, run, cleanup } = await scenario();
  try {
    assert.deepEqual(statuses(res), {
      "a-rows": "PASS",
      "b-wallet": "PASS",
      "c-escrow-held": "PASS",
      "d-payments-paid": "PASS",
      "e-withdrawals-open": "PASS",
      "f-storage-files": "PASS",
      "g-urls": "PASS",
      "h-orphans": "PASS",
      "i-cutover-preflight": "PASS",
      "j-rejects": "PASS",
      "k-health": "PASS",
    });
    assert.equal(res.exitCode, 0);
    assert.equal(res.report.verdict, "GO");
    // gabungan campaign_briefs v1+v2 dan selisih Auth-users (A5) dijelaskan, bukan dilewati
    assert.match(text(by("a-rows")), /campaign_briefs: sumber=2 target=1 rejects=0 gabungan=1/);
    assert.match(text(by("a-rows")), /auth tanpa baris users: sumber=1 target=1 .*leg-D/);
    assert.match(text(by("a-rows")), /SKIP otp_rate_limits: sengaja tidak dimigrasi/);
    assert.match(text(by("a-rows")), /SKIP admin_actions: .*tidak ada padanan/);
    assert.match(text(by("h-orphans")), /52 relasi diperiksa/);
    assert.match(text(by("g-urls")), /2\/2 URL publik lolos HEAD 2xx; 1 URL eksternal dilewati/);
    assert.match(text(by("g-urls")), /hanya diverifikasi keberadaan baris user_files/);
    // HEAD ke server lokal, tidak pernah GET, hanya ke path file milik tujuan
    assert.deepEqual([...new Set(srv.hits)].sort(), [`HEAD ${"/storage/v1/object/public/campaign-assets/cccccccc-0000-4000-8000-00000000000c/t1.png"}`, `HEAD ${"/storage/v1/object/public/logos/aaaaaaaa-0000-4000-8000-00000000000a/l1.png"}`].sort());
    // berkas laporan
    assert.ok(res.mdPath && /reports\/reconcile-\d{8}T\d{6}Z\.md$/.test(res.mdPath));
    assert.ok(res.jsonPath && fs.existsSync(res.jsonPath));
    const md = fs.readFileSync(res.mdPath as string, "utf8");
    assert.match(md, /## GO {2}\(exit 0\)/);
    assert.match(md, /\| a-rows \|/);
    const json = JSON.parse(fs.readFileSync(res.jsonPath as string, "utf8"));
    assert.equal(json.verdict, "GO");
    assert.equal(json.checks.length, 11);
    assert.equal(fs.statSync(res.mdPath as string).mode & 0o777, 0o600);
    // PII tidak boleh ada di laporan maupun run.json
    for (const file of [res.mdPath as string, res.jsonPath as string, run.p("run.json")]) {
      const s = fs.readFileSync(file, "utf8");
      for (const v of [PII.email, PII.bankAccount, PII.holder, PII.host, "127.0.0.1", "b@contoh-pii.test", "HASH-RAHASIA"]) assert.ok(!s.includes(v), `${path.basename(file)} memuat PII/URL: ${v}`);
    }
    const step = readJson<{ steps: { reconcile?: { status: string; exitCode: number } } }>(run.p("run.json"));
    assert.equal(step?.steps.reconcile?.status, "done");
    assert.equal(step?.steps.reconcile?.exitCode, 0);
  } finally {
    cleanup();
  }
});

test("NO-GO: saldo wallet dirusak (+1) -> (b) FAIL dengan user terkait, exit 1", { skip: SKIP }, async () => {
  const { res, by, cleanup } = await scenario({ mutate: async (p) => void (await p.query(`update public.wallets set balance = balance + 1 where user_id = '${U_B}'`)) });
  try {
    assert.equal(res.exitCode, 1);
    assert.equal(res.report.verdict, "NO-GO");
    const b = by("b-wallet");
    assert.equal(b.status, "FAIL");
    const t = text(b);
    assert.match(t, new RegExp(`SELISIH user ${U_B}: balance=68001 ledger=68000 diff=1`));
    assert.match(t, /finance_reconciliation diff<>0: 1 baris/);
    assert.match(t, /Σ balance sumber=68000 != target=68001/);
    assert.deepEqual((b.actual as Record<string, unknown>).userSelisih, 1);
    // cek lain tidak ikut rusak
    for (const id of ["a-rows", "c-escrow-held", "d-payments-paid", "e-withdrawals-open", "g-urls", "h-orphans"]) assert.equal(by(id).status, "PASS", id);
    const md = fs.readFileSync(res.mdPath as string, "utf8");
    assert.match(md, /## NO-GO/);
    assert.ok(md.includes(U_B));
  } finally {
    cleanup();
  }
});

test("NO-GO: user punya transactions tetapi tidak punya wallet -> (b) FAIL", { skip: SKIP }, async () => {
  const { by, res, cleanup } = await scenario({ mutate: async (p) => void (await p.query(`delete from public.wallets where user_id = '${U_B}'`)) });
  try {
    assert.equal(res.exitCode, 1);
    assert.match(text(by("b-wallet")), new RegExp(`SELISIH user ${U_B}: punya transactions tetapi tidak punya wallet`));
    assert.equal(by("a-rows").status, "FAIL", "wallet sumber 3, target 2");
  } finally {
    cleanup();
  }
});

test("NO-GO: URL publik 404 -> (g) FAIL (tabel.kolom + id + kode status, tanpa URL)", { skip: SKIP }, async () => {
  const { res, by, cleanup } = await scenario({
    mutate: async (p) => void (await p.query(`update public.umkm_profiles set logo_url = '${srv.origin}/hilang.png' where user_id = '${U_A}'`)),
  });
  try {
    assert.equal(res.exitCode, 1);
    const g = by("g-urls");
    assert.equal(g.status, "FAIL");
    const row = (await pool.query(`select id from public.umkm_profiles where user_id = '${U_A}'`)).rows[0].id as string;
    assert.match(text(g), new RegExp(`SELISIH umkm_profiles\\.logo_url ${row}: HEAD 404`));
    assert.deepEqual((g.actual as Record<string, unknown>).headGagal, 1);
    const all = fs.readFileSync(res.mdPath as string, "utf8") + fs.readFileSync(res.jsonPath as string, "utf8");
    assert.ok(!all.includes("hilang.png") && !all.includes("127.0.0.1"), "URL tidak dicetak");
    for (const id of ["a-rows", "b-wallet", "h-orphans"]) assert.equal(by(id).status, "PASS", id);
  } finally {
    cleanup();
  }
});

test("NO-GO: sisa pola URL Appwrite lama -> (g) FAIL dan URL itu TIDAK di-fetch", { skip: SKIP }, async () => {
  const old = "https://sgp.cloud.appwrite.io/v1/storage/buckets/campaign-assets/files/f9/view?project=p";
  const { res, by, cleanup } = await scenario({ mutate: async (p) => void (await p.query(`update public.campaigns set thumbnail_url = '${old}' where id = 'c1'`)) });
  try {
    assert.equal(res.exitCode, 1);
    const g = by("g-urls");
    assert.equal(g.status, "FAIL");
    assert.match(text(g), /SELISIH campaigns\.thumbnail_url c1: sisa pola URL Appwrite lama/);
    assert.deepEqual((g.actual as Record<string, unknown>).polaLama, 1);
    assert.ok(!srv.hits.some((h) => h.includes("appwrite")), "tidak ada fetch ke URL lama");
    assert.ok(!fs.readFileSync(res.mdPath as string, "utf8").includes("appwrite.io"));
  } finally {
    cleanup();
  }
});

test("URL privat: default hanya cek baris user_files; baris hilang = FAIL; signed check lewat signUrl", { skip: SKIP }, async () => {
  // baris user_files tak ada -> FAIL
  const missing = await scenario({ mutate: async (p) => void (await p.query(`update public.deliverables set file_url = '/api/files/ufX/url?redirect=1' where id = 'd1'`)) });
  try {
    assert.equal(missing.by("g-urls").status, "FAIL");
    assert.match(text(missing.by("g-urls")), /deliverables\.file_url d1: baris user_files ufX tidak ada/);
  } finally {
    missing.cleanup();
  }
  // signed check: signUrl -> URL server lokal 200
  const calls: string[] = [];
  const ok = await scenario({
    signedCheck: true,
    signUrl: async (bucket, userId, fileId) => {
      calls.push(`${bucket}|${userId}|${fileId}`);
      return `${srv.origin}${PRIVATE_SIGNED_PATH}`;
    },
  });
  try {
    assert.equal(ok.by("g-urls").status, "PASS");
    assert.deepEqual(calls, [`deliverables|${U_A}|${U_A}/f1.png`]);
    assert.match(text(ok.by("g-urls")), /privat: 1\/1 lolos HEAD lewat signed URL/);
  } finally {
    ok.cleanup();
  }
  // signed check: objek tak ditemukan -> FAIL; 404 -> FAIL
  const nf = await scenario({ signedCheck: true, signUrl: async () => null });
  try {
    assert.equal(nf.by("g-urls").status, "FAIL");
    assert.match(text(nf.by("g-urls")), /objek privat tidak ditemukan di Storage/);
  } finally {
    nf.cleanup();
  }
  const r404 = await scenario({ signedCheck: true, signUrl: async () => `${srv.origin}/sign-404` });
  try {
    assert.match(text(r404.by("g-urls")), /deliverables\.file_url d1: HEAD signed 404/);
  } finally {
    r404.cleanup();
  }
});

test("NO-GO: satu baris sumber hilang di manifest -> (a) FAIL; baris target hilang -> FAIL; dijelaskan reject -> PASS", { skip: SKIP }, async () => {
  // 1) manifest dikurangi satu baris
  const m = await scenario({ mutateRun: (run) => editManifest(run, (x) => (x.tables.campaigns.rows -= 1)) });
  try {
    assert.equal(m.res.exitCode, 1);
    assert.equal(m.by("a-rows").status, "FAIL");
    assert.match(text(m.by("a-rows")), /SELISIH campaigns: sumber=0 target=1 rejects=0 selisih=-1/);
  } finally {
    m.cleanup();
  }
  // 2) satu baris sumber tak sampai ke target (tanpa reject) -> FAIL
  const lost = await scenario({ exportOverrides: { extraRows: { campaigns: 1 } } });
  try {
    assert.equal(lost.by("a-rows").status, "FAIL");
    assert.match(text(lost.by("a-rows")), /SELISIH campaigns: sumber=2 target=1 rejects=0 selisih=1/);
  } finally {
    lost.cleanup();
  }
  // 3) baris itu tercatat di migration_rejects: (a) PASS (sumber = target + rejects), tetapi (j) FAIL bila tak diizinkan
  const reject = (p: pg.Pool) =>
    p.query(`insert into public.migration_rejects (run_id, source_table, source_id, reason) values ('20261217T102030Z-test-local', 'campaigns', 'campaigns-extra-0', 'orphan-umkm')`);
  const explained = await scenario({ exportOverrides: { extraRows: { campaigns: 1 } }, mutate: async (p) => void (await reject(p)) });
  try {
    assert.equal(explained.by("a-rows").status, "PASS");
    assert.equal(explained.by("j-rejects").status, "FAIL");
    assert.match(text(explained.by("j-rejects")), /TAK-TERJELASKAN campaigns \| orphan-umkm \| n=1 \| ID: campaigns-extra-0/);
    assert.equal(explained.res.exitCode, 1);
  } finally {
    explained.cleanup();
  }
  // 4) dengan --allow-reject: GO
  const allowed = await scenario({ exportOverrides: { extraRows: { campaigns: 1 } }, mutate: async (p) => void (await reject(p)), allowReject: ["campaigns:orphan-umkm"] });
  try {
    assert.equal(allowed.by("j-rejects").status, "PASS");
    assert.match(text(allowed.by("j-rejects")), /DIIZINKAN campaigns \| orphan-umkm/);
    assert.equal(allowed.res.exitCode, 0);
  } finally {
    allowed.cleanup();
  }
});

test("reject: lingkup auto memakai run ini / terbaru; reject tabel tak dikenal = FAIL; reject kalah-gabung tak dihitung ganda", { skip: SKIP }, async () => {
  const ins = (p: pg.Pool, run: string, table: string, id: string) =>
    p.query(`insert into public.migration_rejects (run_id, source_table, source_id, reason, created_at) values ($1, $2, $3, 'x', now())`, [run, table, id]);
  // run lama dengan reject yang tak relevan lagi diabaikan oleh auto (run terbaru dipakai)
  const s = await scenario({
    exportOverrides: { extraRows: { campaigns: 1 } },
    mutate: async (p) => {
      await ins(p, "20261201T000000Z-test-local", "campaigns", "lama-1");
      await ins(p, "20261217T102030Z-test-local", "campaigns", "campaigns-extra-0");
      // v1 kalah gabung juga ditulis loader sebagai reject: tidak boleh dihitung sebagai reject ke-2
      await ins(p, "20261217T102030Z-test-local", "campaign_briefs", "bv1");
    },
    allowReject: ["campaigns:x", "campaign_briefs:x"],
  });
  try {
    assert.equal(s.by("a-rows").status, "PASS");
    assert.match(text(s.by("a-rows")), /campaign_briefs: sumber=2 target=1 rejects=0 gabungan=1/);
    assert.equal(s.by("j-rejects").status, "PASS");
    assert.ok(!text(s.by("j-rejects")).includes("lama-1"));
  } finally {
    s.cleanup();
  }
  const all = await scenario({
    mutate: async (p) => {
      await ins(p, "20261201T000000Z-test-local", "tabel_ngawur", "z1");
    },
    rejectsScope: "all",
    allowReject: [],
  });
  try {
    assert.equal(all.by("j-rejects").status, "FAIL");
    assert.equal(all.by("a-rows").status, "FAIL");
    assert.match(text(all.by("a-rows")), /reject untuk tabel tak dikenal: \?tabel_ngawur/);
  } finally {
    all.cleanup();
  }
});

test("NO-GO: auth tanpa baris users (A5) tak dijelaskan / akun Auth hilang -> (a) FAIL", { skip: SKIP }, async () => {
  const s = await scenario({ mutate: async (p) => void (await p.query(`delete from public.legacy_user_map where legacy_user_id = 'leg-D'`)) });
  try {
    assert.equal(s.by("a-rows").status, "FAIL");
    assert.match(text(s.by("a-rows")), /SELISIH auth \(legacy_user_map\): sumber=4 target=3 rejects=0 selisih=1/);
    assert.match(text(s.by("a-rows")), /hanya-di-sumber: leg-D/);
  } finally {
    s.cleanup();
  }
});

test("NO-GO: baris yatim (FK dimatikan) -> (h) FAIL dengan ID; ledger polimorfik & user_files->storage", { skip: SKIP }, async () => {
  const s = await scenario({
    exportOverrides: { extraRows: { campaign_assets: 1, transactions: 1 } },
    mutate: async (p) => {
      await p.query(`
        set session_replication_role = replica;
        insert into public.campaign_assets (id, campaign_id, source, type, file_url) values ('ca-yatim', 'c-tak-ada', 'external', 'link', 'https://x.test');
        insert into public.transactions (id, user_id, amount, type, reference_id, reference_type, status) values ('t-yatim', '${U_A}', 0, 'payment', 'esc-tak-ada', 'escrow', 'completed');
        set session_replication_role = origin;
        delete from storage.objects where bucket_id = 'deliverables';`);
    },
  });
  try {
    const h = by(s, "h-orphans");
    assert.equal(h.status, "FAIL");
    assert.match(text(h), /SELISIH rel-10 campaign_assets\.campaign_id -> campaigns: 1 yatim \(ID: ca-yatim\)/);
    assert.match(text(h), /SELISIH transactions\.reference_id -> tabel menurut reference_type: 1 yatim \(ID: t-yatim\)/);
    assert.match(text(h), /SELISIH user_files -> storage\.objects: 1 yatim \(ID: uf1\)/);
    assert.equal(s.res.exitCode, 1);
  } finally {
    s.cleanup();
  }
});

function by(s: { by: (id: string) => Check }, id: string): Check {
  return s.by(id);
}

test("(f) file per bucket: objek hilang = FAIL; dijelaskan reject copy-storage / path-map rejected = PASS", { skip: SKIP }, async () => {
  const del = (p: pg.Pool) => p.query(`delete from storage.objects where bucket_id = 'logos'`);
  const lost = await scenario({ mutate: async (p) => void (await del(p)) });
  try {
    assert.equal(lost.by("f-storage-files").status, "FAIL");
    assert.match(text(lost.by("f-storage-files")), /SELISIH logos: manifest=1 reject=0 pindah-keluar=0 pindah-masuk=0 diharapkan=1 storage\.objects=0/);
  } finally {
    lost.cleanup();
  }
  const viaRejects = await scenario({
    mutate: async (p) => void (await del(p)),
    mutateRun: (run) => fs.writeFileSync(run.p("rejects", "copy-storage.jsonl"), JSON.stringify({ sourceTable: "logos", sourceId: "l1", reason: "gagal-upload" }) + "\n"),
  });
  try {
    assert.equal(viaRejects.by("f-storage-files").status, "PASS");
    assert.match(text(viaRejects.by("f-storage-files")), /rejects\/copy-storage\.jsonl/);
  } finally {
    viaRejects.cleanup();
  }
  const viaMap = await scenario({
    mutate: async (p) => void (await del(p)),
    mutateRun: (run) => fs.writeFileSync(run.p("storage", "path-map.jsonl"), JSON.stringify({ bucket: "logos", fileId: "l1", status: "rejected" }) + "\n" + JSON.stringify({ bucket: "avatars", fileId: "a1", status: "copied" }) + "\n"),
  });
  try {
    assert.equal(viaMap.by("f-storage-files").status, "PASS");
  } finally {
    viaMap.cleanup();
  }
  // manifest storage belum lengkap / export tak lengkap = FAIL
  const incomplete = await scenario({ mutateRun: (run) => writeStorageManifest(run, { logos: 1, "campaign-assets": 1, deliverables: 1 }, false) });
  try {
    assert.equal(incomplete.by("f-storage-files").status, "FAIL");
  } finally {
    incomplete.cleanup();
  }
  // objek berlebih di bucket yang tak ada di manifest
  const extra = await scenario({ mutate: async (p) => void (await p.query(`insert into storage.objects (bucket_id, name) values ('avatars', '${U_A}/x.png')`)) });
  try {
    assert.match(text(extra.by("f-storage-files")), /SELISIH avatars: .*diharapkan=0 storage\.objects=1/);
  } finally {
    extra.cleanup();
  }
});

test("(c)(d)(e): escrow held, payment paid, withdrawal requested/processing dibanding sumber (jumlah + total)", { skip: SKIP }, async () => {
  const c = await scenario({ mutate: async (p) => void (await p.query(`update public.escrows set amount = amount + 1 where id = 'e1'`)) });
  try {
    assert.equal(c.by("c-escrow-held").status, "FAIL");
    assert.match(text(c.by("c-escrow-held")), /SELISIH held: n sumber=1 target=1; Σamount sumber=100000 target=100001/);
    assert.equal(c.by("d-payments-paid").status, "PASS");
  } finally {
    c.cleanup();
  }
  const d = await scenario({ mutate: async (p) => void (await p.query(`update public.payments set total_amount = 1 where id = 'pay1'`)) });
  try {
    assert.equal(d.by("d-payments-paid").status, "FAIL");
    assert.match(text(d.by("d-payments-paid")), /Σtotal_amount sumber=102000 target=1/);
  } finally {
    d.cleanup();
  }
  const e = await scenario({ mutate: async (p) => void (await p.query(`update public.withdrawals set status = 'processing' where id = 'w1'`)) });
  try {
    assert.equal(e.by("e-withdrawals-open").status, "FAIL");
    assert.match(text(e.by("e-withdrawals-open")), /SELISIH requested: n sumber=1 target=0/);
    assert.match(text(e.by("e-withdrawals-open")), /SELISIH processing: n sumber=0 target=1/);
  } finally {
    e.cleanup();
  }
});

test("(i) pra-flight cutover: item transisi = FAIL di --cutover, WARN selain itu; --fail-on-warn menjadikan NO-GO", { skip: SKIP }, async () => {
  const sc = (extra: Scenario) =>
    scenario({
      exportOverrides: { withdrawalStatus: "processing" },
      mutate: async (p) => void (await p.query(`update public.withdrawals set status = 'processing' where id = 'w1'`)),
      ...extra,
    });
  const cut = await sc({ cutover: true });
  try {
    assert.equal(cut.by("i-cutover-preflight").status, "FAIL");
    assert.match(text(cut.by("i-cutover-preflight")), /SELISIH withdrawal processing: 1 \(ID: w1\)/);
    assert.equal(cut.res.exitCode, 1);
    assert.equal(cut.by("e-withdrawals-open").status, "PASS");
  } finally {
    cut.cleanup();
  }
  const warn = await sc({});
  try {
    assert.equal(warn.by("i-cutover-preflight").status, "WARN");
    assert.equal(warn.res.exitCode, 0);
  } finally {
    warn.cleanup();
  }
  const strict = await sc({ failOnWarn: true });
  try {
    assert.equal(strict.res.exitCode, 1);
    assert.match(strict.res.report.reasons.join(" "), /--fail-on-warn/);
  } finally {
    strict.cleanup();
  }
  // escrow releasing dan payment pending juga transisi
  const more = await scenario({
    cutover: true,
    exportOverrides: {},
    mutate: async (p) => {
      await p.query(`update public.escrows set status = 'releasing' where id = 'e1'`);
      await p.query(`update public.payments set status = 'pending', paid_at = null where id = 'pay1'`);
    },
  });
  try {
    const i = text(more.by("i-cutover-preflight"));
    assert.match(i, /escrow releasing \(status transisi\): 1 \(ID: e1\)/);
    assert.match(i, /payment pending: 1 \(ID: pay1\)/);
  } finally {
    more.cleanup();
  }
});

test("backend REST: cek yang bisa lewat PostgREST berjalan; (f)(h)(k-tabel) SKIPPED dihitung WARN", { skip: SKIP }, async () => {
  const s = await scenario({ backend: "rest" });
  try {
    assert.deepEqual(statuses(s.res), {
      "a-rows": "PASS",
      "b-wallet": "PASS",
      "c-escrow-held": "PASS",
      "d-payments-paid": "PASS",
      "e-withdrawals-open": "PASS",
      "f-storage-files": "SKIP",
      "g-urls": "PASS",
      "h-orphans": "SKIP",
      "i-cutover-preflight": "PASS",
      "j-rejects": "PASS",
      "k-health": "SKIP",
    });
    for (const id of ["f-storage-files", "h-orphans", "k-health"]) assert.equal(s.by(id).countsAsWarn, true, id);
    assert.match(s.by("f-storage-files").detail, /SKIPPED \(backend REST\)/);
    assert.equal(s.res.exitCode, 0, "SKIP-warn tidak menggagalkan tanpa --fail-on-warn");
    assert.equal(s.res.report.counts.SKIP_COUNTED_AS_WARN, 3);
  } finally {
    s.cleanup();
  }
  const strict = await scenario({ backend: "rest", failOnWarn: true });
  try {
    assert.equal(strict.res.exitCode, 1);
    assert.match(strict.res.report.reasons.join(" "), /3 cek WARN\/SKIPPED/);
  } finally {
    strict.cleanup();
  }
  // selisih tetap tertangkap lewat REST
  const bad = await scenario({ backend: "rest", mutate: async (p) => void (await p.query(`update public.wallets set balance = balance + 1 where user_id = '${U_B}'`)) });
  try {
    assert.equal(bad.by("b-wallet").status, "FAIL");
    assert.match(text(bad.by("b-wallet")), new RegExp(`SELISIH user ${U_B}`));
    assert.equal(bad.res.exitCode, 1);
  } finally {
    bad.cleanup();
  }
});

test("--only (subset), --dry-run (tanpa berkas), error cek = FAIL tertutup", { skip: SKIP }, async () => {
  const sub = await scenario({ only: ["b"] });
  try {
    assert.deepEqual(sub.res.report.checks.map((c) => c.id), ["b-wallet"]);
    assert.match(fs.readFileSync(sub.res.mdPath as string, "utf8"), /SUBSET/);
  } finally {
    sub.cleanup();
  }
  const dry = await scenario({ dryRun: true });
  try {
    assert.equal(dry.res.mdPath, null);
    assert.equal(dry.res.exitCode, 0);
    assert.deepEqual(fs.readdirSync(dry.run.p("reports")), []);
  } finally {
    dry.cleanup();
  }
  // view dirusak -> cek (b) melempar error -> FAIL (bukan lolos diam-diam)
  const broken = await scenario({ mutate: async (p) => void (await p.query(`alter view public.finance_reconciliation rename to finance_reconciliation_x`)) });
  try {
    assert.equal(broken.by("b-wallet").status, "FAIL");
    assert.match(broken.by("b-wallet").detail, /Error saat menjalankan cek \(gagal tertutup\)/);
    assert.equal(broken.res.exitCode, 1);
  } finally {
    await pool.query(`alter view if exists public.finance_reconciliation_x rename to finance_reconciliation`);
    broken.cleanup();
  }
});

test("ledgerDirection (TS) = private.ledger_direction (SQL) untuk semua type ledger", { skip: SKIP }, async () => {
  const types = ["payment", "release", "fee", "refund", "mature", "withdrawal", "withdrawal_reversal", "tak-dikenal"];
  const rows = (await pool.query(`select t, private.ledger_direction(t) as d from unnest($1::text[]) as t`, [types])).rows;
  for (const r of rows) assert.equal(ledgerDirection(r.t as string), Number(r.d), r.t as string);
});

// ---------------------------------------------------------------------------------------------
// CLI end-to-end (proses anak) terhadap Postgres lokal
// ---------------------------------------------------------------------------------------------

/** Proses anak ASINKRON: server HEAD uji hidup di proses ini, jadi event loop tidak boleh diblokir. */
function cli(args: string[], env: Record<string, string>): Promise<{ status: number | null; out: string; err: string }> {
  const clean: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "TMPDIR", "LANG"]) if (process.env[k]) clean[k] = process.env[k] as string;
  return new Promise((resolve) => {
    execFile(process.execPath, ["reconcile.ts", ...args], { cwd: MIG_DIR, env: { ...clean, ...env }, encoding: "utf8", timeout: 60_000 }, (err, stdout, stderr) => {
      const code = err ? ((err as { code?: number | string }).code) : 0;
      resolve({ status: typeof code === "number" ? code : null, out: stdout, err: stderr });
    });
  });
}

test("CLI: GO exit 0; setelah saldo dirusak NO-GO exit 1; laporan tertulis di run-dir", { skip: SKIP }, async () => {
  const s = await scenario();
  try {
    const runDir = s.run.root;
    const env = { SUPABASE_STAGING_DB_URL: URL_DB as string };
    const ok = await cli(["--target", "local", "--run-dir", runDir, "--kind", "test"], env);
    assert.equal(ok.status, 0, ok.err);
    const sum = JSON.parse(ok.out);
    assert.equal(sum.verdict, "GO");
    assert.ok(fs.existsSync(sum.report));
    assert.ok(!ok.err.includes(PII.email) && !ok.out.includes(PII.email));
    // log lewat lib/logger.ts: JSON per baris, hanya field allowlist, tanpa URL
    const log = fs.readFileSync(s.run.p("logs", "reconcile.jsonl"), "utf8");
    assert.match(log, /"event":"url-head"/);
    assert.ok(!log.includes("127.0.0.1") && !log.includes("http"));

    await pool.query(`update public.wallets set balance = balance + 1 where user_id = '${U_B}'`);
    const bad = await cli(["--target", "local", "--run-dir", runDir, "--kind", "test"], env);
    assert.equal(bad.status, 1, bad.err);
    const badSum = JSON.parse(bad.out);
    assert.equal(badSum.verdict, "NO-GO");
    assert.deepEqual(badSum.failed, ["b-wallet"]);
  } finally {
    s.cleanup();
  }
});

test("CLI: salah pakai = exit 2; guard (target local, DB bukan localhost) = exit 3 sebelum koneksi", { skip: SKIP }, async () => {
  const s = await scenario();
  try {
    const env = { SUPABASE_STAGING_DB_URL: URL_DB as string };
    assert.equal((await cli(["--run-dir", s.run.root], env)).status, 2, "tanpa --target");
    assert.equal((await cli(["--target", "prod", "--run-dir", s.run.root], env)).status, 2, "--target prod ditolak");
    assert.equal((await cli(["--target", "local"], env)).status, 2, "tanpa --run-dir");
    assert.equal((await cli(["--target", "local", "--run-dir", s.run.root, "--allow-reject", "ngawur"], env)).status, 2);
    assert.equal((await cli(["--target", "local", "--run-dir", s.run.root, "--tidak-ada"], env)).status, 2);
    assert.equal((await cli(["--target", "local", "--run-dir", s.run.root], {})).status, 2, "tanpa env DB/REST");
    const guard = await cli(["--target", "local", "--run-dir", s.run.root], { SUPABASE_STAGING_DB_URL: "postgresql://postgres:x@db.zwrzwkesaetzbnajjxqc.supabase.co:5432/postgres" });
    assert.equal(guard.status, 3, guard.err);
    // RECONCILE_SIGNED_CHECK=1 tanpa klien service role = salah pakai
    assert.equal((await cli(["--target", "local", "--run-dir", s.run.root], { ...env, RECONCILE_SIGNED_CHECK: "1" })).status, 2);
  } finally {
    s.cleanup();
  }
});
