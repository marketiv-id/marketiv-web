import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { PgAuthAdmin, RestAuthAdmin } from "../lib/auth-port.ts";
import { EXIT, GuardError, PrereqError } from "../lib/exit.ts";
import { ADMIN_ALLOWLIST, decideHash, normalizeEmail, planAccount } from "../lib/import-users-logic.ts";
import { runImportUsers, type ImportUsersOptions, type ImportUsersSummary } from "../lib/import-users-run.ts";
import { readJsonl } from "../lib/jsonl.ts";
import { readJson } from "../lib/manifest.ts";
import type { RejectRecord, StepState } from "../lib/types.ts";
import { tmpRun } from "./export-mock.ts";
import {
  A5_ID,
  ADMIN_ID,
  GOOGLE_ID,
  IMPOSTER_ID,
  MemAuthPort,
  MemStore,
  PII,
  U2_ID,
  VARIANT_A,
  VARIANT_B,
  getArgon2Sync,
  makeFixture,
  makePhc,
  readAllRunText,
  verifyPhc,
  writeExport,
  writeJsonlFile,
} from "./import-users-mock.ts";

type Run = ReturnType<typeof tmpRun>["run"];

function opts(run: Run, extra: Partial<ImportUsersOptions> = {}): ImportUsersOptions {
  return { run, kind: "test", target: "local", noPasswords: false, dryRun: false, resume: false, echo: false, ...extra };
}

async function go(run: Run, port: MemAuthPort, store: MemStore, extra: Partial<ImportUsersOptions> = {}): Promise<ImportUsersSummary> {
  return runImportUsers({ port, store }, opts(run, extra));
}

const byLegacy = (port: MemAuthPort, id: string) => port.users.find((u) => u.appMetadata.legacy_user_id === id);

test("logika: email, keputusan hash, allowlist", () => {
  assert.equal(normalizeEmail("  A.B@Contoh.TEST "), "a.b@contoh.test");
  assert.equal(normalizeEmail("   "), null);
  assert.equal(normalizeEmail(undefined), null);
  assert.deepEqual(ADMIN_ALLOWLIST, ["6a8cd8c4002ecd2aac61"]);
  assert.equal(decideHash("$argon2id$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA", false).decision, "imported");
  assert.equal(decideHash("$argon2i$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA", false).decision, "imported");
  assert.equal(decideHash("$argon2d$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA", false).decision, "imported");
  assert.equal(decideHash("$argon2id$v=19$m=1,t=1,p=1$c2FsdA$aGFzaA", true).decision, "disabled");
  assert.equal(decideHash("", false).decision, "absent");
  assert.equal(decideHash(undefined, false).decision, "absent");
  assert.equal(decideHash("$2b$10$bcrypthash", false).decision, "unsupported");
  const p = planAccount({ $id: "x1", email: "A@B.test", password: "" }, { noPasswords: false });
  assert.ok(p.ok);
  assert.equal(p.plan.emailConfirm, false);
  assert.deepEqual(p.plan.appMetadata, { legacy_user_id: "x1", migrated_from: "appwrite" });
});

