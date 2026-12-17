// Uji backup-storage.mjs terhadap server Storage PALSU di 127.0.0.1 (tanpa jaringan luar, data dummy).
// Jalankan:  node --test scripts/migration/backup-supabase/backup-storage.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "backup-storage.mjs");
const KEY = "fake-service-role-key-" + crypto.randomBytes(8).toString("hex");

// Isi bucket palsu: nama objek -> Buffer. Termasuk folder bersarang, unicode, spasi, bentrok file/folder, segmen kosong dan backslash.
const content = (s) => Buffer.from(s);
const BUCKETS = {
  avatars: { public: true, file_size_limit: 52428800, objs: { "u1/foto.png": content("PNG-1"), "u2/foto kedua #1.png": content("PNG-22"), "root.txt": content("root") } },
  deliverables: {
    public: false,
    file_size_limit: null,
    objs: { "a": content("file-a"), "a/b.txt": content("bentrok-dgn-file-a"), "laporan/Çøffee 🚀.pdf": content("PDF"), "dbl//slash.txt": content("EVIL"), "back\\slash.txt": content("BS"), "1.bin": crypto.randomBytes(5000) },
  },
};
let seen = { unauthorized: 0, requests: 0 };

function makeServer({ breakSize = false, failList = false } = {}) {
  return http.createServer((req, res) => {
    seen.requests++;
    if (req.headers.authorization !== `Bearer ${KEY}`) {
      seen.unauthorized++;
      res.writeHead(401).end("{}");
      return;
    }
    const url = new URL(req.url, "http://x");
    const json = (o) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (req.method === "GET" && url.pathname === "/storage/v1/bucket") {
      return json(Object.entries(BUCKETS).map(([name, b]) => ({ id: name, name, public: b.public, file_size_limit: b.file_size_limit, allowed_mime_types: null })));
    }
    const list = url.pathname.match(/^\/storage\/v1\/object\/list\/([^/]+)$/);
    if (req.method === "POST" && list) {
      if (failList) return res.writeHead(400).end("{}");
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const { prefix, limit, offset } = JSON.parse(body);
        const b = BUCKETS[decodeURIComponent(list[1])];
        const level = new Map(); // nama di level ini -> {folder|objek}
        for (const [name, data] of Object.entries(b.objs)) {
          if (!name.startsWith(prefix)) continue;
          const rest = name.slice(prefix.length);
          const first = rest.split("/")[0];
          const isFolder = rest.includes("/");
          if (isFolder && !level.has(first + "/")) level.set(first + "/", { name: first, id: null, updated_at: null, metadata: null });
          if (!isFolder) level.set(first, { name: first, id: crypto.randomUUID(), updated_at: "2026-01-01T00:00:00Z", metadata: { size: data.length - (breakSize ? 1 : 0), mimetype: "application/octet-stream" } });
        }
        const all = [...level.values()].sort((x, y) => (x.name < y.name ? -1 : 1));
        json(all.slice(offset, offset + limit));
      });
      return;
    }
    const dl = url.pathname.match(/^\/storage\/v1\/object\/authenticated\/([^/]+)\/(.+)$/);
    if (req.method === "GET" && dl) {
      const b = BUCKETS[decodeURIComponent(dl[1])];
      const name = dl[2].split("/").map(decodeURIComponent).join("/");
      if (!b || !(name in b.objs)) return res.writeHead(404).end("{}");
      return res.writeHead(200, { "content-type": "application/octet-stream" }).end(b.objs[name]);
    }
    res.writeHead(404).end("{}");
  });
}

const run = (env, args) =>
  new Promise((resolve) => {
    execFile(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env } }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr }));
  });
const listen = (srv) => new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mkt-storage-test-"));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));

