/**
 * --target prod di tingkat skrip: pagar flag/env (proses anak), pengecekan "prod kosong" (import-users, copy-storage),
 * --allow-reject cutover (token spesifik boleh, wildcard tidak). Tanpa Postgres, tanpa jaringan, nilai PALSU.
 *
 * Proses anak dijalankan dengan env BERSIH (hanya PATH/HOME + nilai palsu di bawah). Semua kasus yang diuji ditolak
 * oleh guard SEBELUM koneksi apa pun dibuat; tidak ada kasus lolos penuh yang memanggil skrip (itu diuji in-process).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { runCopyStorage, type CopyStorageOptions } from "../lib/copy-storage-run.ts";
import { EXIT, PrereqError } from "../lib/exit.ts";
import { runImportUsers, type ImportUsersOptions } from "../lib/import-users-run.ts";
import { isRejectAllowed, parseAllowReject, wildcardAllows } from "../lib/reconcile-core.ts";
import { readJson } from "../lib/manifest.ts";
import { APP, MemDb, MemStorage, SUPA, tmpRun as tmpCopyRun, writeExport as writeStorageExport } from "./copy-storage-mock.ts";
import { tmpRun as tmpUsersRun } from "./export-mock.ts";
import { MemAuthPort, MemStore, makeFixture, writeExport as writeUsersExport } from "./import-users-mock.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.resolve(HERE, "..");
const PROD = "ysbarznhzltqvyzlduoo";
const STG = "zwrzwkesaetzbnajjxqc";
const PROD_ENV = {
  SUPABASE_PROD_URL: `https://${PROD}.supabase.co`,
  SUPABASE_PROD_SERVICE_ROLE_KEY: "sb_secret_palsu_untuk_uji",
};

// ---------------------------------------------------------------------------------------------
// Proses anak: pagar flag/env
// ---------------------------------------------------------------------------------------------
function cli(script: string, args: string[], env: Record<string, string> = PROD_ENV) {
  const r = spawnSync(process.execPath, [path.join(MIG, script), ...args], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TZ: process.env.TZ, ...env },
    encoding: "utf8",
    timeout: 60_000,
  });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "prodtgt-"));
const RUN_NAME = "20261218T000000Z-cutover-prod";
const withRun = <T>(fn: (runDir: string) => T): T => {
  const base = tmpDir();
  try {
    return fn(path.join(base, RUN_NAME));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
};
const G = EXIT.GUARD;

test("prod: skrip penulis menolak tanpa --require-empty (exit 3) dan pesan tidak memuat nilai env", () => {
  withRun((runDir) => {
    for (const [script, extra] of [
      ["transform-load.ts", []],
      ["import-users.ts", []],
      ["copy-storage.ts", []],
      ["copy-storage.ts", ["--phase", "upload"]],
      ["copy-storage.ts", ["--phase", "all"]],
    ] as Array<[string, string[]]>) {
      const r = cli(script, ["--target", "prod", "--confirm-ref", PROD, "--run-dir", runDir, ...extra]);
      assert.equal(r.status, G, `${script} ${extra.join(" ")}: ${r.out}`);
      assert.match(r.out, /require-empty/);
      assert.doesNotMatch(r.out, /sb_secret_palsu_untuk_uji/);
    }
  });
});

test("prod: --confirm-ref hilang/salah ditolak (exit 3) untuk semua skrip yang menyentuh Supabase", () => {
  withRun((runDir) => {
    const scripts: Array<[string, string[]]> = [
      ["transform-load.ts", ["--require-empty"]],
      ["import-users.ts", ["--require-empty"]],
      ["copy-storage.ts", ["--require-empty"]],
      ["copy-storage.ts", ["--phase", "rewrite"]], // rewrite murni tidak butuh --require-empty, tetap butuh confirm-ref
      ["reconcile.ts", []],
    ];
    for (const [script, extra] of scripts) {
      for (const confirm of [[], ["--confirm-ref", STG], ["--confirm-ref", PROD.toUpperCase()], ["--confirm-ref", `${PROD}x`]]) {
        const r = cli(script, ["--target", "prod", "--run-dir", runDir, ...confirm, ...extra]);
        assert.equal(r.status, G, `${script} ${confirm.join(" ")}: ${r.out}`);
        assert.match(r.out, /confirm-ref/);
      }
    }
  });
});

test("prod: URL salah ditolak (exit 3): http, userinfo, subdomain, ref staging, path, port", () => {
  withRun((runDir) => {
    for (const url of [
      `http://${PROD}.supabase.co`,
      `https://u:p@${PROD}.supabase.co`,
      `https://evil.${PROD}.supabase.co`,
      `https://${STG}.supabase.co`,
      `https://${PROD}.supabase.co/rest/v1`,
      `https://${PROD}.supabase.co:8443`,
    ]) {
      const r = cli("transform-load.ts", ["--target", "prod", "--confirm-ref", PROD, "--run-dir", runDir, "--require-empty"], { ...PROD_ENV, SUPABASE_PROD_URL: url });
      assert.equal(r.status, G, `${url}: ${r.out}`);
      assert.match(r.out, /SUPABASE_PROD_URL/);
    }
  });
});

test("prod: DB URL override/salah ditolak (exit 3)", () => {
  withRun((runDir) => {
    for (const db of [
      `postgresql://postgres:x@db.${STG}.supabase.co:5432/postgres`,
      `postgresql://postgres:x@db.${PROD}.supabase.co:5432/postgres?host=evil.example`,
      `postgresql://postgres:x@evil.example:5432/postgres`,
      `postgresql://postgres.${STG}:x@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`,
    ]) {
      const r = cli("reconcile.ts", ["--target", "prod", "--confirm-ref", PROD, "--run-dir", runDir], { ...PROD_ENV, SUPABASE_PROD_DB_URL: db });
      assert.equal(r.status, G, `${db.replace(/:x@/, ":***@")}: ${r.out}`);
      assert.match(r.out, /SUPABASE_PROD_DB_URL/);
      assert.doesNotMatch(r.out, /evil\.example|:x@/);
    }
  });
});

test("prod: env campur staging/lokal/Appwrite-staging ditolak (exit 3) untuk semua skrip, termasuk yang tidak menyentuh Supabase", () => {
  const mixes: Array<Record<string, string>> = [
    { SUPABASE_URL: `https://${STG}.supabase.co` },
    { SUPABASE_SERVICE_ROLE_KEY: "palsu" },
    { SUPABASE_STAGING_REF: STG },
    { SUPABASE_STAGING_DB_URL: `postgresql://postgres:x@db.${STG}.supabase.co:5432/postgres` },
    { APPWRITE_STAGING_PROJECT_ID: "69f9d45b00315cb0ec2f" },
    { APPWRITE_PROJECT_ID: "69f9d45b00315cb0ec2f" },
    { SUPABASE_PROD_REF: STG },
  ];
  const backup = tmpDir();
  try {
    withRun((runDir) => {
      for (const mix of mixes) {
        for (const [script, extra] of [
          ["transform-load.ts", ["--confirm-ref", PROD, "--require-empty"]],
          ["import-users.ts", ["--confirm-ref", PROD, "--require-empty"]],
          ["copy-storage.ts", ["--confirm-ref", PROD, "--require-empty"]],
          ["reconcile.ts", ["--confirm-ref", PROD]],
          ["export-appwrite.ts", ["--dry-run"]],
          ["export-storage.ts", ["--dry-run"]],
        ] as Array<[string, string[]]>) {
          const r = cli(script, ["--target", "prod", "--run-dir", runDir, ...extra], { ...PROD_ENV, ...mix });
          assert.equal(r.status, G, `${script} ${Object.keys(mix)}: ${r.out}`);
        }
        const r = cli("import-backup.ts", ["--target", "prod", "--backup-dir", backup, "--run-dir", runDir], { ...mix });
        assert.equal(r.status, G, `import-backup ${Object.keys(mix)}: ${r.out}`);
      }
    });
  } finally {
    fs.rmSync(backup, { recursive: true, force: true });
  }
});

test("prod: --allow-reject dengan wildcard ditolak (exit 3) di transform-load dan reconcile; token spesifik lolos guard", () => {
  withRun((runDir) => {
    for (const script of ["transform-load.ts", "reconcile.ts"]) {
      for (const spec of ["users:*", "*:x", "*:*", "ai_requests:not_null_violation:user_id,campaigns:*"]) {
        const extra = script === "transform-load.ts" ? ["--require-empty"] : [];
        const r = cli(script, ["--target", "prod", "--confirm-ref", PROD, "--run-dir", runDir, "--allow-reject", spec, ...extra]);
        assert.equal(r.status, G, `${script} ${spec}: ${r.out}`);
        assert.match(r.out, /wildcard/);
      }
    }
    // Token spesifik tidak ditolak oleh pagar wildcard; skrip lanjut sampai guard berikutnya (confirm-ref salah → tetap exit 3, tapi pesan berbeda).
    const ok = cli("transform-load.ts", ["--target", "prod", "--confirm-ref", STG, "--run-dir", runDir, "--require-empty", "--allow-reject", "ai_requests:not_null_violation:user_id,wallets:wallet_user_tanpa_baris_users"]);
    assert.equal(ok.status, G);
    assert.doesNotMatch(ok.out, /wildcard/);
    assert.match(ok.out, /confirm-ref/);
  });
});

test("prod: reset-target dan login-hash-check selalu ditolak (exit 3), apa pun flag-nya", () => {
  withRun((runDir) => {
    const a = cli("reset-target.ts", ["--target", "prod", "--confirm-ref", PROD, "--yes-wipe", "--run-dir", runDir]);
    assert.equal(a.status, G, a.out);
    assert.match(a.out, /reset-target/);
    const b = cli("login-hash-check.ts", ["--target", "prod", "--confirm-ref", PROD], { ...PROD_ENV, SUPABASE_ANON_KEY: "palsu" });
    assert.equal(b.status, G, b.out);
    assert.match(b.out, /login-hash-check/);
  });
});

test("prod: export hanya dengan --appwrite prod (sumber staging ke run prod ditolak, exit 3)", () => {
  withRun((runDir) => {
    for (const script of ["export-appwrite.ts", "export-storage.ts"]) {
      const r = cli(script, ["--target", "prod", "--appwrite", "staging", "--run-dir", runDir, "--dry-run"], {});
      assert.equal(r.status, G, `${script}: ${r.out}`);
      assert.match(r.out, /--appwrite prod/);
    }
  });
});

test("--target selain local|staging|prod ditolak (exit 2)", () => {
  withRun((runDir) => {
    const r = cli("transform-load.ts", ["--target", "production", "--run-dir", runDir], {});
    assert.equal(r.status, EXIT.USAGE, r.out);
  });
});

// ---------------------------------------------------------------------------------------------
// import-backup --target prod: hanya baca backup, tulis run-dir lokal
// ---------------------------------------------------------------------------------------------
const AW_PROD = "6a8c45ef0023ae195594";
function mkBackup(projectId = AW_PROD): string {
  const dir = tmpDir();
  for (const d of ["tables", "auth", "schema"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ createdAt: "2026-10-31T00:00:00Z", endpoint: "https://sgp.cloud.appwrite.io/v1", projectId, databaseId: "db", tables: { users: 1 }, buckets: {} }));
  fs.writeFileSync(path.join(dir, "tables", "users.json"), JSON.stringify([{ $id: "r1", userId: "a1" }]));
  fs.writeFileSync(path.join(dir, "auth", "users.json"), JSON.stringify([{ $id: "a1", email: "a@example.test" }]));
  return dir;
}

test("import-backup --target prod: baca backup, tulis run-dir di luar repo dengan kind cutover; tanpa env Supabase/Appwrite", () => {
  const backup = mkBackup();
  try {
    withRun((runDir) => {
      const r = cli("import-backup.ts", ["--target", "prod", "--backup-dir", backup, "--run-dir", runDir], {});
      assert.equal(r.status, 0, r.out);
      const run = readJson<{ kind: string; target: string }>(path.join(runDir, "run.json"));
      assert.equal(run?.target, "prod");
      assert.equal(run?.kind, "cutover"); // default kind untuk prod
      assert.ok(fs.existsSync(path.join(runDir, "export", "tables", "users.jsonl")));
      // run-id otomatis memakai suffix -prod dan kind cutover
      const auto = cli("import-backup.ts", ["--target", "prod", "--backup-dir", backup], { MIGRATION_DATA_ROOT: path.dirname(runDir) });
      assert.equal(auto.status, 0, auto.out);
      const made = fs.readdirSync(path.dirname(runDir)).filter((n) => /-cutover-prod$/.test(n) && n !== RUN_NAME);
      assert.equal(made.length, 1);
    });
  } finally {
    fs.rmSync(backup, { recursive: true, force: true });
  }
});

test("import-backup --target prod: backup dari project Appwrite non-prod ditolak (exit 3); run-dir di dalam repo ditolak (exit 3)", () => {
  const bad = mkBackup("6a7c4a5d00027d86524c");
  const good = mkBackup();
  try {
    withRun((runDir) => {
      const r = cli("import-backup.ts", ["--target", "prod", "--backup-dir", bad, "--run-dir", runDir], {});
      assert.equal(r.status, G, r.out);
    });
    const inRepo = cli("import-backup.ts", ["--target", "prod", "--backup-dir", good, "--run-dir", path.join(MIG, ".tmp-prod-run", RUN_NAME)], {});
    assert.equal(inRepo.status, G, inRepo.out);
    assert.equal(fs.existsSync(path.join(MIG, ".tmp-prod-run")), false);
  } finally {
    fs.rmSync(bad, { recursive: true, force: true });
    fs.rmSync(good, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// import-users: pengecekan "prod kosong"
// ---------------------------------------------------------------------------------------------
function usersSetup() {
  const t = tmpUsersRun("20261218T000000Z-cutover-prod");
  writeUsersExport(t.run, makeFixture());
  const port = new MemAuthPort();
  const store = new MemStore();
  /** countAuthUsers: `null` = port tanpa pengecekan kosong (undefined akan memicu nilai default parameter). */
  const go = (over: Partial<ImportUsersOptions> = {}, countAuthUsers: (() => Promise<number>) | null = async () => port.users.length) =>
    runImportUsers({ port, store, ...(countAuthUsers !== null && { countAuthUsers }) }, { run: t.run, kind: "test", target: "prod", noPasswords: false, dryRun: false, resume: false, echo: false, requireEmpty: true, ...over });
  return { t, port, store, go };
}

