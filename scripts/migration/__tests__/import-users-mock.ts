/**
 * Alat bantu uji import-users: port Auth + store in-memory, fixture export sintetis, hash Argon2 sintetis.
 * Semua data buatan (tanpa PII asli). Email/nama/hash di sini sengaja berupa "sentinel" yang gampang di-grep
 * untuk membuktikan tidak bocor ke log/state/rejects/ringkasan.
 */
import crypto from "node:crypto";
import fs from "node:fs";

import type { AuthAdminPort, CreateUserInput, CreateUserResult } from "../lib/auth-port.ts";
import { MapStoreError, type LegacyMapRow, type LegacyMapStore } from "../lib/import-users-store.ts";
import type { RunDir } from "../lib/run-dir.ts";
import type { RejectRecord } from "../lib/types.ts";

export interface MemUser {
  id: string;
  email: string;
  emailConfirm: boolean;
  passwordHash?: string;
  appMetadata: Record<string, unknown>;
}

export class MemAuthPort implements AuthAdminPort {
  users: MemUser[] = [];
  createCalls = 0;
  findCalls = 0;
  /** Paksa createUser untuk email tertentu membalas error lain. */
  failEmails = new Map<string, string>();
  private seq = 0;

  async findByLegacyId(legacyId: string): Promise<{ id: string } | null> {
    this.findCalls++;
    const u = this.users.find((x) => x.appMetadata.legacy_user_id === legacyId);
    return u ? { id: u.id } : null;
  }