test("mengunduh semua bucket/objek, paginasi kecil, nama aneh aman, manifest benar", async () => {
  const srv = makeServer();
  const port = await listen(srv);
  const out = path.join(tmp(), "hasil");
  const r = await run({ SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: KEY }, ["--out", out, "--page-size", "2", "--concurrency", "3"]);
  srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!r.stderr.includes(KEY) && !r.stdout.includes(KEY), "key tidak boleh tercetak");
  const m = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
  assert.equal(m.objects.length, 3 + 6);
  assert.equal(m.buckets.avatars.objects, 3);
  assert.equal(m.buckets.deliverables.objects, 6);
  assert.equal(m.buckets.avatars.public, true);
  for (const [name, b] of Object.entries(BUCKETS)) {
    assert.equal(m.buckets[name].bytes, Object.values(b.objs).reduce((a, x) => a + x.length, 0), `total byte ${name}`);
  }
  for (const o of m.objects) {
    const expected = BUCKETS[o.bucket].objs[o.name];
    assert.ok(expected, `objek tak dikenal ${o.name}`);
    assert.deepEqual(fs.readFileSync(path.join(out, o.stored_as)), expected, `isi ${o.bucket}/${o.name}`);
    assert.equal(fs.statSync(path.join(out, o.stored_as)).mode & 0o777, 0o600);
  }
  // nama asli aman tersimpan apa adanya; yang bentrok/jahat masuk _unsafe
  const byName = Object.fromEntries(m.objects.map((o) => [`${o.bucket}/${o.name}`, o.stored_as]));
  assert.equal(byName["avatars/u1/foto.png"], "objects/avatars/u1/foto.png");
  assert.equal(byName["deliverables/laporan/Çøffee 🚀.pdf"], "objects/deliverables/laporan/Çøffee 🚀.pdf");
  assert.match(byName["deliverables/dbl//slash.txt"], /^_unsafe\/[0-9a-f]{64}$/);
  assert.match(byName["deliverables/back\\slash.txt"], /^_unsafe\/[0-9a-f]{64}$/);
  assert.ok(byName["deliverables/a"].startsWith("objects/") !== byName["deliverables/a/b.txt"].startsWith("objects/"), "salah satu dari a / a/b.txt harus pindah ke _unsafe");
  // tidak ada file di luar folder hasil
  const outside = path.join(path.dirname(out), "evil.txt");
  assert.equal(fs.existsSync(outside), false);
  assert.equal(walk(out).every((f) => f.startsWith(out + path.sep)), true);
  assert.equal(seen.unauthorized, 0);
});

test("ukuran unduhan tidak cocok metadata -> exit 1", async () => {
  const srv = makeServer({ breakSize: true });
  const port = await listen(srv);
  const out = path.join(tmp(), "hasil");
  const r = await run({ SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: KEY }, ["--out", out]);
  srv.close();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /tidak cocok/);
});

test("key salah (401) -> exit 1 tanpa mencetak key", async () => {
  const srv = makeServer();
  const port = await listen(srv);
  const out = path.join(tmp(), "hasil");
  const r = await run({ SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: "salah-salah" }, ["--out", out]);
  srv.close();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /HTTP 401/);
  assert.ok(!r.stderr.includes("salah-salah"));
});

test("guard: https wajib selain loopback, --out di repo ditolak, env wajib", async () => {
  let r = await run({ SUPABASE_URL: "http://example.invalid", SUPABASE_SERVICE_ROLE_KEY: KEY }, ["--out", path.join(tmp(), "x")]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /https/);
  r = await run({ SUPABASE_URL: "http://127.0.0.1:1", SUPABASE_SERVICE_ROLE_KEY: KEY }, ["--out", path.join(here, "tidak-boleh-ada")]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /luar repo/);
  assert.equal(fs.existsSync(path.join(here, "tidak-boleh-ada")), false);
  r = await run({ SUPABASE_URL: "http://127.0.0.1:1" }, ["--out", path.join(tmp(), "x")]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /SERVICE_ROLE_KEY/);
});
