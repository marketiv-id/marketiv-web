import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildFileRow,
  dbKey,
  indexDbRow,
  ownerFromPermissions,
  parsePermission,
  resolveOwner,
  userIdFromRole,
  type DbOwnerIndex,
} from "../lib/export-storage-logic.ts";

test("parsePermission / userIdFromRole", () => {
  assert.deepEqual(parsePermission('delete("user:abc")'), { action: "delete", role: "user:abc" });
  assert.deepEqual(parsePermission('read("any")'), { action: "read", role: "any" });
  assert.equal(parsePermission("rusak"), null);
  assert.equal(userIdFromRole("user:abc"), "abc");
  assert.equal(userIdFromRole("user:abc/verified"), "abc");
  for (const r of ["any", "users", "users/verified", "team:t1", "team:t1/owner", "label:admin", "guests"]) assert.equal(userIdFromRole(r), null);
});

test("owner dari permissions: delete = pemilik, read user lain = sharedWith", () => {
  const r = ownerFromPermissions(['read("any")', 'read("user:owner1")', 'read("user:friend")', 'update("user:owner1")', 'delete("user:owner1")']);
  assert.deepEqual(r, { owner: "owner1", sharedWith: ["friend"] });
});

test("owner fallback: write lalu update bila tidak ada delete", () => {
  assert.equal(ownerFromPermissions(['read("user:u1")', 'update("user:u2")']).owner, "u2");
  assert.equal(ownerFromPermissions(['update("user:u2")', 'write("user:u3")']).owner, "u3");
  // delete menang atas update walau muncul belakangan
  assert.equal(ownerFromPermissions(['update("user:u2")', 'delete("user:u9")']).owner, "u9");
  // read-nya pemilik tidak dihitung sharedWith; read user yang sama dua kali unik
  assert.deepEqual(ownerFromPermissions(['read("user:u2")', 'update("user:u2")', 'read("user:z")', 'read("user:z")']), { owner: "u2", sharedWith: ["z"] });
});

test("owner: tanpa user role -> null; role non-user dan permission rusak diabaikan", () => {
  assert.deepEqual(ownerFromPermissions([]), { owner: null, sharedWith: [] });
  assert.deepEqual(ownerFromPermissions(['read("any")', 'delete("users")', 'update("team:x")', "sampah"]), { owner: null, sharedWith: [] });
  assert.deepEqual(ownerFromPermissions(['read("user:u1/verified")', 'delete("user:u1/verified")']), { owner: "u1", sharedWith: [] });
});

test("owner fallback dari DB: satu pengguna -> 'db'; permission menang; ambigu/kosong -> 'unknown'", () => {
  const index: DbOwnerIndex = new Map();
  const url = (b: string, f: string) => `https://sgp.cloud.appwrite.io/v1/storage/buckets/${b}/files/${f}/view?project=p`;
  indexDbRow(index, "campaigns", { umkmId: "umkmA", thumbnailUrl: url("campaign-assets", "f1") });
  indexDbRow(index, "umkm_profiles", { userId: "umkmB", logoUrl: url("logos", "f2") });
  indexDbRow(index, "creator_profiles", { userId: "cr1", avatarUrl: url("avatars", "f3"), bannerUrl: url("creator-banners", "f4") });
  indexDbRow(index, "creator_portfolios", { creatorId: "cr1", thumbnailUrl: url("portfolios", "f5"), portfolioUrl: "https://example.com/x" });
  indexDbRow(index, "user_files", { userId: "u7", storageFileId: "f6", bucketId: "user-files" });
  // dua pemilik berbeda merujuk file yang sama = ambigu
  indexDbRow(index, "campaigns", { umkmId: "umkmA", thumbnailUrl: url("campaign-assets", "f9") });
  indexDbRow(index, "campaigns", { umkmId: "umkmZ", thumbnailUrl: url("campaign-assets", "f9") });
  // abaikan: tabel tak dikenal, URL eksternal, pemilik kosong, bukan string
  indexDbRow(index, "campaign_assets", { campaignId: "c", fileUrl: url("campaign-assets", "fX") });
  indexDbRow(index, "campaigns", { umkmId: "umkmA", thumbnailUrl: "https://cdn.example.com/a.png" });
  indexDbRow(index, "campaigns", { umkmId: "", thumbnailUrl: url("campaign-assets", "fY") });
  indexDbRow(index, "campaigns", { umkmId: "umkmA", thumbnailUrl: 123 });

  const own = (b: string, f: string, perms: string[] = []) => resolveOwner(perms, index.get(dbKey(b, f)));
  assert.deepEqual(own("campaign-assets", "f1"), { ownerLegacyUserId: "umkmA", ownerSource: "db", sharedWithLegacyUserIds: [] });
  assert.equal(own("logos", "f2").ownerLegacyUserId, "umkmB");
  assert.equal(own("avatars", "f3").ownerLegacyUserId, "cr1");
  assert.equal(own("creator-banners", "f4").ownerSource, "db");
  assert.equal(own("portfolios", "f5").ownerLegacyUserId, "cr1");
  assert.equal(own("user-files", "f6").ownerLegacyUserId, "u7");
  // bucket berbeda dari URL = bukan rujukan yang sama
  assert.equal(own("logos", "f1").ownerSource, "unknown");
  assert.deepEqual(own("campaign-assets", "f9"), { ownerLegacyUserId: null, ownerSource: "unknown", sharedWithLegacyUserIds: [] });
  assert.equal(index.has(dbKey("campaign-assets", "fX")), false);
  assert.equal(index.has(dbKey("campaign-assets", "fY")), false);
  // permission menang atas DB
  const p = own("campaign-assets", "f1", ['delete("user:other")', 'read("user:umkmA")']);
  assert.deepEqual(p, { ownerLegacyUserId: "other", ownerSource: "permissions", sharedWithLegacyUserIds: ["umkmA"] });
  // tanpa kandidat DB dan tanpa permission
  assert.deepEqual(resolveOwner(['read("any")'], undefined), { ownerLegacyUserId: null, ownerSource: "unknown", sharedWithLegacyUserIds: [] });
  // sharedWith tidak memuat owner hasil DB
  assert.deepEqual(resolveOwner(['read("user:umkmA")', 'read("user:zz")'], new Set(["umkmA"])).sharedWithLegacyUserIds, ["zz"]);
});

test("buildFileRow: bentuk dan urutan kunci baris _files.jsonl; permissions disalin apa adanya", () => {
  const perms = ['read("any")', 'delete("user:o")'];
  const row = buildFileRow(
    { $id: "f1", name: "a.png", mimeType: "image/png", sizeOriginal: 10, $createdAt: "2026-01-02T03:04:05.000+00:00", $permissions: perms },
    "logos",
    { sizeBytes: 10, sha256: "ab".repeat(32) },
    resolveOwner(perms),
  );
  assert.deepEqual(Object.keys(row), ["fileId", "bucket", "name", "mimeType", "sizeBytes", "sha256", "createdAt", "permissions", "ownerLegacyUserId", "ownerSource", "sharedWithLegacyUserIds"]);
  assert.deepEqual(row.permissions, perms);
  assert.notEqual(row.permissions, perms); // salinan, bukan referensi
  assert.equal(row.ownerLegacyUserId, "o");
  assert.equal(row.ownerSource, "permissions");
  assert.equal(row.bucket, "logos");
});
