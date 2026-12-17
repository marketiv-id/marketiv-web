export type Row = Record<string, unknown>;

export type RunKind = "rehearsal1" | "rehearsal2" | "synthetic" | "cutover" | "test";
export const RUN_KINDS: readonly RunKind[] = ["rehearsal1", "rehearsal2", "synthetic", "cutover", "test"];

export type StepName =
  | "export"
  | "export-storage"
  | "import-users"
  | "transform-load"
  | "copy-storage"
  | "reconcile"
  | "reset-target";

export type StepStatus = "pending" | "running" | "done" | "failed";

export interface StepState {
  status: StepStatus;
  startedAt?: string;
  finishedAt?: string;
  ms?: number;
  exitCode?: number;
  counts?: Record<string, number>;
  /** sha256 artefak penting (path relatif run-dir → hash). */
  checksums?: Record<string, string>;
}

export interface RunManifest {
  runId: string;
  kind: RunKind;
  target: string;
  createdAt: string;
  steps: Partial<Record<StepName, StepState>>;
}

export interface RejectRecord {
  sourceTable: string;
  sourceId: string;
  reason: string;
  /** Hanya ID/nama constraint/alasan. DILARANG isi baris (PII). */
  detail?: Record<string, string | number | boolean | null>;
}
