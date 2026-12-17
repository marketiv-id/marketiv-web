import { UsageError } from "./exit.ts";

/** Ambil env wajib. Pesan error hanya menyebut NAMA variabel, tidak pernah nilainya. */
export function requireEnv(...names: string[]): Record<string, string> {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length > 0) throw new UsageError(`Env wajib belum diset: ${missing.join(", ")}`);
  return Object.fromEntries(names.map((n) => [n, process.env[n] as string]));
}

export function optionalEnv(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === "" ? undefined : v;
}
