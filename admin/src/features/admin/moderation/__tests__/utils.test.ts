import { describe, expect, it } from "vitest";

import type { ModerationUser } from "../types";
import {
  canReviewAppeal,
  escapeLikePattern,
  getAvailableUserActions,
  isAppealOverdue,
  isUuid,
  matchesAppealFilter,
  normalizeSearchTerm,
  safeHttpUrl,
} from "../utils";

const user = (patch: Partial<ModerationUser> = {}): ModerationUser => ({
  id: "11111111-1111-4111-8111-111111111111",
  email: "u@example.test",
  role: "creator",
  status: "active",
  kycStatus: "none",
  suspendedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...patch,
});

describe("getAvailableUserActions", () => {
  it("akun aktif non-admin: suspend + verify_kyc", () => {
    expect(getAvailableUserActions(user(), "admin-id")).toEqual(["suspend", "verify_kyc"]);
  });

  it("KYC terverifikasi: tanpa verify_kyc", () => {
    expect(getAvailableUserActions(user({ kycStatus: "verified" }), null)).toEqual(["suspend"]);
  });

  it("suspended: unsuspend, tanpa suspend", () => {
    expect(getAvailableUserActions(user({ status: "suspended", kycStatus: "verified" }), null)).toEqual(["unsuspend"]);
  });

  it("terminated: tidak bisa dipulihkan langsung", () => {
    expect(getAvailableUserActions(user({ status: "terminated", kycStatus: "verified" }), null)).toEqual([]);
  });

  it("akun admin dan akun sendiri tidak bisa ditangguhkan", () => {
    expect(getAvailableUserActions(user({ role: "admin", kycStatus: "verified" }), null)).toEqual([]);
    const self = user({ kycStatus: "verified" });
    expect(getAvailableUserActions(self, self.id)).toEqual([]);
  });
});

describe("appeal helpers", () => {
  it("filter banding", () => {
    expect(matchesAppealFilter("submitted", "open")).toBe(true);
    expect(matchesAppealFilter("under_review", "open")).toBe(true);
    expect(matchesAppealFilter("approved", "open")).toBe(false);
    expect(matchesAppealFilter("approved", "approved")).toBe(true);
    expect(matchesAppealFilter("rejected", "approved")).toBe(false);
    expect(matchesAppealFilter("rejected", "all")).toBe(true);
  });

  it("hanya banding terbuka yang bisa diputus", () => {
    expect(canReviewAppeal("submitted")).toBe(true);
    expect(canReviewAppeal("under_review")).toBe(true);
    expect(canReviewAppeal("approved")).toBe(false);
    expect(canReviewAppeal("rejected")).toBe(false);
  });

  it("deteksi lewat SLA", () => {
    const now = new Date("2026-06-10T00:00:00.000Z");
    expect(isAppealOverdue("2026-06-09T00:00:00.000Z", now)).toBe(true);
    expect(isAppealOverdue("2026-06-11T00:00:00.000Z", now)).toBe(false);
    expect(isAppealOverdue("bukan-tanggal", now)).toBe(false);
  });
});

describe("input helpers", () => {
  it("isUuid", () => {
    expect(isUuid("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isUuid(" 11111111-1111-4111-8111-111111111111 ")).toBe(true);
    expect(isUuid("abc")).toBe(false);
  });

  it("escapeLikePattern menetralkan wildcard", () => {
    expect(escapeLikePattern("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
  });

  it("normalizeSearchTerm", () => {
    expect(normalizeSearchTerm("   ")).toBeNull();
    expect(normalizeSearchTerm("  a@b.c ")).toBe("a@b.c");
    expect(normalizeSearchTerm("x".repeat(300))).toHaveLength(100);
  });

  it("safeHttpUrl hanya menerima http(s)", () => {
    expect(safeHttpUrl("https://example.test/bukti.png")).toBe("https://example.test/bukti.png");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,x")).toBeNull();
    expect(safeHttpUrl("bukan url")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });
});
