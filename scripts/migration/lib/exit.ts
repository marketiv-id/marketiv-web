/** Exit code kontrak skrip migrasi + error bertipe yang dipetakan ke exit code itu. */
export const EXIT = {
  OK: 0,
  /** Selesai, tapi ada reject/selisih (reconcile 1 = NO-GO). */
  REJECTS: 1,
  USAGE: 2,
  GUARD: 3,
  /** Error jaringan/auth: aman diulang. */
  NETWORK: 4,
  PREREQ: 5,
  INTERRUPTED: 130,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class MigrationError extends Error {
  readonly exitCode: ExitCode;
  constructor(message: string, exitCode: ExitCode) {
    super(message);
    this.name = new.target.name;
    this.exitCode = exitCode;
  }
}
export class UsageError extends MigrationError {
  constructor(message: string) {
    super(message, EXIT.USAGE);
  }
}
export class GuardError extends MigrationError {
  constructor(message: string) {
    super(message, EXIT.GUARD);
  }
}
export class NetworkError extends MigrationError {
  constructor(message: string) {
    super(message, EXIT.NETWORK);
  }
}
export class PrereqError extends MigrationError {
  constructor(message: string) {
    super(message, EXIT.PREREQ);
  }
}

/**
 * Bungkus `main` skrip: tangkap error bertipe → exit code kontrak, SIGINT → 130.
 * `main` mengembalikan exit code (0 atau 1) atau melempar MigrationError.
 * Pesan error tidak boleh memuat nilai rahasia (hanya nama env).
 */
export async function runMain(main: () => Promise<ExitCode | void>): Promise<void> {
  process.once("SIGINT", () => process.exit(EXIT.INTERRUPTED));
  try {
    process.exitCode = (await main()) ?? EXIT.OK;
  } catch (err) {
    if (err instanceof MigrationError) {
      console.error(`[${err.name}] ${err.message}`);
      process.exitCode = err.exitCode;
    } else {
      console.error(`[error] ${(err as Error).message ?? String(err)}`);
      process.exitCode = EXIT.NETWORK;
    }
  }
}