  async createUser(input: CreateUserInput): Promise<CreateUserResult> {
    this.createCalls++;
    const fail = this.failEmails.get(input.email);
    if (fail) return { error: "other", code: fail };
    if (this.users.some((u) => u.email === input.email)) return { error: "already_registered", code: "email_exists" };
    const id = `00000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    this.users.push({
      id,
      email: input.email,
      emailConfirm: input.emailConfirm,
      ...(input.passwordHash !== undefined && { passwordHash: input.passwordHash }),
      appMetadata: input.appMetadata,
    });
    return { id };
  }

  /** Sisipkan akun yang sudah ada (mis. dibuat run sebelumnya atau milik orang lain). */
  seed(email: string, appMetadata: Record<string, unknown> = {}): MemUser {
    const id = `11111111-1111-4111-8111-${String(++this.seq).padStart(12, "0")}`;
    const u: MemUser = { id, email, emailConfirm: true, appMetadata };
    this.users.push(u);
    return u;
  }
}

export class MemStore implements LegacyMapStore {
  map = new Map<string, { userId: string; legacyUsersRowId: string | null }>();
  rejects: Array<{ runId: string; rec: RejectRecord }> = [];
  upserts = 0;
  /** Simulasikan upsert yang gagal / yang diam-diam tidak menyimpan. */
  failUpsertCode: string | null = null;
  dropUpserts = false;

  async loadMappedIds(): Promise<Set<string>> {
    return new Set(this.map.keys());
  }
  async upsert(row: LegacyMapRow): Promise<void> {
    this.upserts++;
    if (this.failUpsertCode) throw new MapStoreError(this.failUpsertCode);
    if (this.dropUpserts) return;
    const prev = this.map.get(row.legacyUserId);
    this.map.set(row.legacyUserId, { userId: row.userId, legacyUsersRowId: row.legacyUsersRowId ?? prev?.legacyUsersRowId ?? null });
  }
  async countAll(): Promise<number> {
    return this.map.size;
  }
  async countPresent(ids: string[]): Promise<number> {
    return ids.filter((i) => this.map.has(i)).length;
  }
  async recordReject(runId: string, rec: RejectRecord): Promise<void> {
    this.rejects.push({ runId, rec });
  }
}

// ---------------------------------------------------------------------------
// Hash Argon2 sintetis (PHC) + verifikasi lewat crypto.argon2Sync (Node >= 24.7)
// ---------------------------------------------------------------------------

export interface ArgonParams {
  m: number;
  t: number;
  p: number;
}
/** Dua varian produksi (audit A8). */
export const VARIANT_A: ArgonParams = { m: 65536, t: 4, p: 3 };
export const VARIANT_B: ArgonParams = { m: 7168, t: 5, p: 1 };

const b64 = (b: Buffer): string => b.toString("base64").replace(/=+$/, "");
const unb64 = (s: string): Buffer => Buffer.from(s, "base64");

interface Argon2Opts {
  message: string;
  nonce: Buffer;
  parallelism: number;
  tagLength: number;
  memory: number;
  passes: number;
}
/** crypto.argon2Sync ada di Node >= 24.7 tapi belum di @types/node 22: tipe dideklarasikan di sini. */
export type Argon2Sync = (algorithm: "argon2id" | "argon2i" | "argon2d", opts: Argon2Opts) => Buffer;
export function getArgon2Sync(): Argon2Sync | undefined {
  return (crypto as unknown as { argon2Sync?: Argon2Sync }).argon2Sync;
}
function argon2Sync(...a: Parameters<Argon2Sync>): Buffer {
  const fn = getArgon2Sync();
  if (!fn) throw new Error("crypto.argon2Sync tidak tersedia (butuh Node >= 24.7)");
  return fn(...a);
}

export function makePhc(password: string, params: ArgonParams, salt: Buffer, tagLength = 32): string {
  const tag = argon2Sync("argon2id", { message: password, nonce: salt, parallelism: params.p, tagLength, memory: params.m, passes: params.t });
  return `$argon2id$v=19$m=${params.m},t=${params.t},p=${params.p}$${b64(salt)}$${b64(tag)}`;
}

/** Hitung ulang dari salt+params di hash PHC lalu bandingkan (constant-time). */
export function verifyPhc(phc: string, password: string): boolean {
  const m = /^\$argon2(id|i|d)\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(phc);
  if (!m) throw new Error("bukan PHC Argon2 yang valid");
  const [, type, , mem, t, p, salt, tag] = m;
  const expected = unb64(tag);
  const actual = argon2Sync(`argon2${type}` as "argon2id", {
    message: password,
    nonce: unb64(salt),
    parallelism: Number(p),
    tagLength: expected.length,
    memory: Number(mem),
    passes: Number(t),
  });
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

// ---------------------------------------------------------------------------
// Fixture export
// ---------------------------------------------------------------------------

export const ADMIN_ID = "6a8cd8c4002ecd2aac61";
export const A5_ID = "6aba8a340034686abc0f";
export const U2_ID = "6b00000000000000u002";
export const GOOGLE_ID = "6b00000000000000g001";
export const IMPOSTER_ID = "6b00000000000000x999";

/** Kata sentinel: tidak boleh muncul di log/state/rejects/ringkasan. */
export const PII = {
  adminEmailRaw: "  Admin.Pemilik@Contoh-PII.TEST ",
  adminEmail: "admin.pemilik@contoh-pii.test",
  adminName: "Nama Rahasia Admin",
  u2Email: "budi.rahasia@contoh-pii.test",
  googleEmail: "gina.google@contoh-pii.test",
  a5Email: "orang.a5@contoh-pii.test",
  imposterEmail: "pura.pura.admin@contoh-pii.test",
};

export interface Fixture {
  authRows: Array<Record<string, unknown>>;
  hashes: Record<string, string>;
}

let cachedFixture: Fixture | null = null;

/** Hash Argon2 mahal (64 MiB): dihitung sekali per proses uji, lalu disalin. */
export function makeFixture(): Fixture {
  cachedFixture ??= buildFixture();
  return structuredClone(cachedFixture);
}

function buildFixture(): Fixture {
  const hashA1 = makePhc("sandi-uji-admin", VARIANT_A, Buffer.from("salt-admin-0001xx"));
  const hashB = makePhc("sandi-uji-budi", VARIANT_B, Buffer.from("salt-budi-0002xxx"));
  const hashA2 = makePhc("sandi-uji-a5", VARIANT_A, Buffer.from("salt-a5-0003xxxxx"));
  const hashImp = makePhc("sandi-uji-imposter", VARIANT_B, Buffer.from("salt-imp-0004xxxx"));
  const base = { $createdAt: "2026-01-01T00:00:00.000+00:00", status: true, labels: [] as string[] };
  return {
    hashes: { admin: hashA1, u2: hashB, a5: hashA2, imposter: hashImp },
    authRows: [
      { ...base, $id: ADMIN_ID, email: PII.adminEmailRaw, name: PII.adminName, password: hashA1, emailVerification: true, labels: ["admin"] },
      { ...base, $id: U2_ID, email: PII.u2Email, name: "Budi Rahasia", password: hashB, emailVerification: false },
      { ...base, $id: GOOGLE_ID, email: PII.googleEmail, name: "Gina Google", password: "", emailVerification: true },
      { ...base, $id: A5_ID, email: PII.a5Email, name: "Orang A5", password: hashA2, emailVerification: true },
      { ...base, $id: IMPOSTER_ID, email: PII.imposterEmail, name: "Pura Pura", password: hashImp, emailVerification: true, labels: ["admin"], prefs: { role: "admin" } },
    ],
  };
}

export function writeJsonlFile(file: string, rows: unknown[]): void {
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""), { mode: 0o600 });
}

/** Tulis export Auth + tabel users (A5 sengaja tanpa baris users; $id baris ≠ ID Auth, audit A6). */
export function writeExport(run: RunDir, fx: Fixture, opts: { usersTable?: boolean } = {}): void {
  writeJsonlFile(run.p("export", "auth", "users.jsonl"), fx.authRows);
  if (opts.usersTable === false) return;
  writeJsonlFile(run.p("export", "tables", "users.jsonl"), [
    { $id: "rowAdmin000000000001", userId: ADMIN_ID },
    { $id: "rowU2000000000000002", userId: U2_ID },
    { $id: "rowGoogle0000000003", userId: GOOGLE_ID },
    { $id: "rowImposter00000004", userId: IMPOSTER_ID },
  ]);
}

/** Semua isi teks berkas di bawah folder run (untuk grep kebocoran). */
export function readAllRunText(run: RunDir, subdirs: string[] = ["logs", "state", "rejects", "reports"]): string {
  let out = "";
  for (const d of subdirs) {
    const dir = run.p(d);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) out += fs.readFileSync(run.p(d, f), "utf8") + "\n";
  }
  if (fs.existsSync(run.p("run.json"))) out += fs.readFileSync(run.p("run.json"), "utf8");
  return out;
}
