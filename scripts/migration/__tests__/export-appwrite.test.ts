import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseCli } from "../lib/cli.ts";
import { EXIT, GuardError, UsageError } from "../lib/exit.ts";
import { openExportRun, resolveKind } from "../lib/export-common.ts";
import { runExport, type ExportManifest, type ExportOptions } from "../lib/export-tables.ts";
import { readJsonl } from "../lib/jsonl.ts";
import { readJson } from "../lib/manifest.ts";
import { REPO_ROOT } from "../lib/run-dir.ts";
import type { StepState } from "../lib/types.ts";
import { makeMockCtx, tmpRun, type Row } from "./export-mock.ts";

const sha = (file: string): string => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const rows = (prefix: string, n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({ $id: `${prefix}${String(i + 1).padStart(2, "0")}`, $createdAt: "2026-01-01T00:00:00.000+00:00", $permissions: [], nilai: i }));

function baseOpts(run: ReturnType<typeof tmpRun>["run"], extra: Partial<ExportOptions> = {}): ExportOptions {
  return {
    run,
    kind: "test",
    target: "local",
    appwriteKind: "staging",
    resume: false,
    dryRun: false,
    noAuth: false,
    pageSize: 2,
    retry: { maxAttempts: 2, baseMs: 1 },
    ...extra,
  };
}

test("export: paginasi lintas halaman, baris == total Appwrite, manifest + checksum", async () => {
  const t = tmpRun();
  try {
    const { ctx } = makeMockCtx({ tables: { alpha: rows("a", 5), beta: rows("b", 4), kosong: [] }, users: rows("u", 3) });
    const res = await runExport(ctx, baseOpts(t.run));
    assert.equal(res.exitCode, EXIT.OK);

    const alpha = await readJsonl<Row>(t.run.p("export", "tables", "alpha.jsonl"));
    assert.deepEqual(alpha.map((r) => r.$id), ["a01", "a02", "a03", "a04", "a05"]);
    // dipakai apa adanya: kolom + $permissions tidak diubah/ditambah
    assert.deepEqual(alpha[0], rows("a", 5)[0]);
    assert.equal((await readJsonl(t.run.p("export", "tables", "beta.jsonl"))).length, 4); // kelipatan pageSize
    assert.equal((await readJsonl(t.run.p("export", "tables", "kosong.jsonl"))).length, 0);
    assert.equal((await readJsonl(t.run.p("export", "auth", "users.jsonl"))).length, 3);

    const m = readJson<ExportManifest>(t.run.p("export", "manifest.json"))!;
    assert.deepEqual(m.source, { endpointHost: "appwrite.contoh.test", projectId: "proj-uji", databaseId: "db-uji" });
    assert.equal(m.tables.alpha.rows, 5);
    assert.equal(m.tables.alpha.name, "nama-alpha");
    assert.deepEqual(m.appwriteTotals, { alpha: 5, beta: 4, kosong: 0 });
    assert.equal(m.authUsers, 3);
    assert.equal(m.authUsersTotal, 3);
    assert.equal(m.complete, true);
    // sha256 per berkas cocok dengan hitungan independen
    assert.equal(m.tables.alpha.sha256, sha(t.run.p("export", "tables", "alpha.jsonl")));
    assert.equal(m.tables.beta.sha256, sha(t.run.p("export", "tables", "beta.jsonl")));
    // state run.json
    const st = readJson<StepState>(t.run.p("state", "export.json"))!;
    assert.equal(st.status, "done");
    assert.equal(st.exitCode, 0);
    assert.equal(st.counts?.alpha, 5);
    assert.equal(st.checksums?.["export/tables/alpha.jsonl"], m.tables.alpha.sha256);
    // izin berkas 0600, tidak ada sisa .part
    assert.equal(fs.statSync(t.run.p("export", "tables", "alpha.jsonl")).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(t.run.p("export", "tables")).filter((f) => f.endsWith(".part")), []);
  } finally {
    t.cleanup();
  }
});