test("impor: akun dibuat, email lowercase, email_confirm, hash utuh (2 varian), Google tanpa hash, A5 tetap, peta terisi", async () => {
  const t = tmpRun();
  try {
    const fx = makeFixture();
    writeExport(t.run, fx);
    const port = new MemAuthPort();
    const store = new MemStore();
    const s = await go(t.run, port, store);

    assert.equal(s.exitCode, EXIT.OK);
    assert.deepEqual(
      { read: s.read, created: s.created, skipped_existing: s.skipped_existing, adopted: s.adopted, rejected: s.rejected, no_password: s.no_password, admin_marked: s.admin_marked },
      { read: 5, created: 5, skipped_existing: 0, adopted: 0, rejected: 0, no_password: 1, admin_marked: 1 },
    );
    assert.equal(s.map_total, 5);
    assert.equal(s.verified, true);
    assert.equal(port.users.length, 5);
    assert.equal(port.createCalls, 5);

    // email lowercase + trim
    assert.equal(byLegacy(port, ADMIN_ID)?.email, PII.adminEmail);
    // email_confirm = Boolean(emailVerification)
    assert.equal(byLegacy(port, ADMIN_ID)?.emailConfirm, true);
    assert.equal(byLegacy(port, U2_ID)?.emailConfirm, false);
    // hash diteruskan UTUH untuk kedua varian (m=65536,t=4,p=3 dan m=7168,t=5,p=1)
    assert.equal(byLegacy(port, ADMIN_ID)?.passwordHash, fx.hashes.admin);
    assert.match(fx.hashes.admin, /^\$argon2id\$v=19\$m=65536,t=4,p=3\$/);
    assert.equal(byLegacy(port, U2_ID)?.passwordHash, fx.hashes.u2);
    assert.match(fx.hashes.u2, /^\$argon2id\$v=19\$m=7168,t=5,p=1\$/);
    // akun Google: tanpa hash (properti tidak ada, bukan string kosong)
    assert.ok(!("passwordHash" in (byLegacy(port, GOOGLE_ID) ?? {})));
    // A5 (tanpa baris tabel users) tetap diimpor dan dipetakan, legacy_users_row_id kosong
    assert.ok(byLegacy(port, A5_ID));
    assert.equal(store.map.get(A5_ID)?.legacyUsersRowId, null);
    // legacy_users_row_id dari tabel users (≠ ID Auth)
    assert.equal(store.map.get(ADMIN_ID)?.legacyUsersRowId, "rowAdmin000000000001");
    assert.equal(store.map.get(GOOGLE_ID)?.legacyUsersRowId, "rowGoogle0000000003");
    // app_metadata
    assert.deepEqual(byLegacy(port, U2_ID)?.appMetadata, { legacy_user_id: U2_ID, migrated_from: "appwrite" });
    // peta menunjuk ke id akun Auth yang dibuat
    for (const [legacy, v] of store.map) assert.equal(v.userId, byLegacy(port, legacy)?.id);
    // state selesai
    assert.equal(readJson<StepState>(t.run.p("state", "import-users.json"))?.status, "done");
    assert.ok(!fs.existsSync(t.run.p("rejects", "import-users.jsonl")));
  } finally {
    t.cleanup();
  }
});

test("allowlist admin: hanya 6a8cd8c4002ecd2aac61 dapat role admin (label/prefs admin lain diabaikan)", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const port = new MemAuthPort();
    await go(t.run, port, new MemStore());
    const admins = port.users.filter((u) => u.appMetadata.role === "admin");
    assert.deepEqual(admins.map((u) => u.appMetadata.legacy_user_id), [ADMIN_ID]);
    // pura-pura admin (labels:["admin"], prefs.role:"admin") tidak mendapat role apa pun
    assert.ok(!("role" in (byLegacy(port, IMPOSTER_ID)?.appMetadata ?? {})));
    for (const u of port.users) assert.ok(u.appMetadata.role === undefined || u.appMetadata.legacy_user_id === ADMIN_ID);
  } finally {
    t.cleanup();
  }
});

test("idempoten: run ke-2 membuat 0, tidak ada user ganda, hash/peta tak berubah", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const port = new MemAuthPort();
    const store = new MemStore();
    await go(t.run, port, store);
    const usersBefore = JSON.stringify(port.users);
    const mapBefore = JSON.stringify([...store.map]);
    const calls = port.createCalls;

    const s2 = await go(t.run, port, store);
    assert.equal(s2.exitCode, EXIT.OK);
    assert.equal(s2.created, 0);
    assert.equal(s2.skipped_existing, 5);
    assert.equal(s2.rejected, 0);
    assert.equal(s2.no_password, 0);
    assert.equal(s2.admin_marked, 0);
    assert.equal(s2.map_total, 5);
    assert.equal(s2.verified, true);
    assert.equal(port.createCalls, calls, "createUser tidak dipanggil lagi");
    assert.equal(port.users.length, 5);
    assert.equal(JSON.stringify(port.users), usersBefore);
    assert.equal(JSON.stringify([...store.map]), mapBefore);
  } finally {
    t.cleanup();
  }
});

test("'already registered' dicocokkan lewat legacy_user_id (run putus sebelum peta ditulis) = adopsi, bukan akun ganda", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const port = new MemAuthPort();
    const store = new MemStore();
    // Akun budi sudah ada di Auth (dibuat run sebelumnya) tapi peta kosong.
    const pre = port.seed(PII.u2Email, { legacy_user_id: U2_ID, migrated_from: "appwrite" });
    const s = await go(t.run, port, store);
    assert.equal(s.exitCode, EXIT.OK);
    assert.equal(s.adopted, 1);
    assert.equal(s.created, 4);
    assert.equal(port.users.length, 5);
    assert.equal(store.map.get(U2_ID)?.userId, pre.id);
    assert.equal(s.verified, true);
  } finally {
    t.cleanup();
  }
});

