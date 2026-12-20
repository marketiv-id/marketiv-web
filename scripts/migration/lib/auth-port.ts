/**
 * Antarmuka bagian Auth untuk import-users, dengan dua implementasi.
 *
 *  - RestAuthAdmin : supabase-js `auth.admin.createUser` (GoTrue asli). Dipakai untuk staging asli
 *                    dan Supabase lokal asli (`supabase start`).
 *  - PgAuthAdmin   : INSERT langsung ke `auth.users` shim harness lokal (tanpa GoTrue).
 *
 * Tidak ada nilai email/hash di pesan error atau log. Pemanggil hanya menerima kode yang sudah disanitasi.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Target } from "./cli.ts";
import { GuardError } from "./exit.ts";
import { safeCode } from "./import-users-logic.ts";

export interface CreateUserInput {
  email: string;
  emailConfirm: boolean;
  /** Hash PHC Appwrite apa adanya. Tidak ada = akun tanpa password. */
  passwordHash?: string;
  appMetadata: Record<string, unknown>;
}

export type CreateUserResult = { id: string } | { error: "already_registered" | "other"; code?: string };

export interface AuthAdminPort {
  /** Cari akun Auth yang `app_metadata.legacy_user_id`-nya = legacyId. */
  findByLegacyId(legacyId: string): Promise<{ id: string } | null>;
  createUser(input: CreateUserInput): Promise<CreateUserResult>;
}

// ---------------------------------------------------------------------------
// REST (GoTrue admin API)
// ---------------------------------------------------------------------------

/**
 * Jumlah akun Auth (untuk --require-empty). REST: satu halaman berisi 1 akun cukup untuk tahu "tidak kosong";
 * hasilnya 0 atau 1 (bukan total). Pg: hitungan sebenarnya dari auth.users.
 */
export async function restCountAuthUsers(admin: SupabaseClient): Promise<number> {
  const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
  if (error) throw new Error(`listUsers gagal (code=${safeCode(error.code ?? error.status)})`);
  return data.users.length;
}

export async function pgCountAuthUsers(db: PgQueryable): Promise<number> {
  const r = await db.query("select count(*)::int as n from auth.users");
  return Number(r.rows[0]?.n ?? 0);
}

/** Pesan GoTrue untuk email ganda: "A user with this email address has already been registered". */
const ALREADY_RE = /already|exists|registered/i;

export class RestAuthAdmin implements AuthAdminPort {
  private readonly admin: SupabaseClient;
  private readonly pageSize: number;
  /** Peta legacy_user_id -> uuid, dibaca SATU kali (lazy) lewat listUsers berpaginasi. */
  private index: Map<string, string> | null = null;

  constructor(admin: SupabaseClient, opts: { pageSize?: number } = {}) {
    this.admin = admin;
    this.pageSize = opts.pageSize ?? 1000;
  }

  async createUser(input: CreateUserInput): Promise<CreateUserResult> {
    const { data, error } = await this.admin.auth.admin.createUser({
      email: input.email,
      email_confirm: input.emailConfirm,
      ...(input.passwordHash !== undefined && { password_hash: input.passwordHash }),
      app_metadata: input.appMetadata,
    });
    if (error) {
      const code = safeCode(error.code ?? error.status);
      const dup = error.code === "email_exists" || error.code === "user_already_exists" || (error.status === 422 && ALREADY_RE.test(error.message ?? ""));
      return dup ? { error: "already_registered", code } : { error: "other", code };
    }
    const id = data?.user?.id;
    return id ? { id } : { error: "other", code: "no_user_in_response" };
  }

  async findByLegacyId(legacyId: string): Promise<{ id: string } | null> {
    if (!this.index) this.index = await this.loadIndex();
    const id = this.index.get(legacyId);
    return id ? { id } : null;
  }

  private async loadIndex(): Promise<Map<string, string>> {
    const index = new Map<string, string>();
    for (let page = 1; page <= 10_000; page++) {
      const { data, error } = await this.admin.auth.admin.listUsers({ page, perPage: this.pageSize });
      if (error) throw new Error(`listUsers gagal (code=${safeCode(error.code ?? error.status)})`);
      for (const u of data.users) {
        const lid = (u.app_metadata as Record<string, unknown> | undefined)?.legacy_user_id;
        if (typeof lid === "string") index.set(lid, u.id);
      }
      if (data.users.length < this.pageSize) return index;
    }
    throw new Error("listUsers: halaman melebihi batas aman");
  }
}

// ---------------------------------------------------------------------------
// Pg (HANYA harness lokal)
// ---------------------------------------------------------------------------

/** Subset pg.Pool yang dipakai (agar uji bisa memberi tiruan). */
export interface PgQueryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * !!! BUKAN JALUR PRODUKSI. HANYA UNTUK HARNESS LOKAL (`local-pg`) !!!
 * Menyisipkan langsung ke `auth.users` SHIM (id gen_random_uuid, email, encrypted_password = hash PHC,
 * email_confirmed_at, raw_app_meta_data) supaya uji end-to-end jalan tanpa GoTrue.
 * Tidak membuat `auth.identities`, tidak memvalidasi hash, tidak mengirim email: staging/prod
 * wajib lewat RestAuthAdmin (GoTrue). Konstruktor menolak target selain `local` (GuardError).
 */
export class PgAuthAdmin implements AuthAdminPort {
  private readonly db: PgQueryable;

  constructor(db: PgQueryable, target: Target) {
    if (target !== "local") {
      throw new GuardError("PgAuthAdmin hanya untuk --target local (insert langsung ke auth.users); staging/prod wajib RestAuthAdmin");
    }
    this.db = db;
  }

  async findByLegacyId(legacyId: string): Promise<{ id: string } | null> {
    const r = await this.db.query("select id from auth.users where raw_app_meta_data ->> 'legacy_user_id' = $1 limit 1", [legacyId]);
    const id = r.rows[0]?.id;
    return typeof id === "string" ? { id } : null;
  }

  async createUser(input: CreateUserInput): Promise<CreateUserResult> {
    try {
      const r = await this.db.query(
        `insert into auth.users
           (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
         values
           (gen_random_uuid(), 'authenticated', 'authenticated', $1, $2, case when $3::boolean then now() end,
            $4::jsonb, '{}'::jsonb, now(), now())
         returning id`,
        [
          input.email,
          input.passwordHash ?? null,
          input.emailConfirm,
          JSON.stringify({ provider: "email", providers: ["email"], ...input.appMetadata }),
        ],
      );
      const id = r.rows[0]?.id;
      return typeof id === "string" ? { id } : { error: "other", code: "no_row_returned" };
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      // 23505 = unique_violation (indeks unik email shim). Pesan asli memuat email, jadi tidak diteruskan.
      return code === "23505" ? { error: "already_registered", code: "23505" } : { error: "other", code: safeCode(code) };
    }
  }
}