test("import-users prod --require-empty: target kosong → impor jalan; auth.users/legacy_user_map tidak kosong → PrereqError sebelum menulis", async () => {
  const a = usersSetup();
  try {
    const s = await a.go();
    assert.equal(s.exitCode, EXIT.OK);
    assert.ok(s.created > 0);
  } finally {
    a.t.cleanup();
  }
  const b = usersSetup();
  try {
    b.port.seed("sudah-ada@contoh.test");
    await assert.rejects(() => b.go(), (e) => e instanceof PrereqError && /auth\.users=1/.test((e as Error).message));
    assert.equal(b.port.createCalls, 0);
    assert.equal(b.store.upserts, 0);
    assert.equal(fs.existsSync(b.t.run.p("state", "import-users.json")), false); // tidak ada state "running" yang tertulis
  } finally {
    b.t.cleanup();
  }
  const c = usersSetup();
  try {
    c.store.map.set("legacy-lama", { userId: "u", legacyUsersRowId: null });
    await assert.rejects(() => c.go(), (e) => e instanceof PrereqError && /legacy_user_map=1/.test((e as Error).message));
    assert.equal(c.port.createCalls, 0);
  } finally {
    c.t.cleanup();
  }
});

test("import-users prod --require-empty: tanpa pengecekan tersedia = PrereqError; --dry-run melewati; resume dibatasi", async () => {
  const a = usersSetup();
  try {
    await assert.rejects(() => a.go({}, null), PrereqError);
    a.port.seed("x@contoh.test");
    const dry = await a.go({ dryRun: true });
    assert.equal(dry.dryRun, true); // dry-run tidak menulis, jadi tidak dicek
    assert.equal(a.port.createCalls, 0);
    // prod + --resume TANPA state sebelumnya tetap dicek (celah "--resume --require-empty" pada run-dir baru ditutup)
    await assert.rejects(() => a.go({ resume: true }), PrereqError);
  } finally {
    a.t.cleanup();
  }
  // target non-prod: perilaku lama (resume melewati pengecekan; ia tidak dibatasi state)
  const b = usersSetup();
  try {
    b.port.seed("x@contoh.test");
    const s = await b.go({ resume: true, target: "local" });
    assert.equal(s.exitCode, EXIT.OK);
  } finally {
    b.t.cleanup();
  }
});

