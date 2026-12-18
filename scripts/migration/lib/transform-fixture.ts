/**
 * Pembangun fixture SINTETIS berbentuk export Appwrite (dipakai make-fixture.ts dan uji). Tanpa data asli:
 * email @example.test, nama/rekening karangan, hash Argon2id dibuat dari password uji (bukan password asli).
 *
 * Layout run-dir yang ditulis (kontrak export-appwrite / export-storage):
 *   export/manifest.json, export/tables/<tableId>.jsonl (baris Appwrite apa adanya: $id,$createdAt,$updatedAt,$permissions + kolom),
 *   export/auth/users.jsonl, storage/<bucket>/_files.jsonl + storage/<bucket>/blobs/<fileId> (byte sintetis kecil),
 *   expected.json (reject + catatan yang HARUS dihasilkan transform-load pada fixture ini).
 *
 * Mode:
 *   bersih            : semua baris termuat, reject 0. Ledger konsisten non-nol (D9): payment paid, escrow held,
 *                       withdrawal requested/processing/reversed, reward, refund, wallet = Σ ledger.
 *                       Berisi transformasi (A1, admin allowlist, admin palsu diturunkan, deadline tanpa zona, JSON rusak)
 *                       yang hanya menghasilkan catatan, bukan reject.
 *   anomalies         : + baris rusak; expected.json memuat reject persis + alasannya.
 *   syntheticLedger   : + dataset ber-ledger non-nol skala (scale × 10 pasang UMKM/kreator) untuk gladi D9.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { CAMPAIGN_BRIEFS_V2_ID } from "../mapping.ts";
import { ADMIN_ALLOWLIST } from "./transform-rules.ts";
import { ledgerDirection, REASON_UNIQUE_TX } from "./transform-ledger.ts";
import type { Row } from "./types.ts";

/** Password uji untuk SEMUA akun fixture yang punya hash (sintetis; bukan password asli siapa pun). */
export const FIXTURE_TEST_PASSWORD = "Uji-Fixture-Saja-2026!";
export const FIXTURE_PROJECT_ID = "fixtureproject";

export interface Argon2Variant {
  m: number;
  t: number;
  p: number;
}
/** Dua varian parameter yang ada di produksi (audit 2026-10-25). */
export const ARGON2_VARIANTS: Record<"A" | "B", Argon2Variant> = {
  A: { m: 65536, t: 4, p: 3 },
  B: { m: 7168, t: 5, p: 1 },
};

const b64 = (b: Buffer): string => b.toString("base64").replace(/=+$/, "");

/** String PHC `$argon2id$v=19$m=..,t=..,p=..$salt$hash` dari password uji (node:crypto argon2Sync, Node >= 24.7). */
export function argon2idPhc(password: string, v: Argon2Variant, saltSeed: string): string {
  const salt = crypto.createHash("sha256").update(`salt:${saltSeed}`).digest().subarray(0, 16);
  // @types/node 22 belum memuat argon2Sync (ada sejak Node 24.7); tipe lokal secukupnya.
  const argon2Sync = (crypto as unknown as { argon2Sync?: (alg: string, p: Record<string, unknown>) => Buffer }).argon2Sync;
  if (typeof argon2Sync !== "function") throw new Error("fixture butuh node:crypto argon2Sync (Node >= 24.7)");
  const hash = argon2Sync("argon2id", { message: password, nonce: salt, parallelism: v.p, tagLength: 32, memory: v.m, passes: v.t });
  return `$argon2id$v=19$m=${v.m},t=${v.t},p=${v.p}$${b64(salt)}$${b64(hash)}`;
}

export interface StorageFile {
  fileId: string;
  bucket: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  permissions: string[];
  ownerLegacyUserId: string | null;
  /** Sama dengan lib/export-storage-logic.ts: dari $permissions (delete/write/update user:ID), dari DB, atau tak diketahui. */
  ownerSource: "permissions" | "db" | "unknown";
  sharedWithLegacyUserIds: string[];
}

export interface ExpectedReject {
  table: string;
  id: string;
  reason: string;
}

export interface Expected {
  mode: { anomalies: boolean; syntheticLedger: boolean; scale: number };
  /** Reject yang diharapkan (tabel Postgres, `$id` sumber, alasan). */
  rejects: ExpectedReject[];
  /** Catatan (notes) minimal per tabel. */
  notes: Record<string, Record<string, number>>;
  /** Jumlah baris yang HARUS ada di target setelah muat (tabel → jumlah), untuk uji hitungan. */
  loaded: Record<string, number>;
  /** Σ ledger berarah per Appwrite userId, hanya yang non-nol dan termuat (untuk uji saldo wallet). */
  walletBalances: Record<string, number>;
  /** Parameter tambahan untuk --allow-reject yang memaklumi semua reject di atas. */
  allowReject: string;
}

export interface FixtureData {
  tables: Record<string, Row[]>;
  authUsers: Row[];
  storage: Record<string, { files: StorageFile[]; blobs: Map<string, Buffer> }>;
  expected: Expected;
  /** ID Auth Appwrite per kunci akun (untuk uji). */
  authIds: Record<string, string>;
}

export interface FixtureOptions {
  anomalies?: boolean;
  syntheticLedger?: boolean;
  /** Skala syntheticLedger (× 10 pasang UMKM/kreator). Default 1. */
  scale?: number;
}

export const ALL_TABLE_IDS: string[] = [
  "users", "appeals", "otp_rate_limits", "umkm_profiles", "creator_profiles", "creator_social_accounts",
  "creator_portfolios", "user_storage_usage", "user_files", "campaigns", "campaign_assets", "fraud_checks",
  "campaign_briefs", CAMPAIGN_BRIEFS_V2_ID, "campaign_claims", "campaign_submissions", "rate_cards",
  "rate_card_packages", "conversations", "messages", "offers", "orders", "deliverables", "revisions",
  "ratecard_deliverable_validations", "wallets", "payments", "transactions", "escrows", "withdrawals",
  "notifications", "ai_requests",
];

export const awUrl = (bucket: string, fileId: string): string =>
  `https://sgp.cloud.appwrite.io/v1/storage/buckets/${bucket}/files/${fileId}/view?project=${FIXTURE_PROJECT_ID}`;

const txId = (key: string): string => `tx${crypto.createHash("sha256").update(`fixture:${key}`).digest("hex").slice(0, 32)}`;

