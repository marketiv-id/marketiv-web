/**
 * Uji guard --target prod (lib/guard.ts, lib/supabase.ts, lib/env.ts, lib/cli.ts). Semua nilai PALSU; tidak ada koneksi
 * jaringan/DB (createClient dan pg.Pool malas: tidak membuka koneksi sebelum dipakai).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCli } from "../cli.ts";
import { readSupabaseEnv, supabaseEnvNames } from "../env.ts";
import { GuardError, UsageError } from "../exit.ts";
import {
  APPWRITE_PROD_PROJECT_ID,
  APPWRITE_STAGING_PROJECT_ID,
  SUPABASE_PROD_REF,
  SUPABASE_STAGING_REF,
  assertAppwriteKindForTarget,
  assertDbUrl,
  assertNoWildcardAllowReject,
  assertProdEnvClean,
  assertProdWriteFlags,
  assertServiceKeyMatchesRef,
  assertSupabaseTarget,
  denyProd,
  pinnedProdRef,
} from "../guard.ts";
import { createSupabase } from "../supabase.ts";

const PROD = "ysbarznhzltqvyzlduoo";
const STG = "zwrzwkesaetzbnajjxqc";
const PROD_URL = `https://${PROD}.supabase.co`;

/** Semua env yang dibaca/ditolak guard dikosongkan, lalu `env` diterapkan. Dipulihkan sesudahnya. */
const BASE: Record<string, string | undefined> = {
  SUPABASE_URL: undefined,
  SUPABASE_SERVICE_ROLE_KEY: undefined,
  SUPABASE_STAGING_REF: undefined,
  SUPABASE_STAGING_DB_URL: undefined,
  SUPABASE_PROD_URL: undefined,
  SUPABASE_PROD_SERVICE_ROLE_KEY: undefined,
  SUPABASE_PROD_DB_URL: undefined,
  SUPABASE_PROD_REF: undefined,
  APPWRITE_PROJECT_ID: undefined,
  APPWRITE_ENDPOINT: undefined,
  APPWRITE_STAGING_PROJECT_ID: undefined,
  APPWRITE_STAGING_ENDPOINT: undefined,
  APPWRITE_STAGING_API_KEY: undefined,
  APPWRITE_STAGING_DATABASE_ID: undefined,
};
function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const merged = { ...BASE, ...env };
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(merged)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
/** confirmRef: `null` = tidak mengirim --confirm-ref (undefined akan memicu nilai default parameter). */
const prodOk = (supabaseUrl = PROD_URL, confirmRef: string | null = PROD) => () =>
  assertSupabaseTarget({ target: "prod", supabaseUrl, ...(confirmRef !== null && { confirmRef }) });
const guardErr = (fn: () => unknown, re?: RegExp) => assert.throws(fn, (e: unknown) => e instanceof GuardError && (re === undefined || re.test((e as Error).message)));

test("pin: konstanta ref prod dan staging berbeda dan sesuai spesifikasi", () => {
  assert.equal(SUPABASE_PROD_REF, PROD);
  assert.equal(SUPABASE_STAGING_REF, STG);
  assert.notEqual(SUPABASE_PROD_REF, SUPABASE_STAGING_REF);
  assert.notEqual(APPWRITE_PROD_PROJECT_ID, "6a7c4a5d00027d86524c"); // project yang diabaikan tidak pernah jadi pin
  withEnv({}, () => assert.equal(pinnedProdRef(), PROD));
  withEnv({ SUPABASE_PROD_REF: PROD }, () => assert.equal(pinnedProdRef(), PROD));
});

test("pinnedProdRef: env SUPABASE_PROD_REF yang berbeda = ditolak (bukan override)", () => {
  withEnv({ SUPABASE_PROD_REF: STG }, () => guardErr(() => pinnedProdRef(), /SUPABASE_PROD_REF/));
  withEnv({ SUPABASE_PROD_REF: "abcdefghijklmnopqrst" }, () => {
    guardErr(() => pinnedProdRef());
    guardErr(prodOk("https://abcdefghijklmnopqrst.supabase.co", "abcdefghijklmnopqrst"));
  });
});