test("import-users prod: --resume dengan state sebelumnya yang cocok melewati pengecekan (lanjut setelah interupsi)", async () => {
  const a = usersSetup();
  try {
    const first = await a.go({ limit: 1 });
    assert.equal(first.created, 1);
    assert.equal(a.port.users.length, 1); // target kini tidak kosong
    const second = await a.go({ limit: 1, resume: true });
    assert.equal(second.exitCode, EXIT.OK);
    // seleksi berbeda → state tidak cocok → pengecekan berlaku lagi
    await assert.rejects(() => a.go({ limit: 2, resume: true }), PrereqError);
  } finally {
    a.t.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// copy-storage: pengecekan "storage prod kosong"
// ---------------------------------------------------------------------------------------------
class CountingStorage extends MemStorage {
  async countObjects(): Promise<number> {
    return this.objects.size;
  }
}
function storageSetup() {
  const t = tmpCopyRun("20261218T000000Z-cutover-prod");
  writeStorageExport(t.run, { logos: [{ id: "l1", name: "logo.png" }] });
  const db = new MemDb();
  db.userMap.set("legacyA", "11111111-1111-4111-8111-111111111111");
  const storage = new CountingStorage();
  const go = (over: Partial<CopyStorageOptions> = {}, st: MemStorage = storage) =>
    runCopyStorage(
      { db, storage: st },
      { run: t.run, kind: "test", target: "prod", phase: "upload", dryRun: false, resume: false, concurrency: 2, allowReject: [], supabaseUrl: SUPA, appOrigin: APP, retry: { attempts: 1, baseMs: 1 }, echo: false, requireEmpty: true, ...over },
    );
  return { t, db, storage, go };
}

test("copy-storage prod --require-empty: bucket kosong → upload jalan; ada objek → PrereqError sebelum upload/state", async () => {
  const a = storageSetup();
  try {
    const r = await a.go();
    assert.equal(r.exitCode, EXIT.OK);
    assert.equal(a.storage.uploads.length, 1);
  } finally {
    a.t.cleanup();
  }
  const b = storageSetup();
  try {
    b.storage.objects.set("logos/lama/x.png", 1);
    await assert.rejects(() => b.go(), (e) => e instanceof PrereqError && /storage tujuan tidak kosong/.test((e as Error).message));
    assert.equal(b.storage.uploads.length, 0);
    assert.equal(fs.existsSync(b.t.run.p("state", "copy-storage.json")), false);
  } finally {
    b.t.cleanup();
  }
});

test("copy-storage prod --require-empty: port tanpa countObjects = PrereqError; dry-run melewati; resume dibatasi state; rewrite murni tidak dicek", async () => {
  const a = storageSetup();
  try {
    await assert.rejects(() => a.go({}, new MemStorage()), (e) => e instanceof PrereqError && /pengecekan kosong/.test((e as Error).message));
    a.storage.objects.set("logos/lama/x.png", 1);
    const dry = await a.go({ dryRun: true });
    assert.equal(dry.dryRun, true);
    // prod + resume TANPA state sebelumnya tetap dicek
    await assert.rejects(() => a.go({ resume: true }), PrereqError);
    // fase rewrite murni: tidak mengecek (objek memang sudah ada); gagal karena path-map belum ada, BUKAN karena require-empty
    await assert.rejects(() => a.go({ phase: "rewrite" }), (e) => e instanceof PrereqError && !/require-empty/.test((e as Error).message));
  } finally {
    a.t.cleanup();
  }
  const b = storageSetup();
  try {
    const first = await b.go();
    assert.equal(first.exitCode, EXIT.OK); // meninggalkan state + 1 objek
    assert.equal(b.storage.objects.size, 1);
    // tanpa --resume: ditolak (target sudah berisi)
    await assert.rejects(() => b.go(), PrereqError);
    // dengan --resume dan state sebelumnya: melewati pengecekan
    const again = await b.go({ resume: true });
    assert.equal(again.exitCode, EXIT.OK);
  } finally {
    b.t.cleanup();
  }
  // target non-prod: resume melewati pengecekan tanpa syarat state (perilaku lama)
  const c = storageSetup();
  try {
    c.storage.objects.set("logos/lama/x.png", 1);
    const r = await c.go({ resume: true, target: "local" });
    assert.equal(r.exitCode, EXIT.OK);
  } finally {
    c.t.cleanup();
  }
});

// ---------------------------------------------------------------------------------------------
// reconcile --cutover: --allow-reject spesifik boleh, wildcard tetap ditolak (mekanisme tidak dilonggarkan)
// ---------------------------------------------------------------------------------------------
test("allow-reject cutover: dua reject yang dijelaskan lolos dengan token spesifik; token lain/wildcard tidak", () => {
  const allow = parseAllowReject("ai_requests:not_null_violation:user_id,wallets:wallet_user_tanpa_baris_users");
  assert.deepEqual(wildcardAllows(allow), []); // tak ada wildcard → lolos pemeriksaan mode --cutover
  assert.ok(isRejectAllowed(allow, "ai_requests", "not_null_violation:user_id"));
  assert.ok(isRejectAllowed(allow, "wallets", "wallet_user_tanpa_baris_users"));
  // hanya yang persis: alasan/kolom lain pada tabel yang sama, atau tabel lain, tetap tak terjelaskan
  assert.equal(isRejectAllowed(allow, "ai_requests", "not_null_violation:model"), false);
  assert.equal(isRejectAllowed(allow, "ai_requests", "unique_violation:x"), false);
  assert.equal(isRejectAllowed(allow, "wallets", "wallet_selisih_ledger"), false);
  assert.equal(isRejectAllowed(allow, "campaigns", "not_null_violation:user_id"), false);
  assert.equal(isRejectAllowed(allow, "users", "wallet_user_tanpa_baris_users"), false);
  // wildcard terdeteksi (ditolak mode --cutover oleh cek j-rejects dan, di prod, oleh guard)
  assert.equal(wildcardAllows(parseAllowReject("ai_requests:*")).length, 1);
  assert.equal(wildcardAllows(parseAllowReject("*:*")).length, 1);
  assert.equal(wildcardAllows(parseAllowReject("*:not_null_violation:user_id")).length, 1);
});
