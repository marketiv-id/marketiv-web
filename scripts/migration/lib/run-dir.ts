import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { optionalEnv } from "./env.ts";
import { GuardError, UsageError } from "./exit.ts";
import { RUN_KINDS, type RunKind } from "./types.ts";

/** Akar repo = dua tingkat di atas scripts/migration/lib. */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

export function dataRoot(): string {
  return path.resolve(optionalEnv("MIGRATION_DATA_ROOT") ?? path.join(os.homedir(), "migration-data"));
}

/** Tolak path di dalam repo (dump berisi PII dan hash password). realpath dipakai agar symlink tidak lolos. */
export function assertOutsideRepo(p: string, repoRoot: string = REPO_ROOT): void {
  const real = (x: string): string => {
    let cur = path.resolve(x);
    const tail: string[] = [];
    while (!fs.existsSync(cur)) {
      tail.unshift(path.basename(cur));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return path.join(fs.realpathSync(cur), ...tail);
  };
  const rel = path.relative(real(repoRoot), real(p));
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    throw new GuardError("run-dir berada di dalam repo: ditolak (data berisi PII)");
  }
}

export function makeRunId(kind: RunKind, target: string, now: Date = new Date()): string {
  const ts = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return `${ts}-${kind}-${target}`;
}

const RUN_ID_RE = /^\d{8}T\d{6}Z-(rehearsal1|rehearsal2|synthetic|cutover|test)-[a-z0-9-]+$/;

export const SUBDIRS = [
  "export/tables",
  "export/auth",
  "storage",
  "state",
  "logs",
  "reports",
  "rejects",
] as const;

export interface RunDir {
  root: string;
  runId: string;
  p: (...parts: string[]) => string;
}

/** Buat (atau pakai ulang bila --resume/--run-dir) folder run. Izin 0700 untuk folder, 0600 untuk berkas. */
export function openRunDir(opts: { runDir?: string; runId?: string; kind: RunKind; target: string }): RunDir {
  if (!RUN_KINDS.includes(opts.kind)) throw new UsageError(`kind tidak dikenal: ${opts.kind}`);
  let root: string;
  let runId: string;
  if (opts.runDir) {
    root = path.resolve(opts.runDir);
    runId = path.basename(root);
  } else {
    runId = opts.runId ?? makeRunId(opts.kind, opts.target);
    if (!RUN_ID_RE.test(runId)) throw new UsageError("--run-id harus berformat YYYYMMDDTHHMMSSZ-<kind>-<target>");
    root = path.join(dataRoot(), runId);
  }
  assertOutsideRepo(root);
  for (const sub of SUBDIRS) fs.mkdirSync(path.join(root, sub), { recursive: true, mode: 0o700 });
  fs.chmodSync(root, 0o700);
  return { root, runId, p: (...parts) => path.join(root, ...parts) };
}
