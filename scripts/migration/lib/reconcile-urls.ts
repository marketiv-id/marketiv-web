/**
 * HEAD massal untuk cek URL. Konkurensi kecil, timeout, retry terbatas untuk error jaringan/5xx.
 * URL TIDAK PERNAH dicetak/di-log/dimasukkan ke error: hasil hanya status kode atau nama error.
 */
import type { HeadResult } from "./reconcile-types.ts";

export interface HeadOptions {
  fetch?: typeof fetch;
  concurrency?: number;
  timeoutMs?: number;
  /** Percobaan ulang tambahan (error jaringan/timeout/5xx). */
  retries?: number;
}

function errName(err: unknown): string {
  const e = err as { name?: unknown; cause?: { code?: unknown }; code?: unknown };
  const code = e?.cause?.code ?? e?.code;
  if (typeof code === "string") return code;
  return typeof e?.name === "string" ? e.name : "Error";
}

async function headOne(url: string, o: Required<Omit<HeadOptions, "fetch">> & { fetch: typeof fetch }): Promise<HeadResult> {
  let last: HeadResult = { status: null, error: "unknown" };
  for (let attempt = 0; attempt <= o.retries; attempt++) {
    try {
      let res = await o.fetch(url, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(o.timeoutMs) });
      if (res.status === 405 || res.status === 501) {
        // Server tak mendukung HEAD: GET rentang 1 byte, lalu buang isinya.
        res = await o.fetch(url, { method: "GET", headers: { range: "bytes=0-0" }, redirect: "manual", signal: AbortSignal.timeout(o.timeoutMs) });
        await res.body?.cancel().catch(() => undefined);
      }
      last = { status: res.status };
      if (res.status < 500) return last;
    } catch (err) {
      last = { status: null, error: errName(err) };
    }
  }
  return last;
}

/** HEAD semua URL unik. Kunci hasil = URL (hanya dipakai di memori). */
export async function headAll(urls: readonly string[], opts: HeadOptions = {}): Promise<Map<string, HeadResult>> {
  const o = {
    fetch: opts.fetch ?? fetch,
    concurrency: Math.max(1, opts.concurrency ?? 4),
    timeoutMs: opts.timeoutMs ?? 10_000,
    retries: opts.retries ?? 1,
  };
  const unique = [...new Set(urls)];
  const out = new Map<string, HeadResult>();
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= unique.length) return;
      out.set(unique[i], await headOne(unique[i], o));
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency, unique.length) }, worker));
  return out;
}

export const isOk = (r: HeadResult | undefined): boolean => r !== undefined && r.status !== null && r.status >= 200 && r.status < 300;
export const describeHead = (r: HeadResult | undefined): string => (r === undefined ? "tanpa-hasil" : r.status !== null ? String(r.status) : `err:${r.error ?? "?"}`);
