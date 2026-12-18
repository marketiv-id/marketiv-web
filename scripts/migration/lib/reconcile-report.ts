/**
 * Pembentuk laporan reconcile (md + json). Semua teks melewati redaksi (email/URL/token dibuang)
 * sebagai pagar terakhir; isi cek memang hanya angka/ID/nama tabel.
 */
import fs from "node:fs";

import { redact, redactDeep, show, tally, verdict } from "./reconcile-core.ts";
import type { Check } from "./reconcile-types.ts";

export interface ReportMeta {
  runId: string;
  target: string;
  backend: "pg" | "rest";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  cutover: boolean;
  failOnWarn: boolean;
  allowReject: string[];
  rejectsScope: string;
  only?: string[];
}

export interface ReportJson extends ReportMeta {
  verdict: "GO" | "NO-GO";
  exitCode: 0 | 1;
  reasons: string[];
  counts: { PASS: number; FAIL: number; WARN: number; SKIP: number; SKIP_COUNTED_AS_WARN: number };
  checks: Check[];
}

export function buildReport(meta: ReportMeta, checks: readonly Check[]): ReportJson {
  const v = verdict(checks, meta.failOnWarn);
  const t = tally(checks);
  return redactDeep({
    ...meta,
    verdict: v.go ? ("GO" as const) : ("NO-GO" as const),
    exitCode: v.exitCode,
    reasons: v.reasons,
    counts: { PASS: t.PASS, FAIL: t.FAIL, WARN: t.WARN, SKIP: t.SKIP, SKIP_COUNTED_AS_WARN: t.skipAsWarn },
    checks: checks.map((c) => ({ ...c })),
  });
}

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const BADGE: Record<Check["status"], string> = { PASS: "PASS", FAIL: "**FAIL**", WARN: "WARN", SKIP: "SKIP" };

export function buildMarkdown(r: ReportJson): string {
  const L: string[] = [];
  L.push(`# Reconcile ${r.runId}`);
  L.push("");
  L.push(`## ${r.verdict === "GO" ? "GO" : "NO-GO"}  (exit ${r.exitCode})`);
  L.push("");
  if (r.reasons.length > 0) L.push(`Alasan: ${r.reasons.join("; ")}.`, "");
  if (r.only && r.only.length > 0) L.push(`> SUBSET: hanya cek ${r.only.join(", ")} dijalankan. Verdict ini BUKAN go/no-go penuh.`, "");
  L.push(
    `PASS ${r.counts.PASS} | FAIL ${r.counts.FAIL} | WARN ${r.counts.WARN} | SKIP ${r.counts.SKIP} (dihitung WARN: ${r.counts.SKIP_COUNTED_AS_WARN})`,
    "",
    `- Target: ${r.target}; backend: ${r.backend}; mode cutover: ${r.cutover ? "ya" : "tidak"}; fail-on-warn: ${r.failOnWarn ? "ya" : "tidak"}`,
    `- Reject: lingkup ${r.rejectsScope}; diizinkan: ${r.allowReject.length > 0 ? r.allowReject.join(", ") : "-"}`,
    `- Mulai ${r.startedAt}; selesai ${r.finishedAt}; durasi ${(r.durationMs / 1000).toFixed(1)} dtk`,
    "",
    "## Tabel cek",
    "",
    "| ID | Cek | Status | Diharapkan | Aktual | ms |",
    "|---|---|---|---|---|---:|",
  );
  for (const c of r.checks) {
    L.push(`| ${c.id} | ${cell(c.title)} | ${BADGE[c.status]}${c.countsAsWarn ? " (WARN)" : ""} | ${cell(trunc(show(c.expected), 120))} | ${cell(trunc(show(c.actual), 120))} | ${c.ms ?? ""} |`);
  }
  L.push("", "## Detail", "");
  for (const c of r.checks) {
    L.push(`### ${c.id}: ${c.title} - ${c.status}${c.countsAsWarn ? " (dihitung WARN)" : ""}`, "", c.detail, "");
    const items = c.items ?? [];
    if (items.length > 0) {
      // Cek yang gagal menonjolkan baris SELISIH dulu.
      const diffs = items.filter((i) => /^(SELISIH|TAK-TERJELASKAN|PERINGATAN)/.test(i));
      const rest = items.filter((i) => !diffs.includes(i));
      for (const i of [...diffs, ...rest]) L.push(`- ${i}`);
      L.push("");
    }
  }
  L.push("## Durasi", "", "| Cek | ms |", "|---|---:|");
  for (const c of r.checks) L.push(`| ${c.id} | ${c.ms ?? 0} |`);
  L.push("", `Total: ${r.durationMs} ms`, "");
  return redact(L.join("\n"));
}

/** Tulis atomik (.part lalu rename), izin 0600. */
export function writeFileAtomic(file: string, content: string): void {
  const part = `${file}.part`;
  fs.writeFileSync(part, content, { mode: 0o600 });
  fs.renameSync(part, file);
  fs.chmodSync(file, 0o600);
}
