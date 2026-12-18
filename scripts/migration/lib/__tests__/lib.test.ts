import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parseCli } from "../cli.ts";
import { EXIT, GuardError, UsageError } from "../exit.ts";
import { assertAppwriteProject, assertDbUrl, assertSupabaseTarget } from "../guard.ts";
import { assertOutsideRepo, makeRunId, openRunDir, REPO_ROOT } from "../run-dir.ts";
import { OLD_URL_RE_G, parseOldUrl, privateFileUrl, publicObjectUrl } from "../storage-url.ts";

const REF = "zwrzwkesaetzbnajjxqc";
/** Env keluarga staging/lokal dikosongkan: test:int menyetel SUPABASE_STAGING_DB_URL dan parser prod menolak env campur. */
const CLEAN_PROD_ENV: Record<string, undefined> = {
  SUPABASE_URL: undefined,
  SUPABASE_SERVICE_ROLE_KEY: undefined,
  SUPABASE_STAGING_REF: undefined,
  SUPABASE_STAGING_DB_URL: undefined,
  SUPABASE_PROD_REF: undefined,
  APPWRITE_PROJECT_ID: undefined,
  APPWRITE_ENDPOINT: undefined,
  APPWRITE_STAGING_PROJECT_ID: undefined,
  APPWRITE_STAGING_ENDPOINT: undefined,
  APPWRITE_STAGING_API_KEY: undefined,
  APPWRITE_STAGING_DATABASE_ID: undefined,
};
const withEnv = (env: Record<string, string | undefined>, fn: () => void) => {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test("guard: staging = ref terkunci, URL https persis, --confirm-ref sama; env hanya boleh sama", () => {
  withEnv({ SUPABASE_STAGING_REF: undefined }, () => {
    assert.doesNotThrow(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${REF}.supabase.co`, confirmRef: REF }));
    // tautologi lama: confirm-ref = ref dari URL prod harus ditolak
    assert.throws(() => assertSupabaseTarget({ target: "staging", supabaseUrl: "https://prodprodprodprodprod.supabase.co", confirmRef: "prodprodprodprodprod" }), GuardError);
    assert.throws(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${REF}.supabase.co`, confirmRef: "lain" }), GuardError);
    assert.throws(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${REF}.supabase.co` }), GuardError);
    // host menipu / skema salah
    for (const bad of [`https://${REF}.evil.com`, `http://${REF}.supabase.co`, `https://${REF}.supabase.co.evil.com`, `https://u:p@${REF}.supabase.co`, `https://evil.com/${REF}.supabase.co`]) {
      assert.throws(() => assertSupabaseTarget({ target: "staging", supabaseUrl: bad, confirmRef: REF }), GuardError, bad);
    }
  });
  // salah salin env ke ref prod tidak menggeser guard
  withEnv({ SUPABASE_STAGING_REF: "prodprodprodprodprod" }, () => {
    assert.throws(() => assertSupabaseTarget({ target: "staging", supabaseUrl: "https://prodprodprodprodprod.supabase.co", confirmRef: "prodprodprodprodprod" }), GuardError);
  });
  withEnv({ SUPABASE_STAGING_REF: REF }, () => {
    assert.doesNotThrow(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${REF}.supabase.co`, confirmRef: REF }));
  });
});

test("guard: local hanya localhost; exit code 3; pesan tanpa nilai env", () => {
  assert.doesNotThrow(() => assertSupabaseTarget({ target: "local", supabaseUrl: "http://127.0.0.1:54321" }));
  try {
    assertSupabaseTarget({ target: "local", supabaseUrl: "https://rahasia-host.supabase.co" });
    assert.fail("harus melempar");
  } catch (e) {
    assert.ok(e instanceof GuardError);
    assert.equal(e.exitCode, EXIT.GUARD);
    assert.ok(!e.message.includes("rahasia-host"));
  }
});

test("guard: db url staging = host/user efektif staging; bypass query/substring/multihost ditolak", () => {
  const PROD = "abcdefghijklmnopqrst";
  withEnv({ SUPABASE_STAGING_REF: undefined }, () => {
    assert.doesNotThrow(() => assertDbUrl({ target: "staging", dbUrl: `postgresql://postgres.${REF}:pw@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres` }));
    assert.doesNotThrow(() => assertDbUrl({ target: "staging", dbUrl: `postgresql://postgres:pw@db.${REF}.supabase.co:5432/postgres` }));
    for (const bad of [
      "postgresql://postgres.abcdefghijklmnopqrst:pw@h.pooler.supabase.com:5432/postgres",
      `postgresql://postgres:x@db.${REF}.supabase.co/postgres?host=db.${PROD}.supabase.co`,
      `postgresql://postgres:x@db.${REF}.supabase.co/postgres?hostaddr=1.2.3.4`,
      `postgresql://postgres.${REF}:x@evil.com/db`,
      `postgresql://postgres.${REF}:x@db.${PROD}.supabase.co/db`,
      `postgresql://postgres:x@db.${REF}.evil.com/db`,
      `postgresql://postgres:x@a.com,db.${REF}.supabase.co/db`,
      `postgresql://postgres:x@db.${REF}.supabase.co/db?user=postgres.${PROD}`,
    ]) {
      assert.throws(() => assertDbUrl({ target: "staging", dbUrl: bad }), GuardError, bad);
    }
    assert.doesNotThrow(() => assertDbUrl({ target: "local", dbUrl: "postgresql://postgres@127.0.0.1:54329/postgres" }));
    assert.throws(() => assertDbUrl({ target: "local", dbUrl: "postgresql://u@127.0.0.1/db?host=evil.com" }), GuardError);
    assert.throws(() => assertDbUrl({ target: "local", dbUrl: "postgresql://u@evil.com/db" }), GuardError);
  });
});