test("email milik akun lain = reject email_dipakai_akun_lain (berkas + migration_rejects), exit 1, akun lain tetap diimpor", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const port = new MemAuthPort();
    const store = new MemStore();
    port.seed(PII.u2Email, { legacy_user_id: "akun-lain-bukan-budi" });
    const s = await go(t.run, port, store);
    assert.equal(s.exitCode, EXIT.REJECTS);
    assert.equal(s.rejected, 1);
    assert.equal(s.created, 4);
    assert.ok(!store.map.has(U2_ID));
    // verifikasi tidak menghitung akun yang direject
    assert.equal(s.verified, true);

    const rejects = await readJsonl<RejectRecord>(t.run.p("rejects", "import-users.jsonl"));
    assert.deepEqual(rejects, [{ sourceTable: "auth_users", sourceId: U2_ID, reason: "email_dipakai_akun_lain" }]);
    assert.equal(store.rejects.length, 1);
    assert.equal(store.rejects[0].runId, t.run.runId);
    assert.equal(store.rejects[0].rec.sourceTable, "auth_users");
    assert.equal(store.rejects[0].rec.reason, "email_dipakai_akun_lain");
    assert.equal(readJson<StepState>(t.run.p("state", "import-users.json"))?.status, "failed");
  } finally {
    t.cleanup();
  }
});

test("email ganda di dalam export: akun kedua direject (tidak ada user ganda)", async () => {
  const t = tmpRun();
  try {
    const fx = makeFixture();
    fx.authRows.push({ $id: "dupdupdupdupdupdup01", email: PII.u2Email.toUpperCase(), password: "", emailVerification: false });
    writeExport(t.run, fx);
    const port = new MemAuthPort();
    const s = await go(t.run, port, new MemStore());
    assert.equal(s.rejected, 1);
    assert.equal(s.created, 5);
    assert.equal(port.users.length, 5);
    assert.equal((await readJsonl<RejectRecord>(t.run.p("rejects", "import-users.jsonl")))[0].sourceId, "dupdupdupdupdupdup01");
  } finally {
    t.cleanup();
  }
});

test("akun tanpa email = reject auth_tanpa_email; error GoTrue lain = auth_error:<kode>", async () => {
  const t = tmpRun();
  try {
    const fx = makeFixture();
    fx.authRows.push({ $id: "noemailnoemail000001", email: "", password: "", emailVerification: false });
    fx.authRows.push({ $id: "noemailnoemail000002", password: "", emailVerification: false });
    writeExport(t.run, fx);
    const port = new MemAuthPort();
    port.failEmails.set(PII.a5Email, "validation_failed");
    const store = new MemStore();
    const s = await go(t.run, port, store);
    assert.equal(s.exitCode, EXIT.REJECTS);
    assert.equal(s.rejected, 3);
    assert.equal(s.created, 4);
    const rj = await readJsonl<RejectRecord>(t.run.p("rejects", "import-users.jsonl"));
    assert.deepEqual(
      rj.map((r) => [r.sourceId, r.reason]).sort(),
      [
        [A5_ID, "auth_error:validation_failed"],
        ["noemailnoemail000001", "auth_tanpa_email"],
        ["noemailnoemail000002", "auth_tanpa_email"],
      ],
    );
    assert.equal(store.rejects.length, 3);
  } finally {
    t.cleanup();
  }
});

test("--no-passwords: tidak ada hash diteruskan, semua dihitung no_password", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const port = new MemAuthPort();
    const s = await go(t.run, port, new MemStore(), { noPasswords: true });
    assert.equal(s.created, 5);
    assert.equal(s.no_password, 5);
    for (const u of port.users) assert.ok(!("passwordHash" in u));
  } finally {
    t.cleanup();
  }
});

test("hash non-Argon2 tidak diteruskan (akun dibuat tanpa hash)", async () => {
  const t = tmpRun();
  try {
    const fx = makeFixture();
    fx.authRows = [{ $id: "bcryptbcrypt00000001", email: "b@contoh-pii.test", password: "$2b$10$abcdefghijklmnopqrstuv", emailVerification: true }];
    writeExport(t.run, fx, { usersTable: false });
    const port = new MemAuthPort();
    const s = await go(t.run, port, new MemStore());
    assert.equal(s.created, 1);
    assert.equal(s.no_password, 1);
    assert.ok(!("passwordHash" in port.users[0]));
  } finally {
    t.cleanup();
  }
});

