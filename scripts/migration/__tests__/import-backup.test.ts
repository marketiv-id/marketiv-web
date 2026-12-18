import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { EXIT, GuardError } from "../lib/exit.ts";
import { runImportBackup } from "../lib/import-backup-run.ts";
import { openRunDir } from "../lib/run-dir.ts";
import { readJsonl } from "../lib/jsonl.ts";

const PROD = "6a8c45ef0023ae195594";

function mkBackup(opts: { projectId?: string; usersCount?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bk-"));
  for (const d of ["tables", "auth", "schema", "storage/logos/f1"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ createdAt: "2026-10-31T00:00:00Z", endpoint: "https://sgp.cloud.appwrite.io/v1", projectId: opts.projectId ?? PROD, databaseId: "db", tables: { users: opts.usersCount ?? 2, umkm_profiles: 1 }, buckets: { logos: { files: 1, bytes: 3 } } }));
  fs.writeFileSync(path.join(dir, "tables", "users.json"), JSON.stringify([{ $id: "r1", userId: "a1" }, { $id: "r2", userId: "a2" }]));
  fs.writeFileSync(path.join(dir, "tables", "umkm_profiles.json"), JSON.stringify([{ $id: "p1", userId: "a1", logoUrl: "https://x/v1/storage/buckets/logos/files/f1/view?project=p" }]));
  fs.writeFileSync(path.join(dir, "auth", "users.json"), JSON.stringify([{ $id: "a1", email: "a@example.test" }, { $id: "a2", email: "b@example.test" }]));
  fs.writeFileSync(path.join(dir, "storage", "logos", "files.json"), JSON.stringify([{ $id: "f1", name: "x.png", mimeType: "image/png", sizeOriginal: 3, $permissions: [] }]));
  fs.writeFileSync(path.join(dir, "storage", "logos", "f1", "x.png"), "abc");
  return dir;
}
const runDir = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bkrun-"));
  return { run: openRunDir({ runDir: path.join(root, "20261218T000000Z-test-local"), kind: "test", target: "local" }), root };
};

test("import-backup: layout run-dir, owner dari baris DB, manifest lengkap", async () => {
  const dir = mkBackup();
  const { run, root } = runDir();
  try {
    const s = await runImportBackup({ backupDir: dir, run, kind: "test", target: "local" });
    assert.equal(s.exitCode, EXIT.OK);
    assert.equal(s.totalRows, 3);
    assert.equal(s.authUsers, 2);
    assert.equal((await readJsonl(run.p("export", "tables", "users.jsonl"))).length, 2);
    const files = await readJsonl<{ ownerLegacyUserId: string; ownerSource: string; sha256: string }>(run.p("storage", "logos", "_files.jsonl"));
    assert.equal(files[0].ownerLegacyUserId, "a1");
    assert.equal(files[0].ownerSource, "db");
    assert.equal(fs.readFileSync(run.p("storage", "logos", "blobs", "f1"), "utf8"), "abc");
    assert.equal(JSON.parse(fs.readFileSync(run.p("export", "manifest.json"), "utf8")).complete, true);
    assert.equal(JSON.parse(fs.readFileSync(run.p("storage", "manifest.json"), "utf8")).complete, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("import-backup: jumlah baris beda dari manifest backup = exit 1 + export tak lengkap", async () => {
  const dir = mkBackup({ usersCount: 5 });
  const { run, root } = runDir();
  try {
    const s = await runImportBackup({ backupDir: dir, run, kind: "test", target: "local" });
    assert.equal(s.exitCode, EXIT.REJECTS);
    assert.equal(JSON.parse(fs.readFileSync(run.p("export", "manifest.json"), "utf8")).complete, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("import-backup: backup dari project yang bukan produksi dikenal ditolak (guard)", async () => {
  const dir = mkBackup({ projectId: "6a7c4a5d00027d86524c" });
  const { run, root } = runDir();
  try {
    await assert.rejects(() => runImportBackup({ backupDir: dir, run, kind: "test", target: "local" }), GuardError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