test("prod: lolos hanya dengan URL persis + --confirm-ref persis", () => {
  withEnv({}, () => {
    assert.doesNotThrow(prodOk());
    assert.doesNotThrow(prodOk(`${PROD_URL}/`)); // satu slash penutup (bentuk kanonik URL) diterima
    assert.doesNotThrow(prodOk(PROD_URL, PROD));
  });
  withEnv({ SUPABASE_PROD_REF: PROD }, () => assert.doesNotThrow(prodOk()));
});

test("prod: tanpa --confirm-ref atau --confirm-ref salah = ditolak", () => {
  withEnv({}, () => {
    guardErr(prodOk(PROD_URL, null), /confirm-ref/);
    guardErr(prodOk(PROD_URL, ""), /confirm-ref/);
    guardErr(prodOk(PROD_URL, STG), /confirm-ref/); // ref staging bukan konfirmasi prod
    guardErr(prodOk(PROD_URL, PROD.toUpperCase()), /confirm-ref/);
    guardErr(prodOk(PROD_URL, `${PROD} `), /confirm-ref/);
    guardErr(prodOk(PROD_URL, PROD.slice(0, -1)), /confirm-ref/);
    guardErr(prodOk(PROD_URL, `${PROD}x`), /confirm-ref/);
  });
});

test("prod: URL salah ditolak (http, userinfo, subdomain lain, ref staging, path, port, query, hash, huruf besar, host menempel)", () => {
  withEnv({}, () => {
    for (const bad of [
      `http://${PROD}.supabase.co`,
      `https://user@${PROD}.supabase.co`,
      `https://user:pass@${PROD}.supabase.co`,
      `https://evil.${PROD}.supabase.co`,
      `https://${PROD}.supabase.co.evil.com`,
      `https://evil.com/${PROD}.supabase.co`,
      `https://${PROD}.supabase.co@evil.com`,
      `https://evil.com@${PROD}.supabase.co.evil.com`,
      `https://${STG}.supabase.co`, // ref staging di jalur prod
      `https://${PROD}.supabase.co/rest/v1`,
      `https://${PROD}.supabase.co//`,
      `https://${PROD}.supabase.co:8443`,
      `https://${PROD}.supabase.co:443`,
      `https://${PROD}.supabase.co?x=1`,
      `https://${PROD}.supabase.co/#x`,
      `https://${PROD.toUpperCase()}.supabase.co`,
      `https://${PROD}.supabase.co `,
      ` https://${PROD}.supabase.co`,
      `https://${PROD}.supabase.in`,
      `https://${PROD}.supabase.com`,
      `https://xx${PROD}.supabase.co`,
      `https://${PROD}xx.supabase.co`,
      `http://127.0.0.1:54321`,
      `ftp://${PROD}.supabase.co`,
      "",
      "bukan url",
    ]) {
      guardErr(prodOk(bad), undefined);
    }
  });
});

test("prod: env campur ditolak (staging/lokal, Appwrite staging, project/endpoint Appwrite salah)", () => {
  const mixed: Array<Record<string, string>> = [
    { SUPABASE_URL: `https://${STG}.supabase.co` },
    { SUPABASE_URL: "http://127.0.0.1:54321" },
    { SUPABASE_SERVICE_ROLE_KEY: "palsu" },
    { SUPABASE_STAGING_REF: STG },
    { SUPABASE_STAGING_DB_URL: `postgresql://postgres:x@db.${STG}.supabase.co:5432/postgres` },
    { APPWRITE_STAGING_PROJECT_ID: APPWRITE_STAGING_PROJECT_ID },
    { APPWRITE_STAGING_ENDPOINT: "https://fra.cloud.appwrite.io/v1" },
    { APPWRITE_STAGING_API_KEY: "palsu" },
    { APPWRITE_PROJECT_ID: APPWRITE_STAGING_PROJECT_ID },
    { APPWRITE_PROJECT_ID: "6a7c4a5d00027d86524c" },
    { APPWRITE_ENDPOINT: "https://evil.example.com/v1" },
    { SUPABASE_PROD_REF: STG },
  ];
  for (const env of mixed) {
    withEnv(env, () => {
      guardErr(() => assertProdEnvClean(), undefined);
      guardErr(prodOk(), undefined); // URL/confirm-ref benar pun tetap ditolak
      guardErr(() => parseCli(["--target", "prod"]), undefined);
    });
  }
  withEnv({ APPWRITE_PROJECT_ID: APPWRITE_PROD_PROJECT_ID, APPWRITE_ENDPOINT: "https://fra.cloud.appwrite.io/v1" }, () => assert.doesNotThrow(() => assertProdEnvClean()));
  // pesan hanya menyebut NAMA env, tidak nilainya
  withEnv({ SUPABASE_SERVICE_ROLE_KEY: "rahasia-palsu-123" }, () => {
    try {
      assertProdEnvClean();
      assert.fail("harus melempar");
    } catch (e) {
      assert.match((e as Error).message, /SUPABASE_SERVICE_ROLE_KEY/);
      assert.doesNotMatch((e as Error).message, /rahasia-palsu-123/);
    }
  });
});

