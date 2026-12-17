import fs from "node:fs";
import readline from "node:readline";

import type { Row } from "./types.ts";

export async function* readJsonlStream<T = Row>(file: string): AsyncGenerator<T> {
  if (!fs.existsSync(file)) return;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim()) yield JSON.parse(line) as T;
  }
}

export async function readJsonl<T = Row>(file: string): Promise<T[]> {
  const out: T[] = [];
  for await (const r of readJsonlStream<T>(file)) out.push(r);
  return out;
}

/** Tulis ke `<file>.part` lalu rename atomik; berkas 0600. Mengembalikan jumlah baris. */
export async function writeJsonlAtomic<T>(file: string, items: AsyncIterable<T> | Iterable<T>): Promise<number> {
  const part = `${file}.part`;
  const stream = fs.createWriteStream(part, { mode: 0o600 });
  let count = 0;
  for await (const item of items as AsyncIterable<T>) {
    if (!stream.write(JSON.stringify(item) + "\n")) await new Promise<void>((r) => stream.once("drain", () => r()));
    count++;
  }
  await new Promise<void>((resolve, reject) => stream.end((err?: Error | null) => (err ? reject(err) : resolve())));
  fs.renameSync(part, file);
  fs.chmodSync(file, 0o600);
  return count;
}

export function appendJsonl(file: string, item: unknown): void {
  fs.appendFileSync(file, JSON.stringify(item) + "\n", { mode: 0o600 });
}