test("--dry-run: menghitung & memvalidasi, tidak menulis apa pun (port, peta, state, rejects)", async () => {
  const t = tmpRun();
  try {
    const fx = makeFixture();
    fx.authRows.push({ $id: "noemailnoemail000001", email: "", password: "", emailVerification: false });
    writeExport(t.run, fx);
    const port = new MemAuthPort();
    const store = new MemStore();
    const s = await go(t.run, port, store, { dryRun: true });
    assert.equal(s.dryRun, true);
    assert.equal(s.created, 0);
    assert.equal(s.would_create, 5);
    assert.equal(s.read, 6);
    assert.equal(s.rejected, 1, "validasi tetap berjalan");
    assert.equal(s.admin_marked, 1);
    assert.equal(s.no_password, 1);
    assert.equal(s.exitCode, EXIT.REJECTS);
    assert.equal(s.map_total, null);
    assert.equal(s.verified, null);
    assert.equal(port.createCalls, 0);
    assert.equal(port.findCalls, 0);
    assert.equal(port.users.length, 0);
    assert.equal(store.upserts, 0);
    assert.equal(store.map.size, 0);
    assert.equal(store.rejects.length, 0);
    assert.ok(!fs.existsSync(t.run.p("state", "import-users.json")));
    assert.ok(!fs.existsSync(t.run.p("rejects", "import-users.jsonl")));
  } finally {
    t.cleanup();
  }
});

test("--only dan --limit memilih subset akun", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const port = new MemAuthPort();
    const store = new MemStore();
    const s = await go(t.run, port, store, { only: [U2_ID, A5_ID, "tidak-ada-id"] });
    assert.equal(s.read, 2);
    assert.equal(s.created, 2);
    assert.deepEqual([...store.map.keys()].sort(), [A5_ID, U2_ID].sort());
    assert.equal(s.verified, true);

    const t2 = tmpRun("20261217T102031Z-test-local");
    try {
      writeExport(t2.run, makeFixture());
      const s2 = await go(t2.run, new MemAuthPort(), new MemStore(), { limit: 2 });
      assert.equal(s2.read, 2);
      assert.equal(s2.created, 2);
    } finally {
      t2.cleanup();
    }
  } finally {
    t.cleanup();
  }
});

test("--resume melanjutkan dari kursor; input berubah = mulai dari awal (tetap idempoten)", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    // Port yang putus (lempar error) pada pembuatan ke-3.
    const port = new MemAuthPort();
    const orig = port.createUser.bind(port);
    port.createUser = async (input) => {
      if (port.createCalls === 2) throw new Error("jaringan putus");
      return orig(input);
    };
    const store = new MemStore();
    await assert.rejects(go(t.run, port, store), /jaringan putus/);
    assert.equal(store.map.size, 2);
    const st = readJson<StepState>(t.run.p("state", "import-users.json"));
    assert.equal(st?.status, "failed");

    port.createUser = orig;
    const s = await go(t.run, port, store, { resume: true });
    assert.equal(s.exitCode, EXIT.OK);
    assert.equal(s.created, 5, "akumulasi: 2 dari run putus + 3 sekarang");
    assert.equal(s.read, 5);
    assert.equal(port.users.length, 5);
    assert.equal(s.verified, true);

    // Input berubah: cursor lama tidak dipakai; semua dilewati lewat peta (bukan dibuat ulang).
    const fx2 = makeFixture();
    fx2.authRows.push({ $id: "tambahan00000000001", email: "tambahan@contoh-pii.test", password: "", emailVerification: false });
    writeExport(t.run, fx2);
    const s2 = await go(t.run, port, store, { resume: true });
    assert.equal(s2.read, 6);
    assert.equal(s2.created, 1);
    assert.equal(s2.skipped_existing, 5);
    assert.equal(port.users.length, 6);
  } finally {
    t.cleanup();
  }
});

test("verifikasi akhir: peta tidak memuat akun terimpor = verified false, exit 1", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const store = new MemStore();
    store.dropUpserts = true; // upsert "sukses" tapi tidak tersimpan
    const s = await go(t.run, new MemAuthPort(), store);
    assert.equal(s.verified, false);
    assert.equal(s.exitCode, EXIT.REJECTS);
  } finally {
    t.cleanup();
  }
});

