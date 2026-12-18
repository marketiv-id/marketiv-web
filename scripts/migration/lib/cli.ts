import { parseArgs } from "node:util";

import { UsageError } from "./exit.ts";
import { assertProdEnvClean } from "./guard.ts";

export type Target = "local" | "staging" | "prod";

export interface CommonFlags {
  target: Target;
  runDir?: string;
  runId?: string;
  dryRun: boolean;
  confirmRef?: string;
  only?: string[];
  batchSize: number;
  resume: boolean;
  limit?: number;
  requireEmpty: boolean;
}

type ExtraSpec = Record<string, { type: "boolean" | "string"; default?: boolean | string }>;

/**
 * Parser bersama. Flag tak dikenal ditolak (exit 2).
 *
 * `--target prod` diterima di sini, tetapi TIDAK otomatis boleh melakukan apa pun. Pagar prod berlapis:
 *   1. di sini  : env harus bersih dari campuran staging/Appwrite-staging (assertProdEnvClean, exit 3);
 *   2. createSupabase/assertSupabaseTarget (lib/guard.ts): --confirm-ref = ref prod terpin, URL persis, DB URL tervalidasi;
 *   3. tiap skrip penulis: assertProdWriteFlags (--require-empty wajib kecuali --dry-run).
 * Skrip yang tidak boleh menyentuh prod (reset-target, login-hash-check) memanggil denyProd.
 */
export function parseCli<E extends ExtraSpec>(argv: string[], extra?: E) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        target: { type: "string" },
        "run-dir": { type: "string" },
        "run-id": { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "confirm-ref": { type: "string" },
        only: { type: "string" },
        "batch-size": { type: "string", default: "200" },
        resume: { type: "boolean", default: false },
        limit: { type: "string" },
        "require-empty": { type: "boolean", default: false },
        ...(extra ?? {}),
      },
    });
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  const v = parsed.values as Record<string, string | boolean | undefined>;
  const target = v.target;
  if (target !== "local" && target !== "staging" && target !== "prod") throw new UsageError("--target local|staging|prod wajib");
  if (target === "prod") assertProdEnvClean();
  const batchSize = Number(v["batch-size"]);
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new UsageError("--batch-size harus bilangan bulat > 0");
  const limit = v.limit === undefined ? undefined : Number(v.limit);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new UsageError("--limit harus bilangan bulat > 0");
  const common: CommonFlags = {
    target,
    runDir: v["run-dir"] as string | undefined,
    runId: v["run-id"] as string | undefined,
    dryRun: Boolean(v["dry-run"]),
    confirmRef: v["confirm-ref"] as string | undefined,
    only: typeof v.only === "string" ? v.only.split(",").map((s) => s.trim()).filter(Boolean) : undefined,
    batchSize,
    resume: Boolean(v.resume),
    limit,
    requireEmpty: Boolean(v["require-empty"]),
  };
  return { common, raw: v as Record<string, string | boolean | undefined> };
}
