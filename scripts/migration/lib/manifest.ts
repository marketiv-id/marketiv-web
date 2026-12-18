import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { RunDir } from "./run-dir.ts";
import type { RunKind, RunManifest, StepName, StepState } from "./types.ts";

export async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

export function writeJsonAtomic(file: string, data: unknown): void {
  const part = `${file}.part`;
  fs.writeFileSync(part, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(part, file);
  fs.chmodSync(file, 0o600);
}

export function readJson<T>(file: string): T | null {
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as T) : null;
}

export function loadRun(run: RunDir, init: { kind: RunKind; target: string }): RunManifest {
  const file = run.p("run.json");
  return (
    readJson<RunManifest>(file) ?? {
      runId: run.runId,
      kind: init.kind,
      target: init.target,
      createdAt: new Date().toISOString(),
      steps: {},
    }
  );
}

/** Perbarui state satu langkah di run.json (atomik) dan di state/<step>.json. */
export function updateStep(run: RunDir, init: { kind: RunKind; target: string }, step: StepName, patch: Partial<StepState>): StepState {
  const manifest = loadRun(run, init);
  const next: StepState = { status: "pending", ...(manifest.steps[step] ?? {}), ...patch };
  manifest.steps[step] = next;
  writeJsonAtomic(run.p("run.json"), manifest);
  writeJsonAtomic(path.join(run.root, "state", `${step}.json`), next);
  return next;
}