test("guard: project Appwrite dikunci", () => {
  assert.doesNotThrow(() => assertAppwriteProject("6a8c45ef0023ae195594", "prod"));
  assert.throws(() => assertAppwriteProject("69f9d45b00315cb0ec2f", "prod"), GuardError);
  assert.throws(() => assertAppwriteProject("6a8c45ef0023ae195594", "staging"), GuardError);
});

test("cli: flag tak dikenal, target tak dikenal, dan target wajib ditolak (exit 2); prod diterima parser (pagar ada di guard)", () => {
  assert.throws(() => parseCli(["--target", "local", "--nope"]), UsageError);
  assert.throws(() => parseCli(["--target", "production"]), UsageError);
  assert.throws(() => parseCli([]), UsageError);
  withEnv(CLEAN_PROD_ENV, () => assert.equal(parseCli(["--target", "prod"]).common.target, "prod"));
  const { common } = parseCli(["--target", "staging", "--confirm-ref", REF, "--only", "a,b", "--batch-size", "50", "--dry-run"]);
  assert.deepEqual(common.only, ["a", "b"]);
  assert.equal(common.batchSize, 50);
  assert.equal(common.dryRun, true);
});

test("run-dir: tolak di dalam repo (termasuk symlink), terima di luar; izin 0700", () => {
  assert.throws(() => assertOutsideRepo(path.join(REPO_ROOT, "scripts", "migration", ".data", "x")), GuardError);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mig-"));
  const link = path.join(tmp, "link");
  fs.symlinkSync(REPO_ROOT, link);
  assert.throws(() => assertOutsideRepo(path.join(link, "x")), GuardError);
  const id = makeRunId("test", "local", new Date("2026-12-17T10:20:30.456Z"));
  assert.equal(id, "20261217T102030Z-test-local");
  const run = openRunDir({ runDir: path.join(tmp, id), kind: "test", target: "local" });
  assert.equal(fs.statSync(run.root).mode & 0o777, 0o700);
  assert.ok(fs.existsSync(run.p("export", "tables")));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("storage-url: pola lama dikenali; builder URL", () => {
  const u = "https://sgp.cloud.appwrite.io/v1/storage/buckets/user-avatars/files/abc123/view?project=6a8c45ef0023ae195594";
  assert.deepEqual(parseOldUrl(u), { bucketId: "user-avatars", fileId: "abc123" });
  assert.equal(parseOldUrl("https://example.com/a.png"), null);
  assert.equal(`x ${u} y`.replace(OLD_URL_RE_G, "R"), "x https://sgp.cloud.appwrite.io/v1R y");
  assert.equal(publicObjectUrl("https://a.supabase.co/", "avatars", "uid/f1.png"), "https://a.supabase.co/storage/v1/object/public/avatars/uid/f1.png");
  assert.equal(privateFileUrl("https://app.marketiv.id/", "uf1"), "https://app.marketiv.id/api/files/uf1/url?redirect=1");
});