export function buildFixture(opts: FixtureOptions = {}): FixtureData {
  const anomalies = opts.anomalies === true;
  const syntheticLedger = opts.syntheticLedger === true;
  const scale = Math.max(1, Math.floor(opts.scale ?? 1));

  const T0 = Date.parse("2026-09-01T00:00:00.000Z");
  let tick = 0;
  const ts = (): string => new Date(T0 + tick++ * 3_600_000).toISOString();
  const perm = (authId: string | null): string[] => (authId ? [`read("user:${authId}")`, `update("user:${authId}")`] : []);
  const sys = (id: string, authId: string | null = null): Row => {
    const t = ts();
    return { $id: id, $createdAt: t, $updatedAt: t, $permissions: perm(authId) };
  };

  const tables: Record<string, Row[]> = Object.fromEntries(ALL_TABLE_IDS.map((t) => [t, [] as Row[]]));
  const add = (table: string, row: Row): void => void tables[table].push(row);

  const expected: Expected = {
    mode: { anomalies, syntheticLedger, scale },
    rejects: [],
    notes: {},
    loaded: {},
    walletBalances: {},
    allowReject: "",
  };
  const expectNote = (table: string, key: string, n = 1): void => {
    expected.notes[table] ??= {};
    expected.notes[table][key] = (expected.notes[table][key] ?? 0) + n;
  };
  /** Reject yang TIDAK mengeluarkan baris dari target (mis. tautan offer_id gagal; baris conversations tetap termuat). */
  const stillLoaded = new Set<string>();
  const expectReject = (table: string, id: string, reason: string, o: { loaded?: boolean } = {}): void => {
    expected.rejects.push({ table, id, reason });
    if (o.loaded) stillLoaded.add(`${table}|${id}`);
  };

  // --- akun Auth ------------------------------------------------------------
  const hashCache = new Map<string, string>();
  const phc = (variant: "A" | "B", seed: string): string => {
    const key = `${variant}:${seed}`;
    let v = hashCache.get(key);
    if (!v) {
      v = argon2idPhc(FIXTURE_TEST_PASSWORD, ARGON2_VARIANTS[variant], seed);
      hashCache.set(key, v);
    }
    return v;
  };
  const authIds: Record<string, string> = {};
  const authUsers: Row[] = [];
  const addAuth = (key: string, id: string, o: { variant?: "A" | "B" | null; verified?: boolean; role: string; shareHashSeed?: string }): void => {
    authIds[key] = id;
    const variant = o.variant ?? null;
    const t = ts();
    authUsers.push({
      $id: id,
      $createdAt: t,
      $updatedAt: t,
      name: `Akun Uji ${key}`,
      email: `${key.toLowerCase()}@example.test`,
      emailVerification: o.verified !== false,
      phone: "",
      phoneVerification: false,
      status: true,
      labels: [],
      prefs: { role: o.role },
      registration: t,
      accessedAt: t,
      password: variant ? phc(variant, o.shareHashSeed ?? id) : null, // null = akun Google tanpa password
      hash: variant ? "argon2" : null,
      hashOptions: variant ? { type: "argon2id", memoryCost: ARGON2_VARIANTS[variant].m, timeCost: ARGON2_VARIANTS[variant].t, threads: ARGON2_VARIANTS[variant].p } : null,
    });
  };

  addAuth("admin", ADMIN_ALLOWLIST[0], { variant: "A", role: "admin" });
  addAuth("fakeadmin", "aw_fakeadmin_1", { variant: "B", role: "admin" }); // role admin di data lama, TIDAK di allowlist (A4)
  addAuth("umkm1", "aw_umkm_1", { variant: "A", role: "umkm" });
  addAuth("umkm2", "aw_umkm_2", { variant: "B", role: "umkm" });
  addAuth("umkm3", "aw_umkm_3", { variant: "A", role: "umkm", verified: false });
  addAuth("creator1", "aw_creator_1", { variant: "B", role: "creator" });
  addAuth("creator2", "aw_creator_2", { variant: "A", role: "creator" });
  addAuth("googlecreator", "aw_google_creator", { variant: null, role: "creator" }); // login Google (A7)
  addAuth("googleumkm", "aw_google_umkm", { variant: null, role: "umkm" }); // login Google (A7)
  addAuth("noprofile", "aw_auth_tanpa_users", { variant: "A", role: "creator" }); // A5: akun Auth tanpa baris users
  if (anomalies) addAuth("dupemail", "aw_dupemail", { variant: "B", role: "creator" });
  const A = authIds;

  // --- users (A6: $id baris ≠ ID Auth) ---------------------------------------
  const userRow = (rowKey: string, authId: string, role: string, email: string, extra: Row = {}): Row => ({
    ...sys(`urow_${rowKey}`),
    userId: authId,
    role,
    status: "active",
    email,
    phone: null,
    address: null,
    createdAt: null,
    tos_version: "v1",
    tos_accepted_at: ts(),
    kyc_status: role === "creator" ? "none" : null,
    ...extra,
  });
  add("users", userRow("admin", A.admin, "admin", "admin@example.test"));
  add("users", userRow("fakeadmin", A.fakeadmin, "admin", "FakeAdmin@Example.Test")); // kapital → lowercase; admin → diturunkan
  add("users", userRow("umkm1", A.umkm1, "umkm", "umkm1@example.test"));
  add("users", userRow("umkm2", A.umkm2, "umkm", "umkm2@example.test"));
  add("users", userRow("umkm3", A.umkm3, "umkm", "umkm3@example.test"));
  add("users", userRow("creator1", A.creator1, "creator", "creator1@example.test"));
  add("users", userRow("creator2", A.creator2, "Creator", "creator2@example.test")); // kapital → lowercase
  add("users", userRow("googlecreator", A.googlecreator, "creator", "googlecreator@example.test", { kyc_status: "verified", kyc_verified_at: ts() }));
  add("users", userRow("googleumkm", A.googleumkm, "umkm", "googleumkm@example.test"));
  expectNote("users", "a4_admin_allowlist");
  expectNote("users", "a4_admin_diturunkan");
  expectNote("users", "a5_auth_tanpa_baris_users"); // noprofile

  // --- file & storage -----------------------------------------------------------
  const storage: FixtureData["storage"] = {};
  const addFile = (bucket: string, fileId: string, name: string, mime: string, size: number, owner: string | null, source: StorageFile["ownerSource"], sharedWith: string[] = []): StorageFile => {
    // Izin file Appwrite: pengunggah memegang read/update/delete; file publik tanpa izin user hanya read("any") (owner dari DB).
    const permissions = source === "permissions" && owner
      ? [`read("user:${owner}")`, `update("user:${owner}")`, `delete("user:${owner}")`, ...sharedWith.map((u) => `read("user:${u}")`)]
      : ['read("any")', ...sharedWith.map((u) => `read("user:${u}")`)];
    const blob = Buffer.alloc(size);
    const seed = crypto.createHash("sha256").update(`blob:${fileId}`).digest();
    for (let i = 0; i < size; i++) blob[i] = seed[i % seed.length];
    const entry: StorageFile = {
      fileId,
      bucket,
      name,
      mimeType: mime,
      sizeBytes: size,
      sha256: crypto.createHash("sha256").update(blob).digest("hex"),
      createdAt: ts(),
      permissions,
      ownerLegacyUserId: owner,
      ownerSource: source,
      sharedWithLegacyUserIds: sharedWith,
    };
    const b = (storage[bucket] ??= { files: [], blobs: new Map() });
    b.files.push(entry);
    b.blobs.set(fileId, blob);
    return entry;
  };
  addFile("avatars", "file_avatar_1", "avatar.jpg", "image/jpeg", 300, A.creator1, "permissions");
  addFile("logos", "file_logo_1", "logo.png", "image/png", 400, A.umkm1, "permissions");
  addFile("campaign-assets", "file_thumb_1", "thumb.png", "image/png", 500, A.umkm1, "db"); // hanya read("any"): owner dari campaigns.thumbnailUrl
  addFile("portfolios", "file_porto_1", "porto.png", "image/png", 350, A.creator1, "permissions");
  addFile("user-files", "file_deliv_1", "hasil.png", "image/png", 2048, A.creator1, "permissions", [A.umkm1]);
  addFile("user-files", "file_deliv_2", "lama.png", "image/png", 512, A.creator1, "permissions");
  addFile("user-files", "file_c2_1", "bukti.png", "image/png", 1024, A.creator2, "permissions");

  // --- profil ------------------------------------------------------------------------
  for (const [i, key] of (["umkm1", "umkm2", "umkm3", "googleumkm"] as const).entries()) {
    add("umkm_profiles", {
      ...sys(`umkm_prof_${key}`),
      userId: A[key],
      businessName: `Warung Uji ${i + 1}`,
      category: i === 0 ? "kuliner" : "",
      city: "Bandung",
      isProfileCompleted: i === 0,
      logoUrl: key === "umkm1" ? awUrl("logos", "file_logo_1") : null,
    });
  }
  for (const [i, key] of (["creator1", "creator2", "googlecreator", "fakeadmin"] as const).entries()) {
    add("creator_profiles", {
      ...sys(`creator_prof_${key}`),
      userId: A[key],
      displayName: `Kreator Uji ${i + 1}`,
      niche: i === 0 ? "Kuliner" : null, // kapital → lowercase
      totalFollowers: 1200,
      totalOrders: 0,
      rating: 4.5,
      isProfileCompleted: true,
      avatarUrl: key === "creator1" ? awUrl("avatars", "file_avatar_1") : null,
    });
  }
  add("creator_social_accounts", { ...sys("social_c1_tt"), creatorId: A.creator1, platform: "tiktok", username: "kreatoruji1", followers: 1200, engagementRate: 3.25 });
  add("creator_social_accounts", { ...sys("social_c1_ig"), creatorId: A.creator1, platform: "Instagram", username: "kreatoruji1", followers: 800, engagementRate: 2.1 });
  add("creator_social_accounts", { ...sys("social_c2_tt"), creatorId: A.creator2, platform: "tiktok", username: "kreatoruji2", followers: 900, engagementRate: 4 });
  add("creator_portfolios", {
    ...sys("porto_1"),
    creatorId: A.creator1,
    title: "Video kuliner",
    thumbnailUrl: awUrl("portfolios", "file_porto_1"),
    portfolioUrl: "https://example.test/p/1",
  });

  // user_files: kuota creator1 sudah ada di sumber; creator2 tidak (→ backfill dihitung dari file aktif)
  add("user_files", { ...sys("ufile_1", A.creator1), userId: A.creator1, storageFileId: "file_deliv_1", bucketId: "user-files", fileName: "hasil.png", mimeType: "image/png", sizeBytes: 2048, status: "active", createdAt: ts() });
  add("user_files", { ...sys("ufile_2", A.creator1), userId: A.creator1, storageFileId: "file_deliv_2", bucketId: "user-files", fileName: "lama.png", mimeType: "image/png", sizeBytes: 512, status: "deleted", deletedAt: ts(), createdAt: ts() });
  add("user_files", { ...sys("ufile_3", A.creator2), userId: A.creator2, storageFileId: "file_c2_1", bucketId: "user-files", fileName: "bukti.png", mimeType: "image/png", sizeBytes: 1024, status: "active", createdAt: ts() });
  add("user_storage_usage", { ...sys("usage_c1"), userId: A.creator1, usedBytes: 2048, quotaBytes: 104857600, fileCount: 1 });
  add("user_storage_usage", { ...sys("usage_u1"), userId: A.umkm1, usedBytes: 0, quotaBytes: 104857600, fileCount: 0 });

  add("appeals", { ...sys("appeal_1"), userId: A.creator2, actionRef: "suspend:1", reason: "Salah paham", deadlineAt: ts(), slaDecidedAt: ts(), status: "submitted" });
  add("otp_rate_limits", { ...sys("otp_1"), key: "k".repeat(64), email: "umkm1@example.test", ip: "10.0.0.1", count: 2, windowStart: ts(), updatedAt: ts() });
  add("ai_requests", { ...sys("ai_1"), userId: A.umkm1, feature: "brief", prompt: "Buat brief", response: "{}", createdAt: ts() });
  add("notifications", { ...sys("ntf0001", A.creator1), userId: A.creator1, title: "Halo", message: "Selamat datang", type: "system", isRead: false, createdAt: ts() });
  add("notifications", { ...sys("ntf0002", A.umkm1), userId: A.umkm1, title: "Dana masuk", message: "Pembayaran diterima", type: "payment", isRead: true, createdAt: ts() });

  // --- campaign ---------------------------------------------------------------------
  add("campaigns", {
    ...sys("camp_1"),
    umkmId: A.umkm1,
    title: "Promo bakso",
    category: "kuliner",
    type: "ugc",
    platforms: ["tiktok"],
    description: "Kampanye uji",
    budget: 500000,
    rewardPer1000Views: 5000,
    status: "active",
    claimLimit: 10,
    submissionDays: 7,
    totalClaims: 3,
    spentAmount: 30000,
    remainingBudget: 470000,
    publishedAt: ts(),
    thumbnailUrl: awUrl("campaign-assets", "file_thumb_1"),
  });
  add("campaigns", { ...sys("camp_2"), umkmId: A.umkm2, title: "Draft", category: "fashion", type: "clipping", platforms: ["tiktok"], budget: 0, rewardPer1000Views: 0, status: "draft", claimLimit: 0 });
  // A1: aktif tanpa payment paid → draft, sisa 0, spent 0, published_at null; budget TETAP.
  for (const [n, rem] of [[1, 50000], [2, 0]] as const) {
    add("campaigns", {
      ...sys(`camp_a1_${n}`),
      umkmId: A.umkm3,
      title: `Aktif tanpa dana ${n}`,
      category: "kuliner",
      type: "ugc",
      platforms: ["tiktok", "instagram"],
      budget: 50000,
      rewardPer1000Views: 5000,
      status: "active",
      claimLimit: 5,
      submissionDays: 7,
      totalClaims: 0,
      spentAmount: 0,
      remainingBudget: rem,
      publishedAt: ts(),
      thumbnailUrl: "",
    });
  }
  expectNote("campaigns", "a1_campaign_tanpa_dana_jadi_draft", 2);

  add("campaign_briefs", { ...sys("brief_old_1"), campaignId: "camp_1", objective: "lama", doAndDont: null, generatedByAi: false });
  add(CAMPAIGN_BRIEFS_V2_ID, { ...sys("brief_v2_1"), campaignId: "camp_1", objective: "baru", doAndDont: JSON.stringify({ do: ["Sebut nama warung"], dont: ["Jangan kasar"] }), materialsJson: JSON.stringify(["https://example.test/m1"]), generatedByAi: true });
  add(CAMPAIGN_BRIEFS_V2_ID, { ...sys("brief_v2_2"), campaignId: "camp_2", objective: "draft", doAndDont: "", materialsJson: "" });
  add(CAMPAIGN_BRIEFS_V2_ID, { ...sys("brief_v2_3"), campaignId: "camp_a1_1", objective: "json rusak", doAndDont: "{bukan json", materialsJson: "[tidak valid" });
  expectNote("campaign_briefs", "brief_lama_diganti_v2");
  expectNote("campaign_briefs", "json_tidak_valid_dibuang:do_and_dont");
  expectNote("campaign_briefs", "json_tidak_valid_dibuang:materials");

  add("campaign_assets", { ...sys("asset_1"), campaignId: "camp_1", source: "external", type: "link", fileUrl: "https://example.test/a" });
  add("campaign_assets", { ...sys("asset_2"), campaignId: "camp_1", source: "storage", type: "image", fileUrl: awUrl("campaign-assets", "file_thumb_1"), fileName: "thumb.png" });
  add("campaign_claims", { ...sys("claim_1"), campaignId: "camp_1", creatorId: A.creator1, status: "approved", claimedAt: ts() });
  add("campaign_claims", { ...sys("claim_2"), campaignId: "camp_1", creatorId: A.creator2, status: "expired", claimedAt: ts() });
  add("campaign_claims", { ...sys("claim_3"), campaignId: "camp_1", creatorId: A.creator2, status: "approved", claimedAt: ts() });
  add("campaign_submissions", { ...sys("sub_1"), claimId: "claim_1", campaignId: "camp_1", creatorId: A.creator1, platform: "TikTok", postUrl: "https://example.test/v/1", views: 2000, views_source: "manual_admin", fraudStatus: "safe", status: "approved" });
  add("campaign_submissions", { ...sys("sub_2"), claimId: "claim_3", campaignId: "camp_1", creatorId: A.creator2, platform: "tiktok", postUrl: "https://example.test/v/2", views: 4000, views_source: "manual_admin", fraudStatus: "safe", status: "approved" });
  add("fraud_checks", { ...sys("fraud_1"), submissionId: "sub_1", score: 10, result: "safe", createdAt: ts() });

  // --- rate card, chat, order ----------------------------------------------------------
  add("rate_cards", { ...sys("rc_1"), creatorId: A.creator1, title: "Paket video", status: "published", createdAt: ts() });
  add("rate_cards", { ...sys("rc_2"), creatorId: A.creator2, title: "Draft rate card", status: "draft", createdAt: ts() });
  add("rate_card_packages", { ...sys("pkg_1"), rateCardId: "rc_1", name: "Basic", description: "1 video", output: "1 video 30 detik", deliveryDays: 3, price: 300000, revisionLimit: 2 });
  add("rate_card_packages", { ...sys("pkg_2"), rateCardId: "rc_1", name: "Mini", description: "1 foto", output: "1 foto", deliveryDays: 2, price: 100000, revisionLimit: 1 });
  add("conversations", { ...sys("conv_1"), umkm_id: A.umkm1, creator_id: A.creator1, offer_id: "offer_1", last_message: "Deal" });
  add("conversations", { ...sys("conv_2"), umkm_id: A.umkm2, creator_id: A.creator2, offer_id: "offer_2", last_message: "Oke" });
  add("conversations", { ...sys("conv_3"), umkm_id: A.umkm1, creator_id: A.creator2, last_message: null });
  add("offers", { ...sys("offer_1"), conversationId: "conv_1", umkmId: A.umkm1, creatorId: A.creator1, title: "Video bakso", price: 300000, deadline: "2026-12-01", revisionLimit: 2, packageId: "pkg_1", packageNameSnapshot: "Basic", packagePriceSnapshot: 300000, status: "accepted", createdAt: ts() });
  add("offers", { ...sys("offer_2"), conversationId: "conv_2", umkmId: A.umkm2, creatorId: A.creator2, title: "Foto produk", price: 80000, deadline: "2026-12-15T10:00:00", revisionLimit: 1, status: "accepted", createdAt: ts() });
  add("offers", { ...sys("offer_3"), conversationId: "conv_1", umkmId: A.umkm1, creatorId: A.creator1, title: "Foto menu", price: 100000, deadline: "2026-12-10T10:00:00+07:00", revisionLimit: 1, packageId: "pkg_2", packageNameSnapshot: "Mini", packagePriceSnapshot: 100000, status: "accepted", createdAt: ts() });
  expectNote("offers", "deadline_tanpa_zona_dianggap_wib", 2);
  add("messages", { ...sys("msg_1"), conversation_id: "conv_1", sender_id: A.umkm1, message_type: "text", content: "Halo" });
  add("messages", { ...sys("msg_2"), conversation_id: "conv_1", sender_id: A.umkm1, message_type: "offer", offer_id: "offer_1" });
  add("messages", { ...sys("msg_3"), conversation_id: "conv_2", sender_id: A.creator2, message_type: "text", content: "Siap" });

  const order = (id: string, offer: string, pkg: string | null, creator: string, umkm: string, amount: number, status: string): void =>
    add("orders", { ...sys(id), offerId: offer, packageId: pkg, creatorId: creator, umkmId: umkm, amount, status, revision_count: 0, revision_limit: 2, createdAt: ts() });
  order("order_1", "offer_1", "pkg_1", A.creator1, A.umkm1, 300000, "in_progress");
  order("order_2", "offer_3", "pkg_2", A.creator1, A.umkm1, 100000, "completed");
  order("order_3", "offer_2", null, A.creator2, A.umkm2, 80000, "cancelled");
  add("deliverables", { ...sys("deliv_1"), orderId: "order_1", source: "external_url", fileUrl: "https://example.test/d", version: 1, status: "submitted", createdAt: ts() });
  // source=storage: fileId = $id baris user_files (lihat submit-ratecard-deliverable) → shared_with_order_id
  add("deliverables", { ...sys("deliv_2"), orderId: "order_2", source: "storage", fileUrl: awUrl("user-files", "file_deliv_1"), fileId: "ufile_1", version: 1, status: "approved", createdAt: ts() });
  add("revisions", { ...sys("rev_1"), orderId: "order_1", requestedBy: A.umkm1, message: "Tambah logo", status: "open" });
  add("ratecard_deliverable_validations", { ...sys("val_1"), deliverableId: "deliv_2", orderId: "order_2", deliverableVersion: 1, sourceSnapshot: "storage", evidenceUrlSnapshot: awUrl("user-files", "file_deliv_1"), status: "valid", reviewedBy: A.admin, reviewedAt: ts() });

  // --- keuangan: ledger KONSISTEN ---------------------------------------------------------------
  const ledgerRows: { authId: string; type: string; amount: number }[] = [];
  const tx = (key: string, authId: string, type: string, amount: number, refType: string, refId: string, status: string): Row => {
    const row = { ...sys(txId(key), authId), userId: authId, amount, type, referenceId: refId, referenceType: refType, status };
    add("transactions", row);
    ledgerRows.push({ authId, type, amount });
    return row;
  };
  const payment = (id: string, user: string, o: Row): void =>
    add("payments", { ...sys(id), user_id: user, gateway: "midtrans", gateway_reference: `MKT-${id}`, status: "paid", paid_at: ts(), ...o });
  const escrow = (id: string, orderId: string, amount: number, status: string): void =>
    add("escrows", { ...sys(id), orderId, amount, status, fee_rate: 0.02 });
  const withdrawal = (id: string, user: string, amount: number, status: string, role: "creator" | "umkm" = "creator"): void =>
    add("withdrawals", { ...sys(id), userId: user, amount, payoutMethod: "bank", providerName: "Bank Uji", accountNumber: "0000000000", accountName: "Rekening Uji", status, requester_role: role, source_origin: role === "creator" ? "creator" : "umkm_refund", kyc_status: "verified" });

  payment("pay_1", A.umkm1, { order_id: "order_1", order_payment_key: "order:order_1", amount: 300000, total_amount: 306000, fee_amount: 6000, purpose: "order" });
  payment("pay_2", A.umkm1, { campaign_id: "camp_1", amount: 500000, total_amount: 500000, fee_amount: 0, purpose: "campaign" });
  payment("pay_3", A.umkm1, { order_id: "order_2", order_payment_key: "order:order_2", amount: 100000, total_amount: 102000, fee_amount: 2000, purpose: "order" });
  payment("pay_4", A.umkm2, { order_id: "order_3", order_payment_key: "order:order_3", amount: 80000, total_amount: 81600, fee_amount: 1600, purpose: "order" });
  escrow("escrow_1", "order_1", 300000, "held");
  escrow("escrow_2", "order_2", 100000, "released");
  escrow("escrow_3", "order_3", 80000, "refunded");
  tx("pay_order_1", A.umkm1, "payment", 300000, "order", "order_1", "completed");
  tx("pay_camp_1", A.umkm1, "payment", 500000, "payment", "pay_2", "completed");
  tx("pay_order_2", A.umkm1, "payment", 100000, "order", "order_2", "completed");
  tx("pay_order_3", A.umkm2, "payment", 80000, "order", "order_3", "completed");
  tx("reward_sub_1", A.creator1, "release", 10000, "campaign_submission", "sub_1", "matured"); // L1: reward langsung matured
  tx("reward_sub_2", A.creator2, "release", 20000, "campaign_submission", "sub_2", "matured");
  tx("release_esc_2", A.creator1, "release", 98000, "escrow", "escrow_2", "completed");
  tx("fee_esc_2", A.creator1, "fee", 2000, "escrow", "escrow_2", "completed");
  tx("refund_esc_3", A.umkm2, "refund", 80000, "escrow", "escrow_3", "completed");
  withdrawal("wd_1", A.creator1, 50000, "requested");
  withdrawal("wd_2", A.creator2, 15000, "processing");
  withdrawal("wd_3", A.creator1, 10000, "reversed");
  tx("wd_1", A.creator1, "withdrawal", 50000, "withdrawal", "wd_1", "pending");
  tx("wd_2", A.creator2, "withdrawal", 15000, "withdrawal", "wd_2", "processing");
  tx("wd_3", A.creator1, "withdrawal", 10000, "withdrawal", "wd_3", "failed");
  tx("wd_3_rev", A.creator1, "withdrawal_reversal", 10000, "withdrawal", "wd_3", "completed");

  // --- skala (D9) --------------------------------------------------------------------------------
  if (syntheticLedger) {
    for (let i = 1; i <= scale * 10; i++) {
      const u = `aw_s_umkm_${i}`;
      const c = `aw_s_creator_${i}`;
      addAuth(`sumkm${i}`, u, { variant: i % 2 ? "A" : "B", role: "umkm", shareHashSeed: "shared" });
      addAuth(`screator${i}`, c, { variant: i % 2 ? "B" : "A", role: "creator", shareHashSeed: "shared" });
      add("users", userRow(`sumkm${i}`, u, "umkm", `sumkm${i}@example.test`));
      add("users", userRow(`screator${i}`, c, "creator", `screator${i}@example.test`));
      add("umkm_profiles", { ...sys(`s_umkm_prof_${i}`), userId: u, businessName: `Usaha Skala ${i}`, category: "kuliner", city: "Jakarta", isProfileCompleted: true });
      add("creator_profiles", { ...sys(`s_creator_prof_${i}`), userId: c, displayName: `Kreator Skala ${i}`, niche: "fashion", totalFollowers: 500 + i, totalOrders: 0, rating: 4, isProfileCompleted: true });
      add("campaigns", { ...sys(`s_camp_${i}`), umkmId: u, title: `Kampanye skala ${i}`, category: "kuliner", type: "ugc", platforms: ["tiktok"], budget: 200000 + i * 1000, rewardPer1000Views: 5000, status: "active", claimLimit: 3, submissionDays: 7, totalClaims: 1, spentAmount: 5000, remainingBudget: 195000 + i * 1000, publishedAt: ts(), thumbnailUrl: "" });
      payment(`s_pay_camp_${i}`, u, { campaign_id: `s_camp_${i}`, amount: 200000 + i * 1000, total_amount: 200000 + i * 1000, fee_amount: 0, purpose: "campaign" });
      tx(`s_pay_camp_${i}`, u, "payment", 200000 + i * 1000, "payment", `s_pay_camp_${i}`, "completed");
      add("campaign_claims", { ...sys(`s_claim_${i}`), campaignId: `s_camp_${i}`, creatorId: c, status: "approved", claimedAt: ts() });
      add("campaign_submissions", { ...sys(`s_sub_${i}`), claimId: `s_claim_${i}`, campaignId: `s_camp_${i}`, creatorId: c, platform: "tiktok", postUrl: `https://example.test/s/${i}`, views: 1000, views_source: "api", fraudStatus: "safe", status: "approved" });
      tx(`s_reward_${i}`, c, "release", 5000, "campaign_submission", `s_sub_${i}`, "matured");
      // order dibayar (escrow held) dan order selesai (release + fee), plus penarikan
      add("conversations", { ...sys(`s_conv_${i}`), umkm_id: u, creator_id: c, last_message: "ok" });
      add("offers", { ...sys(`s_offer_${i}`), conversationId: `s_conv_${i}`, umkmId: u, creatorId: c, title: "Skala", price: 100000, deadline: "2027-01-10T10:00:00+07:00", revisionLimit: 1, status: "accepted", createdAt: ts() });
      order(`s_order_${i}`, `s_offer_${i}`, null, c, u, 100000 + i * 100, i % 2 ? "in_progress" : "completed");
      payment(`s_pay_order_${i}`, u, { order_id: `s_order_${i}`, order_payment_key: `order:s_order_${i}`, amount: 100000 + i * 100, total_amount: 102000 + i * 100, fee_amount: 2000, purpose: "order" });
      tx(`s_pay_order_${i}`, u, "payment", 100000 + i * 100, "order", `s_order_${i}`, "completed");
      if (i % 2) {
        escrow(`s_escrow_${i}`, `s_order_${i}`, 100000 + i * 100, "held");
      } else {
        const net = 100000 + i * 100 - Math.floor((100000 + i * 100) * 0.02);
        escrow(`s_escrow_${i}`, `s_order_${i}`, 100000 + i * 100, "released");
        tx(`s_release_${i}`, c, "release", net, "escrow", `s_escrow_${i}`, "completed");
        tx(`s_fee_${i}`, c, "fee", 100000 + i * 100 - net, "escrow", `s_escrow_${i}`, "completed");
        withdrawal(`s_wd_${i}`, c, 1000 * ((i % 50) + 1), i % 4 === 0 ? "processing" : "requested");
        tx(`s_wd_${i}`, c, "withdrawal", 1000 * ((i % 50) + 1), "withdrawal", `s_wd_${i}`, i % 4 === 0 ? "processing" : "pending");
      }
    }
  }

  // --- wallet legacy = Σ ledger (konsisten) ---------------------------------------------------------
  const sums = new Map<string, number>();
  for (const l of ledgerRows) sums.set(l.authId, (sums.get(l.authId) ?? 0) + ledgerDirection(l.type) * l.amount);

  // --- anomali -------------------------------------------------------------------------------------------
  const bad = (table: string, row: Row, reason: string): void => {
    add(table, row);
    expectReject(table, String(row.$id), reason);
  };
  const legacyBalanceOverride = new Map<string, { balance?: number; pending?: number }>();
  let negativeWallets = 0;
  if (anomalies) {
    bad("users", userRow("ghost", "aw_tidak_ada", "creator", "ghost@example.test"), "user_tidak_dikenal");
    add("users", userRow("dupemail", A.dupemail, "creator", "CREATOR1@example.test")); // lowercase → bentrok users_email_key
    expectReject("users", "urow_dupemail", "unique_violation:users_email_key");
    bad("notifications", { ...sys("ntf_ghost"), userId: "aw_tidak_ada", title: "x", message: "x", type: "system" }, "user_tidak_dikenal:user_id");
    bad("messages", { ...sys("msg_ghost"), conversation_id: "conv_1", sender_id: "aw_tidak_ada", message_type: "text", content: "x" }, "user_tidak_dikenal:sender_id");
    bad("revisions", { ...sys("rev_ghost"), orderId: "order_1", requestedBy: "aw_tidak_ada", message: "x", status: "open" }, "user_tidak_dikenal:requested_by");
    bad("creator_social_accounts", { ...sys("social_dup"), creatorId: A.creator1, platform: "tiktok", username: "dobel" }, "unique_violation:creator_social_accounts_creator_id_platform_key");
    bad("campaigns", { ...sys("camp_bad_status"), umkmId: A.umkm1, title: "x", category: "x", type: "ugc", platforms: ["tiktok"], budget: 0, rewardPer1000Views: 0, status: "Aktif", claimLimit: 0 }, "check_violation:campaigns_status_check");
    bad("campaigns", { ...sys("camp_bad_budget"), umkmId: A.umkm1, title: "x", category: "x", type: "ugc", platforms: ["tiktok"], budget: 1500.5, rewardPer1000Views: 0, status: "draft", claimLimit: 0 }, "bukan_bilangan_bulat:budget");
    bad("campaign_assets", { ...sys("asset_orphan"), campaignId: "camp_tidak_ada", source: "external", type: "link", fileUrl: "https://example.test/x" }, "fk_violation:campaign_assets_campaign_id_fkey");
    bad("campaign_claims", { ...sys("claim_dup"), campaignId: "camp_1", creatorId: A.creator1, status: "claimed", claimedAt: ts() }, "unique_violation:campaign_claims_active_key");
    // conversations tetap termuat; hanya tautan offer_id (pass kedua) yang ditolak oleh FK
    add("conversations", { ...sys("conv_bad_offer"), umkm_id: A.umkm2, creator_id: A.creator1, offer_id: "offer_tidak_ada", last_message: "x" });
    expectReject("conversations", "conv_bad_offer", "fk_violation:conversations_offer_id_fkey", { loaded: true });
    bad("offers", { ...sys("offer_bad_deadline"), conversationId: "conv_1", umkmId: A.umkm1, creatorId: A.creator1, title: "x", price: 1, deadline: "besok", revisionLimit: 0, status: "pending" }, "tanggal_tidak_valid:deadline");
    bad("user_files", { ...sys("ufile_bad_bucket"), userId: A.creator1, storageFileId: "file_x", bucketId: "bucket-tidak-ada", fileName: "x.png", mimeType: "image/png", sizeBytes: 1, status: "active", createdAt: ts() }, "check_violation:user_files_bucket_id_check");
    bad("deliverables", { ...sys("deliv_orphan"), orderId: "order_tidak_ada", source: "external_url", fileUrl: "https://example.test/x", version: 1, status: "submitted", createdAt: ts() }, "fk_violation:deliverables_order_id_fkey");
    bad("withdrawals", { ...sys("wd_legacy"), userId: A.creator2, amount: 1, payoutMethod: "bank", providerName: "x", accountNumber: "1", accountName: "x", status: "processed" }, "check_violation:withdrawals_status_check");
    bad("transactions", { ...sys("tx_bad_reftype"), userId: A.creator1, amount: 1, type: "payment", referenceId: "x", referenceType: "weird", status: "completed" }, "check_violation:transactions_reference_type_check");

    // Ledger legacy: race reward ganda (dua release untuk sub_1) → yang terawal menang, sisanya ditolak.
    // Wallet legacy creator1 ikut menghitung dua kali → selisih terdeteksi.
    bad("transactions", { ...sys("tx_dup_release", A.creator1), userId: A.creator1, amount: 10000, type: "release", referenceId: "sub_1", referenceType: "campaign_submission", status: "matured" }, REASON_UNIQUE_TX);
    legacyBalanceOverride.set(A.creator1, { balance: (sums.get(A.creator1) ?? 0) + 10000 });
    expectReject("wallets", "wallet_creator1", "wallet_selisih_ledger");

    // L3: reward pending belum matang (+ L5 mature pending ambigu), wallet legacy pending cocok → tidak ada flag ekstra.
    const pendId = txId("anom_pending_release");
    bad("transactions", { ...sys(pendId, A.googlecreator), userId: A.googlecreator, amount: 7000, type: "release", referenceId: "sub_pending", referenceType: "campaign_submission", status: "completed" }, "reward_pending_belum_matang");
    bad("transactions", { ...sys(txId("anom_pending_mature"), A.googlecreator), userId: A.googlecreator, amount: 7000, type: "mature", referenceId: pendId, referenceType: "transaction", status: "pending" }, "mature_pending_ambigu");
    legacyBalanceOverride.set(A.googlecreator, { balance: 0, pending: 7000 });

    // L2: reward lama yang sudah matang → release dimuat, baris mature digabung (tidak dobel hitung).
    const relId = txId("anom_matured_release");
    add("transactions", { ...sys(relId, A.creator2), userId: A.creator2, amount: 3000, type: "release", referenceId: "sub_lama", referenceType: "campaign_submission", status: "matured" });
    ledgerRows.push({ authId: A.creator2, type: "release", amount: 3000 });
    bad("transactions", { ...sys(txId("anom_matured_mature"), A.creator2), userId: A.creator2, amount: 3000, type: "mature", referenceId: relId, referenceType: "transaction", status: "completed" }, "mature_digabung_ke_release");

    // Ledger tidak konsisten: penarikan tanpa kredit apa pun → saldo hasil ledger NEGATIF → wallet ditolak CHECK
    // (tidak dibuat negatif maupun dipaksa 0), dan selisih terhadap wallet legacy ditandai.
    withdrawal("wd_orphan", A.googleumkm, 5000, "requested", "umkm");
    tx("wd_orphan", A.googleumkm, "withdrawal", 5000, "withdrawal", "wd_orphan", "pending");
    legacyBalanceOverride.set(A.googleumkm, { balance: 0 });
    expectReject("wallets", "wallet_googleumkm", "check_violation:wallets_balance_check", { loaded: false });
    expectReject("wallets", "wallet_googleumkm", "wallet_selisih_ledger");
    negativeWallets++;

    // M-012: wallet bersaldo tanpa ledger → tidak boleh menciptakan saldo.
    legacyBalanceOverride.set(A.umkm3, { balance: 12345 });
    expectReject("wallets", "wallet_umkm3", "wallet_tanpa_ledger");

    // Review R1 (S3): kredit/refund yang BELUM menggerakkan uang tidak boleh ikut dijumlahkan (view menjumlah semua status).
    bad("transactions", { ...sys(txId("anom_refund_failed"), A.umkm2), userId: A.umkm2, amount: 500, type: "refund", referenceId: "escrow_probe_refund", referenceType: "escrow", status: "failed" }, "kredit_belum_selesai");
    bad("transactions", { ...sys(txId("anom_release_pending"), A.creator2), userId: A.creator2, amount: 900, type: "release", referenceId: "escrow_probe_rel", referenceType: "escrow", status: "pending" }, "kredit_belum_selesai");
    // withdrawal failed TANPA reversal: uang tidak pernah keluar → debit tidak dimuat (baris withdrawals-nya tetap termuat)
    withdrawal("wd_fail_norev", A.creator2, 4000, "failed");
    bad("transactions", { ...sys(txId("anom_wd_fail_norev"), A.creator2), userId: A.creator2, amount: 4000, type: "withdrawal", referenceId: "wd_fail_norev", referenceType: "withdrawal", status: "failed" }, "withdrawal_gagal_tanpa_reversal");
    // C5: mature completed TANPA referensi padahal creator1 punya release matured → kredit ganda bila dimuat
    bad("transactions", { ...sys(txId("anom_mature_noref"), A.creator1), userId: A.creator1, amount: 10000, type: "mature", status: "completed" }, "mature_ambigu_tanpa_referensi");
    // C11 (R2): baris terawal ditolak (user tak dikenal) tidak boleh "memenangkan" triple; baris sah milik user lain tetap dimuat
    bad("transactions", { ...sys(txId("anom_c11_ghost"), "aw_tidak_ada"), userId: "aw_tidak_ada", amount: 1234, type: "payment", referenceId: "order_c11", referenceType: "order", status: "completed" }, "user_tidak_dikenal:user_id");
    tx("anom_c11_valid", A.umkm1, "payment", 1234, "order", "order_c11", "completed");
    // R4a: createdAt buatan app rusak (teks / epoch angka) → jatuh ke $createdAt sistem + catatan, baris tetap termuat
    add("notifications", { ...sys("ntf_badstamp", A.creator1), userId: A.creator1, title: "x", message: "x", type: "system", isRead: false, createdAt: "kemarin" });
    add("ai_requests", { ...sys("ai_badstamp"), userId: A.umkm1, feature: "brief", prompt: "x", response: "{}", createdAt: 1788000000 });
    expectNote("notifications", "createdat_app_tidak_valid_pakai_system");
    expectNote("ai_requests", "createdat_app_tidak_valid_pakai_system");
    // R4b: admin pemroses tak dikenal pada penarikan (kolom nullable) → null + catatan, baris uang TIDAK ditolak
    add("withdrawals", { ...sys("wd_unk_admin"), userId: A.creator2, amount: 3000, payoutMethod: "bank", providerName: "Bank Uji", accountNumber: "0000000000", accountName: "Rekening Uji", status: "succeeded", processed_by: "aw_tidak_ada", requester_role: "creator", source_origin: "creator", kyc_status: "verified" });
    tx("wd_unk_admin", A.creator2, "withdrawal", 3000, "withdrawal", "wd_unk_admin", "completed");
    expectNote("withdrawals", "user_nullable_tak_dikenal");
    // R4c: platforms berupa string "a, b" dipecah koma
    add("campaigns", { ...sys("camp_csv"), umkmId: A.umkm2, title: "CSV", category: "x", type: "ugc", platforms: "TikTok, Instagram", budget: 0, rewardPer1000Views: 0, status: "draft", claimLimit: 0 });
  }

  // wallet legacy untuk tiap akun yang punya baris users (saldo = Σ ledger; anomali menimpa sebagian)
  const walletOwners = Object.entries(authIds).filter(([k]) => !["noprofile", "dupemail"].includes(k));
  const sumsFinal = new Map<string, number>();
  for (const l of ledgerRows) sumsFinal.set(l.authId, (sumsFinal.get(l.authId) ?? 0) + ledgerDirection(l.type) * l.amount);
  for (const [key, authId] of walletOwners) {
    const ov = legacyBalanceOverride.get(authId);
    add("wallets", { ...sys(`wallet_${key}`), userId: authId, balance: ov?.balance ?? sumsFinal.get(authId) ?? 0, pendingBalance: ov?.pending ?? 0 });
  }
  if (anomalies) {
    // dibuat SETELAH wallet reguler (urutan $createdAt menentukan mana yang "ganda")
    bad("wallets", { ...sys("wallet_ghost"), userId: "aw_tidak_ada", balance: 0, pendingBalance: 0 }, "user_tidak_dikenal:user_id");
    // wallet kedua bersaldo ikut dibandingkan (detail.field = user_id+balance, tanpa angka)
    bad("wallets", { ...sys("wallet_creator1_dobel"), userId: A.creator1, balance: 100, pendingBalance: 0 }, "wallet_ganda");
  }

  // --- catatan & hitungan yang diharapkan ------------------------------------------------------------------
  expectNote("users", "a6_users_id_beda_auth", tables.users.length - (anomalies ? 1 : 0)); // semua baris users diproses kecuali ghost
  for (const [authId, bal] of sumsFinal) if (bal > 0) expected.walletBalances[authId] = bal;
  const loadedOf = (t: string): number =>
    tables[t].length - expected.rejects.filter((r) => r.table === t && !stillLoaded.has(`${r.table}|${r.id}`)).length;
  for (const t of [
    "users", "appeals", "notifications", "ai_requests", "umkm_profiles", "creator_profiles", "creator_social_accounts",
    "creator_portfolios", "user_files", "campaigns", "campaign_assets", "campaign_claims", "campaign_submissions",
    "fraud_checks", "rate_cards", "rate_card_packages", "conversations", "messages", "offers", "orders", "deliverables",
    "revisions", "ratecard_deliverable_validations", "payments", "escrows", "withdrawals", "transactions",
  ]) {
    expected.loaded[t] = loadedOf(t);
  }
  expected.loaded.campaign_briefs = tables.campaign_briefs.length + tables[CAMPAIGN_BRIEFS_V2_ID].length - 1; // brief lama kalah dari v2
  expected.loaded.wallets = expected.loaded.users - negativeWallets; // satu wallet per user termigrasi, dari ledger (saldo negatif ditolak)
  expected.loaded.user_storage_usage = expected.loaded.users; // sumber + backfill untuk yang belum punya
  expected.allowReject = [...new Set(expected.rejects.map((r) => `${r.table}:${r.reason}`))].join(",");

  return { tables, authUsers, storage, expected, authIds };
}