test("prod: URL prod palsu + ref staging di env ditolak lewat pinnedProdRef/clean", () => {
  withEnv({ SUPABASE_STAGING_REF: STG }, () => guardErr(prodOk()));
});

const DB = (host: string, user = "postgres", extra = "", port = ":5432") => `postgresql://${user}:pw-palsu@${host}${port}/postgres${extra}`;
test("assertDbUrl prod: direct dan pooler dengan user postgres.<ref prod> lolos", () => {
  withEnv({}, () => {
    for (const ok of [
      DB(`db.${PROD}.supabase.co`),
      DB(`db.${PROD}.supabase.co`, "postgres", "", ""),
      DB(`db.${PROD}.supabase.co`, "postgres", "", ":6543"),
      DB("aws-0-ap-southeast-1.pooler.supabase.com", `postgres.${PROD}`, "", ":6543"),
      DB("aws-1-ap-southeast-1.pooler.supabase.com", `postgres.${PROD}`),
      `postgres://postgres:pw-palsu@db.${PROD}.supabase.co:5432/postgres?sslmode=require`,
    ]) {
      assert.doesNotThrow(() => assertDbUrl({ target: "prod", dbUrl: ok }), ok);
    }
  });
});

test("assertDbUrl prod: ref staging, host lain, user salah, port aneh, override query, multi-host ditolak", () => {
  withEnv({}, () => {
    const bad = [
      DB(`db.${STG}.supabase.co`), // staging di jalur prod
      DB("aws-0-ap-southeast-1.pooler.supabase.com", `postgres.${STG}`),
      DB("aws-0-ap-southeast-1.pooler.supabase.com", "postgres"), // pooler tanpa ref di user
      DB("aws-0-ap-southeast-1.pooler.supabase.com", `postgres.${PROD}x`),
      DB("aws-0-ap-southeast-1.pooler.supabase.com", `postgres.${PROD}`).replace("pooler.supabase.com", "pooler.supabase.com.evil.com"),
      DB("evil.com", `postgres.${PROD}`),
      DB(`db.${PROD}.supabase.co.evil.com`),
      DB(`evil.com`, "postgres", `&x=db.${PROD}.supabase.co`),
      DB("localhost"),
      DB("127.0.0.1"),
      DB(`db.${PROD}.supabase.co`, "postgres", "", ":5433"),
      DB(`db.${PROD}.supabase.co`, "postgres", "", ":1"),
      `mysql://postgres:x@db.${PROD}.supabase.co:5432/postgres`,
      `https://db.${PROD}.supabase.co`,
      `db.${PROD}.supabase.co`,
      "",
    ];
    for (const b of bad) guardErr(() => assertDbUrl({ target: "prod", dbUrl: b }), undefined);
    for (const p of ["host", "hostaddr", "user", "service", "options", "port", "dbname", "password", "HOST", "Hostaddr"]) {
      guardErr(() => assertDbUrl({ target: "prod", dbUrl: DB(`db.${PROD}.supabase.co`, "postgres", `?${p}=x`) }), /membelokkan/);
    }
    guardErr(() => assertDbUrl({ target: "prod", dbUrl: `postgresql://postgres:pw@db.${PROD}.supabase.co,evil.com:5432/postgres` }), undefined);
    guardErr(() => assertDbUrl({ target: "prod", dbUrl: `postgresql://postgres:pw@evil.com,db.${PROD}.supabase.co:5432/postgres` }), undefined);
  });
});

