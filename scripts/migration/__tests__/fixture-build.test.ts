import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CAMPAIGN_BRIEFS_V2_ID } from "../mapping.ts";
import { ledgerDirection } from "../lib/transform-ledger.ts";
import { ADMIN_ALLOWLIST } from "../lib/transform-rules.ts";
import {
  ALL_TABLE_IDS,
  ARGON2_VARIANTS,
  FIXTURE_TEST_PASSWORD,
  argon2idPhc,
  buildFixture,
  writeFixture,
  type FixtureData,
} from "../lib/transform-fixture.ts";
import type { Row } from "../lib/types.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAKE_FIXTURE = path.resolve(HERE, "..", "make-fixture.ts");

// build sekali per varian (argon2 memakan ~0,3 dtk)
const clean = buildFixture();
const anom = buildFixture({ anomalies: true });

const PHC_RE = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

test("fixture bersih: 32 tabel sumber, bentuk baris Appwrite ($id/$createdAt/$updatedAt/$permissions)", () => {
  assert.equal(ALL_TABLE_IDS.length, 32);
  assert.deepEqual(Object.keys(clean.tables).sort(), [...ALL_TABLE_IDS].sort());
  for (const [t, rows] of Object.entries(clean.tables)) {
    for (const r of rows) {
      assert.ok(typeof r.$id === "string" && r.$id.length > 0, `${t}: $id`);
      assert.ok(typeof r.$createdAt === "string" && typeof r.$updatedAt === "string", `${t}: timestamp`);
      assert.ok(Array.isArray(r.$permissions), `${t}: $permissions`);
    }
  }
  const withPerms = Object.values(clean.tables).flat().filter((r) => (r.$permissions as string[]).length > 0).length;
  assert.ok(withPerms > 5, "sebagian baris punya $permissions");
  assert.equal(clean.expected.rejects.length, 0);
});

test("hash Argon2id sintetis: dua varian parameter, PHC valid, cocok dengan password uji; dua akun Google tanpa password", () => {
  const params = new Set<string>();
  let google = 0;
  for (const a of clean.authUsers) {
    if (a.password === null) {
      google++;
      assert.equal(a.hash, null);
      continue;
    }
    const m = PHC_RE.exec(String(a.password));
    assert.ok(m, `PHC valid: ${String(a.$id)}`);
    params.add(`${m[1]},${m[2]},${m[3]}`);
    // dihitung ulang dari password uji → membuktikan hash bukan password asli siapa pun
    const salt = Buffer.from(m[4], "base64");
    const out = (crypto as unknown as { argon2Sync: (alg: string, p: Record<string, unknown>) => Buffer }).argon2Sync("argon2id", {
      message: FIXTURE_TEST_PASSWORD, nonce: salt, parallelism: Number(m[3]), tagLength: 32, memory: Number(m[1]), passes: Number(m[2]),
    });
    assert.equal(out.toString("base64").replace(/=+$/, ""), m[5]);
  }
  assert.deepEqual([...params].sort(), ["65536,4,3", "7168,5,1"]);
  assert.equal(google, 2);
  assert.equal(argon2idPhc(FIXTURE_TEST_PASSWORD, ARGON2_VARIANTS.B, "s"), argon2idPhc(FIXTURE_TEST_PASSWORD, ARGON2_VARIANTS.B, "s")); // deterministik
});

test("tidak ada PII asli: semua email @example.test; tidak ada URL/hostname nyata selain placeholder", () => {
  const all = JSON.stringify([clean.tables, clean.authUsers, anom.tables]);
  const emails = all.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g) ?? [];
  assert.ok(emails.length > 10);
  for (const e of emails) assert.match(e, /@example\.test$/i, e);
  const hosts = new Set((all.match(/https?:\/\/([a-z0-9.-]+)/gi) ?? []).map((u) => new URL(u).hostname));
  assert.deepEqual([...hosts].sort(), ["example.test", "sgp.cloud.appwrite.io"]);
  assert.ok(!all.includes("6a8c45ef0023ae195594")); // project produksi nyata tidak muncul
});

test("skenario: admin allowlist, admin palsu, A5 tanpa baris users, A6 $id ≠ ID Auth, A1 dua campaign", () => {
  const authIds = new Set(clean.authUsers.map((a) => String(a.$id)));
  assert.ok(authIds.has(ADMIN_ALLOWLIST[0]));
  const users = clean.tables.users;
  const userIds = new Set(users.map((u) => String(u.userId)));
  assert.equal(users.filter((u) => u.role === "admin" || String(u.role).toLowerCase() === "admin").length, 2); // allowlist + palsu
  const orphanAuth = [...authIds].filter((id) => !userIds.has(id));
  assert.deepEqual(orphanAuth, [clean.authIds.noprofile]); // A5
  assert.ok(users.every((u) => u.$id !== u.userId)); // A6
  const a1 = clean.tables.campaigns.filter((c) => c.status === "active" && !clean.tables.payments.some((p) => p.campaign_id === c.$id && p.status === "paid"));
  assert.equal(a1.length, 2);
  assert.ok(a1.every((c) => c.budget === 50000));
  assert.equal(clean.tables.campaign_briefs.length + clean.tables[CAMPAIGN_BRIEFS_V2_ID].length, 4); // brief gabungan
});

