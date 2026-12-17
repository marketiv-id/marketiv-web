/**
 * Uji reconcile TANPA database: backend REST dengan RestApi dalam memori + pembaca sumber.
 * Selalu jalan (tidak butuh Postgres). Jalur pg diuji di reconcile-integration.test.ts.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

import { CAMPAIGN_BRIEFS_V2_ID, TABLES } from "../mapping.ts";
import { restDb } from "../lib/reconcile-data.ts";
import { runReconcile } from "../lib/reconcile-run.ts";
import { extractFileRef, openSource } from "../lib/reconcile-source.ts";
import { ledgerDirection } from "../lib/reconcile-core.ts";
import type { Check, RestApi } from "../lib/reconcile-types.ts";
import type { Row } from "../lib/types.ts";
import { tmpRun } from "./export-mock.ts";
import { ADMIN_LEGACY } from "./reconcile-fixture.ts";

type Mem = Record<string, Row[]>;

/** RestApi dalam memori; view finance_reconciliation dihitung dari wallets + transactions. */
function memRest(mem: Mem, opts: { boom?: string } = {}): RestApi {
  const table = (name: string): Row[] => {
    if (opts.boom) throw new Error(opts.boom);
    if (name === "finance_reconciliation") {
      return (mem.wallets ?? []).map((w) => {
        const ledger = (mem.transactions ?? [])
          .filter((t) => t.user_id === w.user_id)
          .reduce((s, t) => s + ledgerDirection(String(t.type)) * Number(t.amount), 0);
        return { user_id: w.user_id, balance: w.balance, ledger_balance: ledger, diff: Number(w.balance) - ledger };
      });
    }
    return mem[name] ?? [];
  };
  return {
    async count(t) {
      return table(t).length;
    },
    async select(t, columns, orderBy) {
      return [...table(t)]
        .sort((a, b) => (String(a[orderBy]) < String(b[orderBy]) ? -1 : 1))
        .map((r) => Object.fromEntries(columns.map((c) => [c, r[c]])));
    },
    async listBuckets() {
      return ["avatars", "creator-banners", "logos", "portfolios", "campaign-assets", "deliverables", "fraud-evidence", "user-files"];
    },
  };
}

function baseMem(): Mem {
  return {
    users: [{ id: "u1", role: "admin" }, { id: "u2", role: "creator" }],
    legacy_user_map: [
      { legacy_user_id: ADMIN_LEGACY, user_id: "u1" },
      { legacy_user_id: "leg-2", user_id: "u2" },
    ],
    wallets: [
      { id: "w1", user_id: "u1", balance: 0, pending_balance: 0 },
      { id: "w2", user_id: "u2", balance: 5000, pending_balance: 0 },
    ],
    transactions: [{ id: "t1", user_id: "u2", type: "release", amount: 5000, status: "completed" }],
    escrows: [{ id: "e1", status: "held", amount: 100 }],
    payments: [{ id: "p1", status: "paid", amount: 70, total_amount: 72 }],
    withdrawals: [{ id: "wd1", status: "requested", amount: 40 }],
    migration_rejects: [],
  };
}