/**
 * Tulis fixture ke layout run-dir `root` (folder sudah ada / akan dibuat). Mengembalikan ringkasan jumlah.
 * Manifest memakai bentuk yang sama dengan export-appwrite (sha256 per berkas tabel, complete=true).
 */
export function writeFixture(root: string, data: FixtureData): { tables: number; rows: number; authUsers: number; files: number } {
  const dir = (...p: string[]): string => path.join(root, ...p);
  const put = (file: string, content: string | Buffer): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode: 0o600 });
  };
  const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");

  const tables: Record<string, { name: string; rows: number; sha256: string }> = {};
  let rows = 0;
  for (const id of ALL_TABLE_IDS) {
    const r = data.tables[id] ?? [];
    const body = jsonl(r);
    put(dir("export", "tables", `${id}.jsonl`), body);
    tables[id] = { name: id === CAMPAIGN_BRIEFS_V2_ID ? "campaign_briefs_v2" : id, rows: r.length, sha256: crypto.createHash("sha256").update(body).digest("hex") };
    rows += r.length;
  }
  put(dir("export", "auth", "users.jsonl"), jsonl(data.authUsers));
  const appwriteTotals = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.rows]));
  const now = new Date().toISOString();
  put(
    dir("export", "manifest.json"),
    JSON.stringify(
      {
        source: { endpointHost: "fixture.example.test", projectId: FIXTURE_PROJECT_ID, databaseId: "fixturedb" },
        appwrite: "staging",
        startedAt: now,
        finishedAt: now,
        tables,
        appwriteTotals,
        authUsers: data.authUsers.length,
        authUsersTotal: data.authUsers.length,
        complete: true,
        synthetic: true,
      },
      null,
      2,
    ),
  );

  let files = 0;
  const sbuckets: Record<string, { files: number; bytes: number; sha256ofIndex: string; appwriteTotal: number }> = {};
  for (const [bucket, b] of Object.entries(data.storage)) {
    const index = jsonl(b.files);
    put(dir("storage", bucket, "_files.jsonl"), index);
    for (const [fileId, blob] of b.blobs) put(dir("storage", bucket, "blobs", fileId), blob);
    sbuckets[bucket] = {
      files: b.files.length,
      bytes: b.files.reduce((n, f) => n + Number(f.sizeBytes ?? 0), 0),
      appwriteTotal: b.files.length,
      sha256ofIndex: crypto.createHash("sha256").update(index).digest("hex"),
    };
    files += b.files.length;
  }
  // Sama bentuknya dengan storage/manifest.json hasil export-storage (copy-storage/reconcile membacanya).
  put(
    dir("storage", "manifest.json"),
    JSON.stringify(
      {
        source: { endpointHost: "fixture.example.test", projectId: FIXTURE_PROJECT_ID },
        appwrite: "staging",
        startedAt: now,
        finishedAt: now,
        buckets: sbuckets,
        totals: { files, bytes: Object.values(sbuckets).reduce((n, e) => n + e.bytes, 0), failed: 0 },
        complete: true,
      },
      null,
      2,
    ),
  );
  put(dir("expected.json"), JSON.stringify(data.expected, null, 2));
  return { tables: ALL_TABLE_IDS.length, rows, authUsers: data.authUsers.length, files };
}