test("ledger non-nol dan KONSISTEN: wallet legacy = Σ ledger berarah; escrow held, payment paid, withdrawal requested/processing ada", () => {
  const sums = new Map<string, number>();
  for (const t of clean.tables.transactions) sums.set(String(t.userId), (sums.get(String(t.userId)) ?? 0) + ledgerDirection(String(t.type)) * Number(t.amount));
  const wallets = new Map(clean.tables.wallets.map((w) => [String(w.userId), Number(w.balance)]));
  for (const [user, bal] of sums) assert.equal(wallets.get(user), bal, `wallet ${user}`);
  for (const [user, bal] of wallets) assert.equal(sums.get(user) ?? 0, bal, `wallet ${user} tanpa ledger harus 0`);
  assert.ok([...sums.values()].some((v) => v > 0), "saldo non-nol");
  assert.ok(clean.tables.escrows.some((e) => e.status === "held"));
  assert.ok(clean.tables.payments.some((p) => p.status === "paid"));
  assert.deepEqual([...new Set(clean.tables.withdrawals.map((w) => w.status))].sort(), ["processing", "requested", "reversed"]);
  // setiap withdrawal punya ledger penarikan yang cocok
  for (const w of clean.tables.withdrawals) {
    assert.ok(clean.tables.transactions.some((t) => t.type === "withdrawal" && t.referenceId === w.$id && t.amount === w.amount), `ledger ${String(w.$id)}`);
  }
  // reward legacy memakai status matured (kode terbaru)
  assert.ok(clean.tables.transactions.filter((t) => t.referenceType === "campaign_submission").every((t) => t.status === "matured"));
});

test("user_files/deliverables dengan file: deliverable storage merujuk baris user_files dan blob ada", () => {
  const files = new Map(clean.tables.user_files.map((f) => [String(f.$id), f]));
  const deliv = clean.tables.deliverables.find((d) => d.source === "storage")!;
  assert.ok(files.has(String(deliv.fileId)));
  const uf = files.get(String(deliv.fileId))!;
  const bucketFiles = clean.storage[String(uf.bucketId)].files;
  assert.ok(bucketFiles.some((f) => f.fileId === uf.storageFileId));
  assert.ok(clean.storage["user-files"].blobs.has(String(uf.storageFileId)));
});

test("anomali: expected.json memuat reject persis; semua ID yang diharapkan ada di sumber", () => {
  const rejects = anom.expected.rejects;
  assert.ok(rejects.length >= 20);
  const reasons = new Set(rejects.map((r) => r.reason));
  for (const must of [
    "user_tidak_dikenal", "user_tidak_dikenal:user_id", "unique_violation:users_email_key", "wallet_tanpa_ledger",
    "wallet_selisih_ledger", "wallet_ganda", "reward_pending_belum_matang", "mature_digabung_ke_release", "mature_pending_ambigu",
    "check_violation:campaigns_status_check", "fk_violation:campaign_assets_campaign_id_fkey", "tanggal_tidak_valid:deadline",
    "unique_violation:transactions_reference_type_reference_id_type_key",
  ]) assert.ok(reasons.has(must), must);
  for (const r of rejects) {
    assert.ok(anom.tables[r.table]?.some((row) => row.$id === r.id), `${r.table}/${r.id} ada di sumber`);
  }
  assert.equal(new Set(rejects.map((r) => `${r.table}|${r.id}|${r.reason}`)).size, rejects.length, "tidak ada duplikat");
  assert.deepEqual(anom.expected.mode, { anomalies: true, syntheticLedger: false, scale: 1 });
  assert.ok(anom.expected.allowReject.includes("wallets:wallet_tanpa_ledger"));
});

test("--synthetic-ledger: dataset besar tetap konsisten (wallet = Σ ledger)", () => {
  const syn: FixtureData = buildFixture({ syntheticLedger: true, scale: 2 });
  assert.equal(syn.tables.users.length, clean.tables.users.length + 40);
  assert.ok(syn.tables.transactions.length > clean.tables.transactions.length + 60);
  const sums = new Map<string, number>();
  for (const t of syn.tables.transactions) sums.set(String(t.userId), (sums.get(String(t.userId)) ?? 0) + ledgerDirection(String(t.type)) * Number(t.amount));
  for (const w of syn.tables.wallets) assert.equal(Number(w.balance), sums.get(String(w.userId)) ?? 0, String(w.$id));
  assert.equal(syn.expected.rejects.length, 0);
  assert.deepEqual(syn.expected.mode, { anomalies: false, syntheticLedger: true, scale: 2 });
});