test("export: baris != total Appwrite => exit 1, reject + log, berkas selisih dihapus, tabel lain tetap jalan", async () => {
  const t = tmpRun();
  try {
    const { ctx } = makeMockCtx({
      tables: { alpha: rows("a", 5), beta: rows("b", 3) },
      users: [],
      totalOverride: { alpha: 7 },
    });
    const res = await runExport(ctx, baseOpts(t.run, { noAuth: true }));
    assert.equal(res.exitCode, EXIT.REJECTS);
    assert.deepEqual(res.mismatched, ["alpha"]);
    assert.ok(!fs.existsSync(t.run.p("export", "tables", "alpha.jsonl")));
    assert.ok(fs.existsSync(t.run.p("export", "tables", "beta.jsonl")));
    const rej = await readJsonl<{ sourceTable: string; reason: string; detail: Record<string, number> }>(t.run.p("rejects", "export-appwrite.jsonl"));
    assert.equal(rej.length, 1);
    assert.equal(rej[0].sourceTable, "alpha");
    assert.equal(rej[0].reason, "count-mismatch");
    assert.deepEqual(rej[0].detail, { written: 5, appwriteTotal: 7 });
    const logs = await readJsonl<{ level: string; event: string; table?: string }>(t.run.p("logs", "export.jsonl"));
    assert.ok(logs.some((l) => l.level === "error" && l.event === "count-mismatch" && l.table === "alpha"));
    const m = readJson<ExportManifest>(t.run.p("export", "manifest.json"))!;
    assert.equal(m.complete, false);
    assert.equal(m.tables.alpha, undefined);
    assert.equal(m.authUsers, null);
    assert.equal(readJson<StepState>(t.run.p("state", "export.json"))!.status, "failed");
  } finally {
    t.cleanup();
  }
});