/** Tulis export tiruan yang cocok dengan Mem (sumber = target). */
function writeMiniExport(run: ReturnType<typeof tmpRun>["run"], mem: Mem): void {
  const tables: Record<string, { name: string; rows: number; sha256: string }> = {};
  const put = (id: string, rows: Row[]): void => {
    fs.writeFileSync(run.p("export", "tables", `${id}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
    tables[id] = { name: id, rows: rows.length, sha256: "x" };
  };
  for (const t of TABLES) {
    if (t.pg === "otp_rate_limits") continue;
    if (t.pg === "users") put("users", [{ $id: "r1", userId: ADMIN_LEGACY }, { $id: "r2", userId: "leg-2" }]);
    else if (t.pg === "wallets") put("wallets", [{ $id: "a", balance: 0, pendingBalance: 0 }, { $id: "b", balance: 5000, pendingBalance: 0 }]);
    else if (t.pg === "campaign_briefs") {
      put("campaign_briefs", []);
      put(CAMPAIGN_BRIEFS_V2_ID, []);
    } else {
      const rows = (mem[t.pg] ?? []).map((r) => ({ ...r, $id: String(r.id) }));
      put(t.sources[0], rows);
    }
  }
  fs.writeFileSync(run.p("export", "auth", "users.jsonl"), [{ $id: ADMIN_LEGACY }, { $id: "leg-2" }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  const appwriteTotals = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.rows]));
  fs.writeFileSync(run.p("export", "manifest.json"), JSON.stringify({ tables, appwriteTotals, authUsers: 2, authUsersTotal: 2, complete: true }));
}

async function go(mem: Mem, o: { failOnWarn?: boolean; boom?: string; exportMem?: Mem; allowReject?: string[]; cutover?: boolean } = {}) {
  const t = tmpRun();
  writeMiniExport(t.run, o.exportMem ?? mem);
  const res = await runReconcile({
    run: t.run,
    kind: "test",
    targetName: "local",
    db: restDb(memRest(mem, { boom: o.boom })),
    cutover: o.cutover ?? false,
    failOnWarn: o.failOnWarn ?? false,
    allowReject: o.allowReject ?? [],
    rejectsScope: "auto",
    allowedHosts: ["127.0.0.1"],
    signedCheck: false,
  });
  const by = (id: string): Check => res.report.checks.find((c) => c.id === id) as Check;
  return { res, by, cleanup: t.cleanup };
}

test("REST dalam memori: cek yang didukung PASS; f/h/k SKIPPED dihitung WARN; GO tanpa --fail-on-warn", async () => {
  const { res, by, cleanup } = await go(baseMem());
  try {
    assert.deepEqual(
      Object.fromEntries(res.report.checks.map((c) => [c.id, c.status])),
      {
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
        "l-content": "PASS",
      },
    );
    assert.equal(res.exitCode, 0);
    assert.equal(by("f-storage-files").countsAsWarn, true);
    assert.match(by("h-orphans").detail, /Dihitung WARN/);
    assert.equal(res.report.backend, "rest");
  } finally {
    cleanup();
  }
});

test("REST dalam memori: --fail-on-warn membuat SKIPPED (dihitung WARN) = NO-GO", async () => {
  const { res, cleanup } = await go(baseMem(), { failOnWarn: true });
  try {
    assert.equal(res.exitCode, 1);
    assert.equal(res.report.verdict, "NO-GO");
    assert.equal(res.report.counts.FAIL, 0);
    assert.equal(res.report.counts.SKIP_COUNTED_AS_WARN, 3);
  } finally {
    cleanup();
  }
});

test("REST dalam memori: saldo dirusak -> (b) FAIL dengan user; view finance_reconciliation ikut", async () => {
  const mem = baseMem();
  mem.wallets[1].balance = 5001;
  const { res, by, cleanup } = await go(mem, { exportMem: baseMem() });
  try {
    assert.equal(res.exitCode, 1);
    const b = by("b-wallet");
    assert.equal(b.status, "FAIL");
    const t = (b.items ?? []).join("\n");
    assert.match(t, /SELISIH user u2: balance=5001 ledger=5000 diff=1/);
    assert.match(t, /finance_reconciliation diff<>0: 1 baris/);
    assert.match(t, /Σ balance sumber=5000 != target=5001/);
  } finally {
    cleanup();
  }
});

test("REST dalam memori: baris hilang di target, escrow berbeda, user tanpa wallet", async () => {
  const mem = baseMem();
  mem.escrows[0].amount = 99;
  mem.transactions.push({ id: "t2", user_id: "u9", type: "release", amount: 1, status: "completed" });
  const { by, res, cleanup } = await go(mem, { exportMem: baseMem() });
  try {
    assert.equal(res.exitCode, 1);
    assert.equal(by("c-escrow-held").status, "FAIL");
    assert.match((by("b-wallet").items ?? []).join("\n"), /SELISIH user u9: punya transactions tetapi tidak punya wallet/);
    assert.equal(by("a-rows").status, "FAIL", "transactions sumber 1, target 2");
  } finally {
    cleanup();
  }
});

test("REST dalam memori (R1-S1): l-content menangkap amount berbeda; A4 admin lain", async () => {
  const src = baseMem();
  src.orders = [{ id: "or1", amount: 100, status: "escrow" }];
  const bad = baseMem();
  bad.orders = [{ id: "or1", amount: 1100, status: "escrow" }];
  bad.users[1].role = "admin";
  const { res, by, cleanup } = await go(bad, { exportMem: src });
  try {
    assert.equal(res.exitCode, 1);
    const t = (by("l-content").items ?? []).join("\n");
    assert.match(t, /SELISIH orders or1: amount sumber=100 target=1100/);
    assert.match(t, /SELISIH A4: admin di luar allowlist: leg-2/);
  } finally {
    cleanup();
  }
});

test("REST dalam memori (R1-T1): reject id yang masih termuat tak menutup baris hilang; run lain diabaikan; wildcard di cutover FAIL", async () => {
  const src = baseMem();
  src.notifications = [{ id: "n1" }, { id: "n2" }];
  const tgt = baseMem();
  tgt.notifications = [{ id: "n1" }]; // n2 hilang
  tgt.migration_rejects = [
    { id: 1, run_id: "20261217T102030Z-test-local", source_table: "notifications", source_id: "n1", reason: "x", created_at: null },
    { id: 2, run_id: "run-lain", source_table: "notifications", source_id: "n2", reason: "x", created_at: null },
  ];
  const a = await go(tgt, { exportMem: src, allowReject: ["notifications:*"] });
  try {
    assert.equal(a.res.exitCode, 1);
    assert.match((a.by("a-rows").items ?? []).join("\n"), /SELISIH notifications: sumber=2 target=1 rejects=0 selisih=1/);
    assert.match((a.by("a-rows").items ?? []).join("\n"), /INFO notifications: 1 reject parsial/);
    assert.equal(a.by("j-rejects").status, "PASS");
  } finally {
    a.cleanup();
  }
  const c = await go(baseMem(), { cutover: true, allowReject: ["notifications:*"] });
  try {
    assert.equal(c.by("j-rejects").status, "FAIL");
    assert.match(c.by("j-rejects").detail, /wildcard/);
  } finally {
    c.cleanup();
  }
});

test("error di dalam cek = FAIL tertutup; pesan error diredaksi (email/URL tak bocor)", async () => {
  const { res, by, cleanup } = await go(baseMem(), { boom: "gagal untuk rahasia@contoh.test di https://host.contoh.test/x?token=abc" });
  try {
    assert.equal(res.exitCode, 1);
    for (const id of ["a-rows", "b-wallet", "c-escrow-held", "g-urls"]) {
      assert.equal(by(id).status, "FAIL", id);
      assert.match(by(id).detail, /gagal tertutup/);
    }
    const all = JSON.stringify(res.report) + fs.readFileSync(res.mdPath as string, "utf8");
    assert.doesNotMatch(all, /rahasia@contoh\.test|host\.contoh\.test/);
  } finally {
    cleanup();
  }
});

test("restDb.query melempar RestUnsupportedError (tidak ada SQL lewat REST)", async () => {
  const db = restDb(memRest({}));
  await assert.rejects(() => db.query("select 1"), /tidak bisa dijalankan lewat REST/);
});

test("extractFileRef: toleran terhadap bentuk rekaman reject/path-map", () => {
  assert.deepEqual(extractFileRef({ sourceTable: "logos", sourceId: "f1", reason: "x" }), { bucket: "logos", fileId: "f1" });
  assert.deepEqual(extractFileRef({ sourceTable: "storage:logos", sourceId: "logos/f1" }), { bucket: "logos", fileId: "f1" });
  assert.deepEqual(extractFileRef({ bucket: "avatars", fileId: "a1", status: "rejected" }), { bucket: "avatars", fileId: "a1" });
  assert.deepEqual(extractFileRef({ bucketId: "portfolios", legacyFileId: "p1" }), { bucket: "portfolios", fileId: "p1" });
  assert.deepEqual(extractFileRef({ sourceTable: "x", sourceId: "y", detail: { bucket: "deliverables" } }), { bucket: "deliverables", fileId: "y" });
  assert.equal(extractFileRef({ sourceTable: "tabel_biasa", sourceId: "y" }), null);
});

test("openSource: authIds hanya mengembalikan $id (tanpa PII); berkas hilang = null/kosong", async () => {
  const t = tmpRun();
  try {
    const src = openSource(t.run);
    assert.equal(src.exportManifest(), null);
    assert.equal(src.storageManifest(), null);
    assert.equal(await src.authIds(), null);
    assert.equal(src.hasTable("users"), false);
    assert.deepEqual((await src.copyRejected()).sources, []);
    fs.writeFileSync(t.run.p("export", "auth", "users.jsonl"), JSON.stringify({ $id: "a1", email: "x@y.zz", password: "H" }) + "\n");
    assert.deepEqual(await src.authIds(), ["a1"]);
    fs.writeFileSync(t.run.p("storage", "path-map.jsonl"), JSON.stringify({ bucket: "logos", fileId: "l1", status: "rejected" }) + "\n" + JSON.stringify({ bucket: "logos", fileId: "l2", status: "ok", targetBucket: "portfolios" }) + "\n");
    const c = await src.copyRejected();
    assert.deepEqual([...c.rejected.keys()], ["logos/l1"]);
    assert.deepEqual(c.moved, [{ from: "logos", to: "portfolios" }]);
  } finally {
    t.cleanup();
  }
});