test("assertDbUrl: pesan menyebut env milik target (SUPABASE_PROD_DB_URL vs SUPABASE_STAGING_DB_URL) dan tanpa nilai", () => {
  withEnv({}, () => {
    try {
      assertDbUrl({ target: "prod", dbUrl: DB("evil.example", "postgres", "") });
      assert.fail();
    } catch (e) {
      assert.match((e as Error).message, /SUPABASE_PROD_DB_URL/);
      assert.doesNotMatch((e as Error).message, /pw-palsu|evil\.example/);
    }
    try {
      assertDbUrl({ target: "staging", dbUrl: DB("evil.example") });
      assert.fail();
    } catch (e) {
      assert.match((e as Error).message, /SUPABASE_STAGING_DB_URL/);
    }
  });
});

test("regresi staging: URL staging + confirm-ref staging tetap lolos; ref prod ditolak di jalur staging", () => {
  withEnv({}, () => {
    assert.doesNotThrow(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${STG}.supabase.co`, confirmRef: STG }));
    guardErr(() => assertSupabaseTarget({ target: "staging", supabaseUrl: PROD_URL, confirmRef: PROD }));
    guardErr(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${STG}.supabase.co`, confirmRef: PROD }));
    guardErr(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${STG}.supabase.co`, confirmRef: undefined }));
    assert.doesNotThrow(() => assertDbUrl({ target: "staging", dbUrl: DB(`db.${STG}.supabase.co`) }));
    assert.doesNotThrow(() => assertDbUrl({ target: "staging", dbUrl: DB("aws-0-ap-southeast-1.pooler.supabase.com", `postgres.${STG}`) }));
    guardErr(() => assertDbUrl({ target: "staging", dbUrl: DB(`db.${PROD}.supabase.co`) })); // ref prod di jalur staging
    guardErr(() => assertDbUrl({ target: "staging", dbUrl: DB("aws-0-ap-southeast-1.pooler.supabase.com", `postgres.${PROD}`) }));
    assert.doesNotThrow(() => assertSupabaseTarget({ target: "local", supabaseUrl: "http://127.0.0.1:54321" }));
    assert.doesNotThrow(() => assertDbUrl({ target: "local", dbUrl: "postgresql://postgres@127.0.0.1:54329/postgres" }));
    guardErr(() => assertDbUrl({ target: "local", dbUrl: DB(`db.${PROD}.supabase.co`) }));
  });
});

test("staging: SUPABASE_PROD_* di env hanya dilog (nilai tidak dicetak), tidak dibaca", () => {
  const logged: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
  try {
    withEnv({ SUPABASE_PROD_URL: PROD_URL, SUPABASE_PROD_SERVICE_ROLE_KEY: "kunci-palsu-xyz" }, () =>
      assert.doesNotThrow(() => assertSupabaseTarget({ target: "staging", supabaseUrl: `https://${STG}.supabase.co`, confirmRef: STG })),
    );
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /SUPABASE_PROD_\*/);
  assert.match(logged[0], /tidak dibaca/);
  assert.doesNotMatch(logged[0], /kunci-palsu-xyz|ysbarz/);
});

