/**
 * CLI transform-load / load-staging (shim) tanpa DB: salah pakai, guard, prasyarat. Tidak menyentuh jaringan.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { MIGRATION_DIR } from "./transform-helpers.ts";

const REF = "abcdefghijklmnopqrst";
function run(script: string, args: string[], env: Record<string, string | undefined> = {}) {
  return spawnSync(process.execPath, [path.join(MIGRATION_DIR, script), ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_SERVICE_ROLE_KEY: "kunci-uji", ...env } as NodeJS.ProcessEnv,
  });
}

test("load-staging.ts: shim — hanya pesan 'dipindah' dan exit 2", () => {
  const r = run("load-staging.ts", []);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /dipindah ke import-users\.ts \+ transform-load\.ts/);
  assert.equal(r.stdout, "");
});

test("transform-load: flag tak dikenal / tanpa --target / --allow-reject salah format → exit 2; --target prod dengan env lokal tercampur → exit 3 (guard)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-cli-"));
  try {
    const rd = path.join(root, "run");
    assert.equal(run("transform-load.ts", ["--target", "local", "--run-dir", rd, "--bukan-flag"]).status, 2);
    // prod diterima parser, tetapi env uji memuat SUPABASE_URL (keluarga lokal/staging): ditolak guard (exit 3), bukan dipakai
    assert.equal(run("transform-load.ts", ["--target", "prod", "--run-dir", rd]).status, 3);
    assert.equal(run("transform-load.ts", ["--target", "production", "--run-dir", rd]).status, 2);
    assert.equal(run("transform-load.ts", ["--run-dir", rd]).status, 2);
    const bad = run("transform-load.ts", ["--target", "local", "--run-dir", rd, "--allow-reject", "tanpatitikdua"]);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /format harus tabel:alasan/);
    assert.equal(run("transform-load.ts", ["--target", "local", "--run-dir", rd, "--batch-size", "0"]).status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transform-load: guard — staging tanpa pin/ref salah, local ke host non-lokal, run-dir di dalam repo, db url non-lokal → exit 3", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-cli-"));
  try {
    const stagingUrl = `https://${REF}.supabase.co`;
    assert.equal(run("transform-load.ts", ["--target", "staging", "--confirm-ref", REF, "--run-dir", path.join(root, "a")], { SUPABASE_URL: stagingUrl }).status, 3); // tanpa SUPABASE_STAGING_REF
    assert.equal(run("transform-load.ts", ["--target", "staging", "--confirm-ref", "lain", "--run-dir", path.join(root, "b")], { SUPABASE_URL: stagingUrl, SUPABASE_STAGING_REF: REF }).status, 3);
    assert.equal(run("transform-load.ts", ["--target", "local", "--run-dir", path.join(root, "c")], { SUPABASE_URL: stagingUrl }).status, 3);
    assert.equal(run("transform-load.ts", ["--target", "local", "--run-dir", path.join(MIGRATION_DIR, ".data-cli-test")]).status, 3);
    assert.ok(!fs.existsSync(path.join(MIGRATION_DIR, ".data-cli-test")));
    // DB langsung harus localhost untuk local
    assert.equal(run("transform-load.ts", ["--target", "local", "--run-dir", path.join(root, "d")], { SUPABASE_STAGING_DB_URL: "postgresql://postgres:x@db.prod.example.test:5432/postgres" }).status, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transform-load: prasyarat — manifest export tidak ada atau sha256 berkas tidak cocok → exit 5; --only salah → exit 2", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-cli-"));
  try {
    const rd = path.join(root, "run");
    // manifest hilang (run-dir kosong)
    const noManifest = run("transform-load.ts", ["--target", "local", "--run-dir", rd]);
    assert.equal(noManifest.status, 5);
    assert.match(noManifest.stderr, /manifest\.json tidak ada/);
    // manifest ada tapi sha256 tidak cocok
    fs.writeFileSync(path.join(rd, "export", "tables", "users.jsonl"), '{"$id":"x"}\n');
    fs.writeFileSync(path.join(rd, "export", "manifest.json"), JSON.stringify({ complete: true, tables: { users: { rows: 1, sha256: "0".repeat(64) } } }));
    const bad = run("transform-load.ts", ["--target", "local", "--run-dir", rd]);
    assert.equal(bad.status, 5);
    assert.match(bad.stderr, /sha256 berkas export tabel users tidak cocok/);
    // manifest tidak lengkap
    fs.writeFileSync(path.join(rd, "export", "manifest.json"), JSON.stringify({ complete: false, tables: {} }));
    assert.equal(run("transform-load.ts", ["--target", "local", "--run-dir", rd]).status, 5);
    // --only tak dikenal ditolak sebelum menyentuh apa pun
    assert.equal(run("transform-load.ts", ["--target", "local", "--run-dir", rd, "--only", "tabel_palsu"]).status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