test("export: --resume melewati tabel selesai (sha256 cocok) dan mengulang yang berkasnya berubah", async () => {
  const t = tmpRun();
  try {
    const data = { tables: { alpha: rows("a", 5), beta: rows("b", 4) }, users: rows("u", 3) };
    const first = makeMockCtx(data);
    await runExport(first.ctx, baseOpts(t.run));

    const second = makeMockCtx(data);
    const res = await runExport(second.ctx, baseOpts(t.run, { resume: true }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.deepEqual([...res.skipped].sort(), ["alpha", "auth", "beta"]);
    assert.ok(!second.calls.some((c) => c === "tablesDb.listRows" || c === "users.list"), "tidak ada listRows/users.list saat semua dilewati");
    const m = readJson<ExportManifest>(t.run.p("export", "manifest.json"))!;
    assert.equal(m.tables.alpha.rows, 5);
    assert.deepEqual(m.appwriteTotals, { alpha: 5, beta: 4 });

    // rusak satu berkas -> hanya itu yang diunduh ulang
    fs.appendFileSync(t.run.p("export", "tables", "beta.jsonl"), "{}\n");
    const third = makeMockCtx(data);
    const res3 = await runExport(third.ctx, baseOpts(t.run, { resume: true }));
    assert.deepEqual([...res3.skipped].sort(), ["alpha", "auth"]);
    assert.equal((await readJsonl(t.run.p("export", "tables", "beta.jsonl"))).length, 4);
    assert.ok(third.calls.includes("tablesDb.listRows"));

    // tanpa --resume: semuanya diulang
    const fourth = makeMockCtx(data);
    const res4 = await runExport(fourth.ctx, baseOpts(t.run));
    assert.deepEqual(res4.skipped, []);
  } finally {
    t.cleanup();
  }
});

test("export: atomik. gagal di tengah tabel => tidak ada berkas final palsu; resume menuntaskan", async () => {
  const t = tmpRun();
  try {
    const data = { tables: { alpha: rows("a", 5), beta: rows("b", 3) }, users: [] as Row[], failListRows: { table: "beta", call: 2, code: 400 } };
    const bad = makeMockCtx(data);
    await assert.rejects(() => runExport(bad.ctx, baseOpts(t.run, { noAuth: true })));
    const dir = t.run.p("export", "tables");
    assert.ok(fs.existsSync(path.join(dir, "alpha.jsonl")), "tabel selesai sebelum error tetap utuh");
    assert.ok(!fs.existsSync(path.join(dir, "beta.jsonl")), "berkas final beta tidak boleh muncul sebelum selesai");
    assert.ok(!fs.existsSync(path.join(dir, "beta.jsonl.part")), ".part dibersihkan saat gagal");
    const st = readJson<StepState>(t.run.p("state", "export.json"))!;
    assert.equal(st.status, "failed");
    assert.equal(st.counts?.alpha, 5);
    assert.equal(st.counts?.beta, undefined);

    const ok = makeMockCtx({ ...data, failListRows: undefined });
    const res = await runExport(ok.ctx, baseOpts(t.run, { resume: true, noAuth: true }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.deepEqual(res.skipped, ["alpha"]);
    assert.ok(fs.existsSync(path.join(dir, "beta.jsonl")));
    assert.ok(!fs.existsSync(path.join(dir, "beta.jsonl.part")));
    assert.equal((await readJsonl(path.join(dir, "beta.jsonl"))).length, 3);
  } finally {
    t.cleanup();
  }
});

test("export: retry untuk 5xx sementara berhasil, 4xx tidak diulang", async () => {
  const t = tmpRun();
  try {
    const flaky = makeMockCtx({ tables: { alpha: rows("a", 3) }, users: [], failListRows: { table: "alpha", call: 1, code: 503 } });
    const res = await runExport(flaky.ctx, baseOpts(t.run, { noAuth: true }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.equal(res.totalRows, 3);
  } finally {
    t.cleanup();
  }
});

test("export: --dry-run hanya menghitung; tidak menulis data/state/manifest", async () => {
  const t = tmpRun();
  try {
    const { ctx, calls } = makeMockCtx({ tables: { alpha: rows("a", 5), beta: rows("b", 4) }, users: rows("u", 3) });
    const res = await runExport(ctx, baseOpts(t.run, { dryRun: true }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.equal(res.dryRun, true);
    assert.equal(res.totalRows, 9);
    assert.equal(res.authUsers, 3);
    assert.deepEqual(fs.readdirSync(t.run.p("export", "tables")), []);
    assert.deepEqual(fs.readdirSync(t.run.p("export", "auth")), []);
    assert.ok(!fs.existsSync(t.run.p("export", "manifest.json")));
    assert.ok(!fs.existsSync(t.run.p("state", "export.json")));
    assert.ok(calls.length > 0);
  } finally {
    t.cleanup();
  }
});

test("export: --only subset; --only tak dikenal = UsageError; auth hanya bila disebut", async () => {
  const t = tmpRun();
  try {
    const data = { tables: { alpha: rows("a", 2), beta: rows("b", 2) }, users: rows("u", 2) };
    await assert.rejects(() => runExport(makeMockCtx(data).ctx, baseOpts(t.run, { only: ["nope"] })), UsageError);
    const res = await runExport(makeMockCtx(data).ctx, baseOpts(t.run, { only: ["alpha"] }));
    assert.equal(res.exitCode, EXIT.OK);
    assert.ok(fs.existsSync(t.run.p("export", "tables", "alpha.jsonl")));
    assert.ok(!fs.existsSync(t.run.p("export", "tables", "beta.jsonl")));
    assert.ok(!fs.existsSync(t.run.p("export", "auth", "users.jsonl")));
    assert.equal(readJson<ExportManifest>(t.run.p("export", "manifest.json"))!.complete, false);
    // subset kedua menggabung entri manifest lama
    await runExport(makeMockCtx(data).ctx, baseOpts(t.run, { only: ["beta", "auth"] }));
    const m = readJson<ExportManifest>(t.run.p("export", "manifest.json"))!;
    assert.deepEqual(Object.keys(m.tables).sort(), ["alpha", "beta"]);
    assert.equal(m.authUsers, 2);
  } finally {
    t.cleanup();
  }
});

test("export: hanya metode baca dipanggil (Proxy melempar bila ada tulis)", async () => {
  const t = tmpRun();
  try {
    const { ctx, calls } = makeMockCtx({ tables: { alpha: rows("a", 3) }, users: rows("u", 1) });
    await runExport(ctx, baseOpts(t.run));
    const allowed = new Set(["tablesDb.listTables", "tablesDb.listRows", "users.list"]);
    for (const c of calls) assert.ok(allowed.has(c), `panggilan tak diizinkan: ${c}`);
    // kontrol negatif: tiruan memang menolak metode tulis
    assert.throws(() => (ctx.tablesDb as unknown as { createRow: () => void }).createRow(), /NON-BACA/);
  } finally {
    t.cleanup();
  }
});

test("export: log dan state tidak memuat data baris (PII/hash)", async () => {
  const t = tmpRun();
  try {
    const rahasia = "rahasia@contoh.test";
    const { ctx } = makeMockCtx({ tables: { alpha: [{ $id: "a01", email: rahasia }] }, users: [{ $id: "u01", email: rahasia, password: "$argon2id$HASH" }] });
    await runExport(ctx, baseOpts(t.run));
    for (const f of [t.run.p("logs", "export.jsonl"), t.run.p("state", "export.json"), t.run.p("run.json"), t.run.p("export", "manifest.json")]) {
      const s = fs.readFileSync(f, "utf8");
      assert.ok(!s.includes(rahasia) && !s.includes("argon2id"), `bocor di ${path.basename(f)}`);
    }
  } finally {
    t.cleanup();
  }
});

test("run-dir: di dalam repo ditolak (termasuk lewat alias --out-dir); kind dari run-id/--kind", () => {
  const inRepo = path.join(REPO_ROOT, "scripts", "migration", ".data", "x");
  const parse = (args: string[]) => parseCli(["--target", "staging", ...args], { kind: { type: "string" }, "out-dir": { type: "string" } });
  const a = parse(["--run-dir", inRepo]);
  assert.throws(() => openExportRun(a.common, a.raw), GuardError);
  const b = parse(["--out-dir", inRepo]);
  assert.throws(() => openExportRun(b.common, b.raw), GuardError);
  const c = parse(["--out-dir", "/tmp/x", "--run-dir", "/tmp/y"]);
  assert.throws(() => openExportRun(c.common, c.raw), UsageError);

  assert.equal(resolveKind({}), "rehearsal1");
  assert.equal(resolveKind({ kind: "synthetic" }), "synthetic");
  assert.equal(resolveKind({ runId: "20261217T102030Z-cutover-staging" }), "cutover");
  assert.equal(resolveKind({ runDir: "/tmp/20261217T102030Z-rehearsal2-staging" }), "rehearsal2");
  assert.throws(() => resolveKind({ kind: "test", runId: "20261217T102030Z-cutover-staging" }), UsageError);
  assert.throws(() => resolveKind({ kind: "bukan" }), UsageError);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mig-kind-"));
  try {
    const ok = parse(["--out-dir", path.join(tmp, "20261217T102030Z-test-staging")]);
    const { run, kind } = openExportRun(ok.common, ok.raw);
    assert.equal(kind, "test");
    assert.ok(fs.existsSync(run.p("export", "tables")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI export-appwrite: exit code kontrak tanpa menyentuh jaringan", () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const cwd = path.join(dir, "..");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mig-cli-"));
  // env bersih: tanpa APPWRITE_* sehingga createAppwrite berhenti di requireEnv (sebelum klien/jaringan dibuat)
  const env = { PATH: process.env.PATH ?? "", MIGRATION_DATA_ROOT: tmp };
  const run = (...args: string[]) => spawnSync(process.execPath, ["export-appwrite.ts", ...args], { cwd, env, encoding: "utf8" });
  try {
    // prod diterima parser; tanpa env APPWRITE_* berhenti di requireEnv (exit 2, tanpa jaringan). Sumber staging ke run prod = exit 3.
    assert.equal(run("--target", "prod").status, EXIT.USAGE);
    assert.equal(run("--target", "prod", "--appwrite", "staging", "--run-dir", path.join(tmp, "rp")).status, EXIT.GUARD);
    assert.equal(run("--target", "production").status, EXIT.USAGE);
    assert.equal(run("--target", "staging", "--nope").status, EXIT.USAGE);
    assert.equal(run("--target", "staging", "--appwrite", "lain", "--run-dir", path.join(tmp, "r1")).status, EXIT.USAGE);
    assert.equal(run("--target", "staging", "--limit", "3", "--run-dir", path.join(tmp, "r2")).status, EXIT.USAGE);
    assert.equal(run("--target", "staging", "--run-dir", path.join(REPO_ROOT, "scripts", "migration", ".data", "z")).status, EXIT.GUARD);
    const noEnv = run("--target", "staging", "--run-dir", path.join(tmp, "r3"));
    assert.equal(noEnv.status, EXIT.USAGE);
    assert.match(noEnv.stderr, /Env wajib belum diset/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
