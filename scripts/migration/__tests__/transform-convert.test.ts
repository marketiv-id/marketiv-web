import assert from "node:assert/strict";
import { test } from "node:test";

import { tableByPg } from "../mapping.ts";
import { convertValue, parseIsoTimestamp, rowId, RowRejected, transformColumns, type ConvertCtx } from "../lib/transform-convert.ts";

const UUID = "11111111-1111-4111-8111-111111111111";
function ctx(): ConvertCtx & { notes: string[] } {
  const notes: string[] = [];
  return { userMap: new Map([["aw_user", UUID]]), note: (k) => notes.push(k), notes };
}
const col = (kind: Parameters<typeof convertValue>[0]["kind"], pg = "kolom") => ({ pg, kind });

function rejectReason(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof RowRejected, "harus RowRejected");
    return e.reason;
  }
  assert.fail("harus ditolak");
}

test("timestamp: ISO dengan zona, Z, pecahan detik; hasil UTC", () => {
  assert.equal(parseIsoTimestamp("2026-09-01T00:00:00.000+00:00", 0)?.iso, "2026-09-01T00:00:00.000Z");
  assert.equal(parseIsoTimestamp("2026-09-01T07:30:00+07:00", 0)?.iso, "2026-09-01T00:30:00.000Z");
  assert.equal(parseIsoTimestamp("2026-09-01T00:00:00Z", 0)?.iso, "2026-09-01T00:00:00.000Z");
  assert.equal(parseIsoTimestamp("2026-09-01T00:00:00.123456Z", 0)?.iso, "2026-09-01T00:00:00.123Z");
  assert.equal(parseIsoTimestamp("2026-09-01 10:00:00-0530", 0)?.iso, "2026-09-01T15:30:00.000Z");
});

test("deadline tanpa zona dianggap WIB (+07:00) dan dicatat; tidak bergantung zona mesin", () => {
  const c = ctx();
  assert.equal(convertValue(col("ts_lenient", "deadline"), "2026-12-01", c), "2026-11-30T17:00:00.000Z");
  assert.equal(convertValue(col("ts_lenient", "deadline"), "2026-12-15T10:00:00", c), "2026-12-15T03:00:00.000Z");
  assert.deepEqual(c.notes, ["deadline_tanpa_zona_dianggap_wib", "deadline_tanpa_zona_dianggap_wib"]);
  const c2 = ctx();
  // zona eksplisit → tidak ada catatan
  assert.equal(convertValue(col("ts_lenient", "deadline"), "2026-12-10T10:00:00+07:00", c2), "2026-12-10T03:00:00.000Z");
  assert.deepEqual(c2.notes, []);
});

test("kolom ts tanpa zona dianggap UTC + catatan; tanggal mustahil ditolak (bukan digulung)", () => {
  const c = ctx();
  assert.equal(convertValue(col("ts", "paid_at"), "2026-09-01T10:00:00", c), "2026-09-01T10:00:00.000Z");
  assert.deepEqual(c.notes, ["paid_at_tanpa_zona_dianggap_utc"]);
  for (const bad of ["besok", "2026-02-31", "2026-13-01", "2026-01-01T25:00:00", "1800-01-01", "01/12/2026", ""]) {
    if (bad === "") {
      assert.equal(convertValue(col("ts", "x"), bad, ctx()), null); // kosong = tidak ada
      continue;
    }
    assert.match(rejectReason(() => convertValue(col("ts_lenient", "deadline"), bad, ctx())), /^tanggal_tidak_valid:deadline$/, bad);
  }
  assert.equal(rejectReason(() => convertValue(col("ts", "paid_at"), "bukan", ctx())), "datetime_tidak_valid:paid_at");
  assert.equal(rejectReason(() => convertValue(col("ts", "paid_at"), 12345, ctx())), "datetime_tidak_valid:paid_at");
});

test("angka: int/money bulat; pecahan, NaN, teks ditolak; numeric menerima pecahan", () => {
  assert.equal(convertValue(col("money", "budget"), 500000, ctx()), 500000);
  assert.equal(convertValue(col("int", "n"), "42", ctx()), 42);
  assert.equal(rejectReason(() => convertValue(col("money", "budget"), 1500.5, ctx())), "bukan_bilangan_bulat:budget");
  assert.equal(rejectReason(() => convertValue(col("int", "n"), "abc", ctx())), "bukan_bilangan_bulat:n");
  assert.equal(rejectReason(() => convertValue(col("money", "budget"), 2 ** 60, ctx())), "bukan_bilangan_bulat:budget");
  assert.equal(convertValue(col("number", "rating"), 4.5, ctx()), 4.5);
  assert.equal(rejectReason(() => convertValue(col("number", "rating"), "x", ctx())), "bukan_angka:rating");
});