test("deterministik: dua kali build menghasilkan data identik", () => {
  const again = buildFixture();
  assert.equal(JSON.stringify(again.tables), JSON.stringify(clean.tables));
  assert.equal(JSON.stringify(again.authUsers), JSON.stringify(clean.authUsers));
});

test("writeFixture: layout run-dir (export/ + storage/ + expected.json), manifest sha256, kontrak _files.jsonl, blob cocok", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-fxw-"));
  try {
    const sum = writeFixture(root, clean);
    assert.equal(sum.tables, 32);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "export", "manifest.json"), "utf8"));
    assert.equal(manifest.complete, true);
    for (const id of ALL_TABLE_IDS) {
      const file = path.join(root, "export", "tables", `${id}.jsonl`);
      assert.equal(crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"), manifest.tables[id].sha256, id);
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      assert.equal(lines.length, manifest.tables[id].rows, id);
      for (const l of lines) JSON.parse(l);
    }
    assert.equal(fs.readFileSync(path.join(root, "export", "auth", "users.jsonl"), "utf8").split("\n").filter(Boolean).length, clean.authUsers.length);
    // storage: kontrak baris _files.jsonl + blob
    const keys = ["fileId", "bucket", "name", "mimeType", "sizeBytes", "sha256", "createdAt", "permissions", "ownerLegacyUserId", "ownerSource", "sharedWithLegacyUserIds"];
    let seen = 0;
    for (const bucket of fs.readdirSync(path.join(root, "storage")).filter((b) => fs.statSync(path.join(root, "storage", b)).isDirectory())) {
      const rows = fs.readFileSync(path.join(root, "storage", bucket, "_files.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Row);
      for (const r of rows) {
        assert.deepEqual(Object.keys(r), keys);
        const blob = fs.readFileSync(path.join(root, "storage", bucket, "blobs", String(r.fileId)));
        assert.equal(blob.length, r.sizeBytes);
        assert.equal(crypto.createHash("sha256").update(blob).digest("hex"), r.sha256);
        assert.ok(blob.length <= 4096, "blob kecil");
        seen++;
      }
    }
    assert.equal(seen, sum.files);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "expected.json"), "utf8")).rejects, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI make-fixture: menulis ke run-dir di luar repo; menolak di dalam repo (exit 3) dan flag tak dikenal (exit 2)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "i3-fxcli-"));
  const run = (args: string[]) => spawnSync(process.execPath, [MAKE_FIXTURE, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  try {
    const ok = run(["--out", path.join(root, "run"), "--anomalies"]);
    assert.equal(ok.status, 0, ok.stderr);
    const summary = JSON.parse(ok.stdout);
    assert.equal(summary.anomalies, true);
    assert.ok(summary.expectedRejects >= 20);
    assert.ok(fs.existsSync(path.join(root, "run", "export", "manifest.json")));
    assert.ok(fs.existsSync(path.join(root, "run", "expected.json")));

    const inRepo = run(["--out", path.join(HERE, "..", ".data-fixture-test")]);
    assert.equal(inRepo.status, 3);
    assert.ok(!fs.existsSync(path.join(HERE, "..", ".data-fixture-test")));
    assert.equal(run(["--out", path.join(root, "x"), "--bukan-flag"]).status, 2);
    assert.equal(run([]).status, 2);
    assert.equal(run(["--out", path.join(root, "y"), "--scale", "0"]).status, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("storage: owner/ownerSource/shared konsisten dengan lib/export-storage-logic (kontrak export-storage)", async () => {
  const { ownerFromPermissions } = await import("../lib/export-storage-logic.ts");
  let db = 0;
  for (const [bucket, b] of Object.entries(clean.storage)) {
    for (const f of b.files) {
      const fromPerms = ownerFromPermissions(f.permissions);
      if (f.ownerSource === "permissions") {
        assert.equal(fromPerms.owner, f.ownerLegacyUserId, `${bucket}/${f.fileId}`);
        assert.deepEqual(fromPerms.sharedWith, f.sharedWithLegacyUserIds, `${bucket}/${f.fileId}`);
      } else {
        db++;
        assert.equal(fromPerms.owner, null); // owner tidak terbaca dari izin → ditentukan dari DB
        assert.equal(f.ownerSource, "db");
        assert.ok(f.ownerLegacyUserId);
      }
    }
  }
  assert.equal(db, 1);
  // user-files dibagikan ke UMKM (read) dan hanya bucket privat yang punya sharedWith
  const shared = clean.storage["user-files"].files.find((f) => f.fileId === "file_deliv_1")!;
  assert.deepEqual(shared.sharedWithLegacyUserIds, [clean.authIds.umkm1]);
});