test("env per target: SUPABASE_PROD_* hanya dibaca untuk prod; local/staging tidak pernah jatuh ke env prod dan sebaliknya", () => {
  assert.deepEqual(supabaseEnvNames("prod"), { url: "SUPABASE_PROD_URL", serviceRoleKey: "SUPABASE_PROD_SERVICE_ROLE_KEY", dbUrl: "SUPABASE_PROD_DB_URL" });
  assert.deepEqual(supabaseEnvNames("staging"), { url: "SUPABASE_URL", serviceRoleKey: "SUPABASE_SERVICE_ROLE_KEY", dbUrl: "SUPABASE_STAGING_DB_URL" });
  assert.deepEqual(supabaseEnvNames("local"), supabaseEnvNames("staging"));
  const prodOnly = { SUPABASE_PROD_URL: PROD_URL, SUPABASE_PROD_SERVICE_ROLE_KEY: "palsu", SUPABASE_PROD_DB_URL: DB(`db.${PROD}.supabase.co`) };
  withEnv(prodOnly, () => {
    for (const t of ["local", "staging"] as const) {
      const e = readSupabaseEnv(t);
      assert.equal(e.url, undefined);
      assert.equal(e.serviceRoleKey, undefined);
      assert.equal(e.dbUrl, undefined);
      // createSupabase untuk target lain TIDAK boleh memakai env prod: gagal karena env miliknya kosong (UsageError), bukan koneksi.
      assert.throws(() => createSupabase({ target: t, confirmRef: t === "staging" ? STG : undefined }), UsageError);
    }
    const p = readSupabaseEnv("prod");
    assert.equal(p.url, PROD_URL);
    assert.equal(p.serviceRoleKey, "palsu");
    assert.ok(p.dbUrl);
  });
  const stagingOnly = { SUPABASE_URL: `https://${STG}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: "palsu", SUPABASE_STAGING_DB_URL: DB(`db.${STG}.supabase.co`) };
  withEnv(stagingOnly, () => {
    const p = readSupabaseEnv("prod");
    assert.equal(p.url, undefined);
    assert.equal(p.serviceRoleKey, undefined);
    assert.equal(p.dbUrl, undefined);
    // prod tidak jatuh ke env staging: ditolak sebagai env campur (GuardError), bukan dipakai.
    guardErr(() => createSupabase({ target: "prod", confirmRef: PROD }));
  });
});

test("createSupabase prod: tanpa env prod = UsageError; dengan env prod palsu + confirm-ref benar membuat klien tanpa koneksi", async () => {
  withEnv({}, () => assert.throws(() => createSupabase({ target: "prod", confirmRef: PROD }), UsageError));
  const env = { SUPABASE_PROD_URL: PROD_URL, SUPABASE_PROD_SERVICE_ROLE_KEY: "sb_secret_palsu_tanpa_ref" };
  await withEnv(env, async () => {
    guardErr(() => createSupabase({ target: "prod" }), /confirm-ref/);
    guardErr(() => createSupabase({ target: "prod", confirmRef: STG }), /confirm-ref/);
    const ctx = createSupabase({ target: "prod", confirmRef: PROD });
    assert.equal(ctx.url, PROD_URL);
    assert.equal(ctx.pool, null);
    await ctx.close();
  });
  await withEnv({ ...env, SUPABASE_PROD_DB_URL: DB(`db.${PROD}.supabase.co`) }, async () => {
    const ctx = createSupabase({ target: "prod", confirmRef: PROD });
    assert.ok(ctx.pool); // Pool malas: belum ada koneksi
    await ctx.close();
  });
  for (const bad of [DB(`db.${STG}.supabase.co`), DB("evil.example"), DB(`db.${PROD}.supabase.co`, "postgres", "?host=evil.example")]) {
    withEnv({ ...env, SUPABASE_PROD_DB_URL: bad }, () => guardErr(() => createSupabase({ target: "prod", confirmRef: PROD })));
  }
  withEnv({ ...env, SUPABASE_PROD_URL: `https://${STG}.supabase.co` }, () => guardErr(() => createSupabase({ target: "prod", confirmRef: PROD })));
});

const jwt = (payload: Record<string, unknown>) => `${Buffer.from('{"alg":"HS256"}').toString("base64url")}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
test("kunci service role JWT: klaim ref project lain ditolak; ref sama / format tanpa ref lolos", () => {
  assert.doesNotThrow(() => assertServiceKeyMatchesRef(jwt({ ref: PROD, role: "service_role" }), PROD));
  guardErr(() => assertServiceKeyMatchesRef(jwt({ ref: STG, role: "service_role" }), PROD), /project lain/);
  assert.doesNotThrow(() => assertServiceKeyMatchesRef("sb_secret_palsu", PROD));
  assert.doesNotThrow(() => assertServiceKeyMatchesRef(jwt({ role: "service_role" }), PROD));
  assert.doesNotThrow(() => assertServiceKeyMatchesRef("a.b.c", PROD));
  withEnv({ SUPABASE_PROD_URL: PROD_URL, SUPABASE_PROD_SERVICE_ROLE_KEY: jwt({ ref: STG }) }, () => guardErr(() => createSupabase({ target: "prod", confirmRef: PROD })));
});

test("assertProdWriteFlags: prod wajib --require-empty kecuali --dry-run; target lain tidak terpengaruh", () => {
  guardErr(() => assertProdWriteFlags({ target: "prod", requireEmpty: false, dryRun: false }, "transform-load"), /require-empty/);
  assert.doesNotThrow(() => assertProdWriteFlags({ target: "prod", requireEmpty: true, dryRun: false }, "transform-load"));
  assert.doesNotThrow(() => assertProdWriteFlags({ target: "prod", requireEmpty: false, dryRun: true }, "transform-load"));
  assert.doesNotThrow(() => assertProdWriteFlags({ target: "staging", requireEmpty: false, dryRun: false }, "transform-load"));
  assert.doesNotThrow(() => assertProdWriteFlags({ target: "local", requireEmpty: false, dryRun: false }, "transform-load"));
});

test("denyProd: reset-target/login-hash-check tidak boleh prod; assertAppwriteKindForTarget: prod hanya sumber prod", () => {
  guardErr(() => denyProd("prod", "reset-target"), /reset-target/);
  assert.doesNotThrow(() => denyProd("staging", "reset-target"));
  assert.doesNotThrow(() => denyProd("local", "reset-target"));
  guardErr(() => assertAppwriteKindForTarget("prod", "staging"));
  assert.doesNotThrow(() => assertAppwriteKindForTarget("prod", "prod"));
  assert.doesNotThrow(() => assertAppwriteKindForTarget("staging", "prod")); // gladi: sumber prod ke target staging tetap sah
  assert.doesNotThrow(() => assertAppwriteKindForTarget("staging", "staging"));
});

test("assertNoWildcardAllowReject: prod menolak wildcard; token spesifik lolos; target lain tidak berubah", () => {
  const specific = "ai_requests:not_null_violation:user_id,wallets:wallet_user_tanpa_baris_users";
  assert.doesNotThrow(() => assertNoWildcardAllowReject("prod", specific));
  assert.doesNotThrow(() => assertNoWildcardAllowReject("prod", undefined));
  assert.doesNotThrow(() => assertNoWildcardAllowReject("prod", ""));
  for (const w of ["users:*", "*:x", "*:*", `${specific},campaigns:*`, " ai_requests : * "]) guardErr(() => assertNoWildcardAllowReject("prod", w), /wildcard/);
  assert.doesNotThrow(() => assertNoWildcardAllowReject("staging", "users:*"));
  assert.doesNotThrow(() => assertNoWildcardAllowReject("local", "*:*"));
});

test("parseCli: prod diterima dengan env bersih; target palsu ditolak; env campur ditolak (GuardError)", () => {
  withEnv({}, () => {
    const { common } = parseCli(["--target", "prod", "--confirm-ref", PROD, "--require-empty"]);
    assert.equal(common.target, "prod");
    assert.equal(common.confirmRef, PROD);
    assert.equal(common.requireEmpty, true);
    assert.throws(() => parseCli(["--target", "Prod"]), UsageError);
    assert.throws(() => parseCli(["--target", "production"]), UsageError);
    assert.throws(() => parseCli([]), UsageError);
  });
  withEnv({ SUPABASE_STAGING_DB_URL: "postgresql://x@127.0.0.1:54329/postgres" }, () => {
    guardErr(() => parseCli(["--target", "prod"]));
    assert.equal(parseCli(["--target", "local"]).common.target, "local"); // target lain tidak terpengaruh
    assert.equal(parseCli(["--target", "staging"]).common.target, "staging");
  });
});