test("upsert peta gagal = reject legacy_user_map:<kode> (hanya kode)", async () => {
  const t = tmpRun();
  try {
    writeExport(t.run, makeFixture());
    const store = new MemStore();
    store.failUpsertCode = "23505";
    const s = await go(t.run, new MemAuthPort(), store);
    assert.equal(s.rejected, 5);
    assert.equal(s.created, 0);
    const rj = await readJsonl<RejectRecord>(t.run.p("rejects", "import-users.jsonl"));
    assert.ok(rj.every((r) => r.reason === "legacy_user_map:23505"));
  } finally {
    t.cleanup();
  }
});

test("input auth/users.jsonl tidak ada = PrereqError (exit 5)", async () => {
  const t = tmpRun();
  try {
    await assert.rejects(go(t.run, new MemAuthPort(), new MemStore()), (e: unknown) => e instanceof PrereqError && e.exitCode === EXIT.PREREQ);
  } finally {
    t.cleanup();
  }
});

test("tidak ada email/nama/hash/salt di log, state, rejects, run.json, ringkasan", async () => {
  const t = tmpRun();
  try {
    const fx = makeFixture();
    fx.authRows.push({ $id: "noemailnoemail000001", email: "", name: "Tanpa Email Rahasia", password: "", emailVerification: false });
    writeExport(t.run, fx);
    const port = new MemAuthPort();
    port.seed(PII.u2Email, { legacy_user_id: "akun-lain" }); // memicu reject
    port.failEmails.set(PII.a5Email, "validation_failed");
    const s1 = await go(t.run, port, new MemStore(), { echo: false });
    const s2 = await go(t.run, port, new MemStore(), { echo: false }); // run ke-2 dengan peta kosong: adopsi/reject lagi
    const all = readAllRunText(t.run) + JSON.stringify(s1) + JSON.stringify(s2);
    assert.ok(all.length > 200, "ada isi untuk diperiksa");

    const secrets = [
      ...Object.values(PII).map((v) => v.trim().toLowerCase()),
      "contoh-pii.test",
      "nama rahasia",
      "budi rahasia",
      "tanpa email rahasia",
      ...Object.values(fx.hashes),
      "$argon2",
      "salt-admin",
    ];
    const hay = all.toLowerCase();
    for (const secret of secrets) assert.ok(!hay.includes(secret.toLowerCase()), `bocor: ${secret.slice(0, 12)}…`);
    // salt/tag base64 dari hash juga tidak boleh muncul
    for (const h of Object.values(fx.hashes)) {
      const parts = h.split("$");
      assert.ok(!all.includes(parts[4]) && !all.includes(parts[5]));
    }
    // Event log: hanya field allowlist
    const lines = fs.readFileSync(t.run.p("logs", "import-users.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    const allowed = new Set(["ts", "level", "run", "step", "event", "table", "count", "ms", "reason", "id"]);
    for (const l of lines) for (const k of Object.keys(l)) assert.ok(allowed.has(k), `field tak diizinkan: ${k}`);
  } finally {
    t.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Hash Argon2: bukti tingkat unit bahwa hash PHC yang diteruskan valid untuk password uji
// (login GoTrue asli hanya bisa diuji pemilik).
// ---------------------------------------------------------------------------

test("hash Argon2 sintetis kedua varian: diteruskan utuh dan valid (hitung ulang salt+params == digest)", async (tctx) => {
  if (typeof getArgon2Sync() !== "function") {
    tctx.skip("crypto.argon2Sync tidak tersedia (butuh Node >= 24.7)");
    return;
  }
  const t = tmpRun();
  try {
    const fx = makeFixture();
    writeExport(t.run, fx);
    const port = new MemAuthPort();
    await go(t.run, port, new MemStore());

    const cases: Array<[string, string, string, RegExp]> = [
      [ADMIN_ID, "sandi-uji-admin", "salah-sandi", /m=65536,t=4,p=3/],
      [U2_ID, "sandi-uji-budi", "salah-sandi", /m=7168,t=5,p=1/],
      [A5_ID, "sandi-uji-a5", "salah-sandi", /m=65536,t=4,p=3/],
    ];
    for (const [id, good, bad, params] of cases) {
      const passed = byLegacy(port, id)?.passwordHash;
      assert.ok(passed, "hash diteruskan");
      assert.match(passed, params);
      assert.equal(verifyPhc(passed, good), true, "password benar cocok dengan hash yang diteruskan");
      assert.equal(verifyPhc(passed, bad), false, "kontrol negatif: password salah ditolak");
    }
    // Pembangkit PHC deterministik: salt+params sama menghasilkan hash identik byte-per-byte.
    assert.equal(makePhc("sandi-uji-budi", VARIANT_B, Buffer.from("salt-budi-0002xxx")), fx.hashes.u2);
    assert.notEqual(makePhc("sandi-uji-budi", VARIANT_A, Buffer.from("salt-budi-0002xxx")), fx.hashes.u2);
  } finally {
    t.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Port
// ---------------------------------------------------------------------------

test("PgAuthAdmin menolak target selain local (GuardError); local diterima", () => {
  const fake = { query: async () => ({ rows: [] }) };
  assert.throws(() => new PgAuthAdmin(fake, "staging"), (e: unknown) => e instanceof GuardError && e.exitCode === EXIT.GUARD);
  assert.doesNotThrow(() => new PgAuthAdmin(fake, "local"));
});

test("RestAuthAdmin: map error GoTrue, kirim password_hash utuh, listUsers dibaca SEKALI", async () => {
  const sent: Array<Record<string, unknown>> = [];
  let listCalls = 0;
  const pages = [
    Array.from({ length: 2 }, (_, i) => ({ id: `u-${i}`, app_metadata: { legacy_user_id: `L${i}` } })),
    [{ id: "u-2", app_metadata: { legacy_user_id: "L2" } }],
  ];
  const fakeClient = {
    auth: {
      admin: {
        createUser: async (attrs: Record<string, unknown>) => {
          sent.push(attrs);
          if (attrs.email === "dup@x.test") return { data: { user: null }, error: { code: "email_exists", status: 422, message: "A user with this email address has already been registered dup@x.test" } };
          if (attrs.email === "rate@x.test") return { data: { user: null }, error: { code: "over_request_rate_limit", status: 429, message: "rate rate@x.test" } };
          if (attrs.email === "legacy422@x.test") return { data: { user: null }, error: { status: 422, message: "Email already registered" } };
          return { data: { user: { id: "new-id" } }, error: null };
        },
        listUsers: async ({ page }: { page: number; perPage: number }) => {
          listCalls++;
          return { data: { users: pages[page - 1] ?? [] }, error: null };
        },
      },
    },
  };
  const rest = new RestAuthAdmin(fakeClient as never, { pageSize: 2 });
  const hash = "$argon2id$v=19$m=7168,t=5,p=1$c2FsdA$aGFzaA";
  assert.deepEqual(await rest.createUser({ email: "ok@x.test", emailConfirm: true, passwordHash: hash, appMetadata: { legacy_user_id: "L9" } }), { id: "new-id" });
  assert.equal(sent[0].password_hash, hash);
  assert.equal(sent[0].email_confirm, true);
  assert.deepEqual(sent[0].app_metadata, { legacy_user_id: "L9" });
  await rest.createUser({ email: "google@x.test", emailConfirm: false, appMetadata: {} });
  assert.ok(!("password_hash" in sent[1]), "tanpa hash: properti tidak dikirim");

  assert.deepEqual(await rest.createUser({ email: "dup@x.test", emailConfirm: false, appMetadata: {} }), { error: "already_registered", code: "email_exists" });
  assert.deepEqual(await rest.createUser({ email: "legacy422@x.test", emailConfirm: false, appMetadata: {} }), { error: "already_registered", code: "422" });
  const other = await rest.createUser({ email: "rate@x.test", emailConfirm: false, appMetadata: {} });
  assert.deepEqual(other, { error: "other", code: "over_request_rate_limit" });
  assert.ok(!JSON.stringify(other).includes("rate@x.test"));

  assert.deepEqual(await rest.findByLegacyId("L1"), { id: "u-1" });
  assert.deepEqual(await rest.findByLegacyId("L2"), { id: "u-2" });
  assert.equal(await rest.findByLegacyId("L404"), null);
  assert.equal(listCalls, 2, "dua halaman, sekali saja (tidak per akun)");
});

test("writeJsonlFile helper menulis berkas kosong tanpa error", () => {
  const t = tmpRun();
  try {
    writeJsonlFile(t.run.p("export", "auth", "users.jsonl"), []);
    assert.equal(fs.readFileSync(t.run.p("export", "auth", "users.jsonl"), "utf8"), "");
  } finally {
    t.cleanup();
  }
});