test("boolean, teks, lowercase, NUL", () => {
  assert.equal(convertValue(col("bool"), true, ctx()), true);
  assert.equal(convertValue(col("bool"), "false", ctx()), false);
  assert.equal(rejectReason(() => convertValue(col("bool", "b"), "mungkin", ctx())), "bukan_boolean:b");
  assert.equal(convertValue(col("lower"), "  Kuliner ", ctx()), "kuliner");
  assert.equal(convertValue(col("text"), null, ctx()), null);
  assert.equal(convertValue(col("text"), undefined, ctx()), null);
  const c = ctx();
  assert.equal(convertValue(col("text", "judul"), "a\u0000b", c), "ab");
  assert.deepEqual(c.notes, ["nul_dibuang:judul"]);
  assert.equal(rejectReason(() => convertValue(col("text", "judul"), { a: 1 }, ctx())), "bukan_teks:judul");
});

test("user: ID Auth lama → uuid; tak dikenal ditolak TANPA membocorkan ID di alasan", () => {
  assert.equal(convertValue(col("user", "user_id"), "aw_user", ctx()), UUID);
  assert.equal(convertValue(col("user", "processed_by"), "", ctx()), null);
  const reason = rejectReason(() => convertValue(col("user", "user_id"), "aw_rahasia_123", ctx()));
  assert.equal(reason, "user_tidak_dikenal:user_id");
  assert.ok(!reason.includes("rahasia"));
});

test("array platform: array / string JSON / string tunggal, di-lowercase", () => {
  assert.deepEqual(convertValue(col("text_array"), ["TikTok", " instagram "], ctx()), ["tiktok", "instagram"]);
  assert.deepEqual(convertValue(col("text_array"), '["YouTube"]', ctx()), ["youtube"]);
  assert.deepEqual(convertValue(col("text_array"), "TikTok", ctx()), ["tiktok"]);
  assert.deepEqual(convertValue(col("text_array"), "TikTok, Instagram ,youtube,", ctx()), ["tiktok", "instagram", "youtube"]); // "a,b" dipecah koma
  assert.equal(rejectReason(() => convertValue(col("text_array", "platforms"), { a: 1 }, ctx())), "bukan_array:platforms");
});

test("JSON-string → jsonb: valid, kosong, rusak (null/[] + catatan sesuai kind)", () => {
  const c = ctx();
  assert.deepEqual(convertValue(col("json_object", "do_and_dont"), '{"do":["a"],"dont":[]}', c), { do: ["a"], dont: [] });
  assert.equal(convertValue(col("json_object", "do_and_dont"), "", c), null);
  assert.equal(convertValue(col("json_object", "do_and_dont"), "{bukan json", c), null);
  assert.equal(convertValue(col("json_object", "do_and_dont"), "[1,2]", c), null); // array bukan object
  assert.deepEqual(convertValue(col("json_array", "materials"), '["a","b"]', c), ["a", "b"]);
  assert.deepEqual(convertValue(col("json_array", "materials"), "", c), []);
  assert.deepEqual(convertValue(col("json_array", "materials"), "[tidak valid", c), []);
  assert.deepEqual(convertValue(col("json_array", "materials"), '{"a":1}', c), []);
  assert.deepEqual(c.notes, [
    "json_tidak_valid_dibuang:do_and_dont",
    "json_tidak_valid_dibuang:do_and_dont",
    "json_tidak_valid_dibuang:materials",
    "json_tidak_valid_dibuang:materials",
  ]);
  // objek asli (bukan string) diterima apa adanya
  assert.deepEqual(convertValue(col("json_object", "do_and_dont"), { do: [] }, ctx()), { do: [] });
});

test("transformColumns: snake_case, created_at/updated_at (kolom app menang), null tidak dikirim", () => {
  const t = tableByPg("notifications")!;
  const out = transformColumns(
    t,
    { $id: "n1", $createdAt: "2026-09-01T00:00:00.000+00:00", $updatedAt: "2026-09-02T00:00:00.000+00:00", createdAt: "2026-08-01T00:00:00.000+00:00", userId: "aw_user", title: "Halo", message: null, type: "system", isRead: false },
    ctx(),
  );
  assert.deepEqual(out, {
    user_id: UUID,
    title: "Halo",
    type: "system",
    is_read: false,
    created_at: "2026-08-01T00:00:00.000Z",
    updated_at: "2026-09-02T00:00:00.000Z",
  });
  assert.ok(!("message" in out));
  // $permissions, $sequence, ownerUserId tidak ikut
  const t2 = tableByPg("campaigns")!;
  const out2 = transformColumns(t2, { $id: "c", $createdAt: "2026-09-01T00:00:00.000Z", $updatedAt: "2026-09-01T00:00:00.000Z", $permissions: ["x"], ownerUserId: "aw_user", umkmId: "aw_user", platforms: ["TikTok"] }, ctx());
  assert.ok(!("$permissions" in out2) && !("owner_user_id" in out2) && !("ownerUserId" in out2));
  assert.deepEqual(out2.platforms, ["tiktok"]);
});

test("rowId: kosong ditolak", () => {
  assert.equal(rowId({ $id: " abc " }), "abc");
  assert.equal(rejectReason(() => rowId({})), "id_kosong");
});
