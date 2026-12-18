import fs from "node:fs";

import type { RunDir } from "./run-dir.ts";
import type { StepName } from "./types.ts";

export interface LogEvent {
  event: string;
  level?: "debug" | "info" | "warn" | "error";
  table?: string;
  count?: number;
  ms?: number;
  reason?: string;
  id?: string;
}

/**
 * Satu JSON per baris: {ts,level,run,step,event,table?,count?,ms?,reason?,id?}.
 * Hanya field di atas yang ditulis (allowlist), jadi email/nama/URL/hash tidak bisa ikut masuk
 * lewat objek acak. `reason` dipotong 200 karakter.
 */
export function createLogger(run: RunDir, step: StepName, echo = true) {
  const file = run.p("logs", `${step}.jsonl`);
  return (e: LogEvent): void => {
    const line = {
      ts: new Date().toISOString(),
      level: e.level ?? "info",
      run: run.runId,
      step,
      event: e.event,
      ...(e.table !== undefined && { table: e.table }),
      ...(e.count !== undefined && { count: e.count }),
      ...(e.ms !== undefined && { ms: e.ms }),
      ...(e.reason !== undefined && { reason: e.reason.slice(0, 200) }),
      ...(e.id !== undefined && { id: e.id }),
    };
    const s = JSON.stringify(line);
    fs.appendFileSync(file, s + "\n", { mode: 0o600 });
    if (echo) console.error(s);
  };
}
