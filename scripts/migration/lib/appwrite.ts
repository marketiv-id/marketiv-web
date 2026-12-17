import { Client, Query, Storage, TablesDB, Users } from "node-appwrite";
import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";

import { requireEnv } from "./env.ts";
import { assertAppwriteEndpoint, assertAppwriteProject } from "./guard.ts";

export { Query };

export interface AppwriteCtx {
  endpoint: string;
  projectId: string;
  databaseId: string;
  tablesDb: TablesDB;
  users: Users;
  storage: Storage;
  /** Kunci API untuk unduhan blob (fetch langsung); jangan dicetak. */
  apiKey: string;
}

/** Klien Appwrite READ-ONLY (skrip hanya memanggil GET). Project dikunci lewat guard. */
export function createAppwrite(kind: "prod" | "staging"): AppwriteCtx {
  const p = kind === "staging" ? "APPWRITE_STAGING_" : "APPWRITE_";
  const env = requireEnv(`${p}ENDPOINT`, `${p}PROJECT_ID`, `${p}API_KEY`);
  const endpoint = env[`${p}ENDPOINT`].replace(/\/+$/, "");
  const projectId = env[`${p}PROJECT_ID`];
  const apiKey = env[`${p}API_KEY`];
  assertAppwriteProject(projectId, kind);
  assertAppwriteEndpoint(endpoint);
  const databaseId = (kind === "staging" ? process.env.APPWRITE_STAGING_DATABASE_ID : undefined) ?? requireEnv("APPWRITE_DATABASE_ID").APPWRITE_DATABASE_ID;
  if (process.env.HTTPS_PROXY || process.env.https_proxy) setGlobalDispatcher(new EnvHttpProxyAgent());
  const client = new Client().setEndpoint(endpoint).setProject(projectId).setKey(apiKey);
  return { endpoint, projectId, databaseId, tablesDb: new TablesDB(client), users: new Users(client), storage: new Storage(client), apiKey };
}

export async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 5, baseMs = 1000): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: number }).code ?? 0;
      const retryable = code === 0 || code === 429 || code >= 500;
      if (!retryable || attempt + 1 >= maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, baseMs * 2 ** attempt));
    }
  }
}

/** Paginasi cursor: berhenti saat halaman < pageSize. */
export async function* paginate<T extends { $id: string }>(
  fetchPage: (queries: string[]) => Promise<T[]>,
  pageSize = 100,
): AsyncGenerator<T> {
  let cursor: string | null = null;
  for (;;) {
    const queries = [Query.limit(pageSize), Query.orderAsc("$id")];
    if (cursor) queries.push(Query.cursorAfter(cursor));
    const page = await withRetry(() => fetchPage(queries));
    for (const item of page) yield item;
    if (page.length < pageSize) return;
    cursor = page[page.length - 1].$id;
  }
}
