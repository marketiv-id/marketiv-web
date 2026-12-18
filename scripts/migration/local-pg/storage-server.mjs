// Server statis kecil untuk gladi lokal: melayani `<root>/<bucket>/<path>` di
// /storage/v1/object/public/<bucket>/<path> supaya cek (g) reconcile bisa HEAD 200 tanpa Supabase Storage.
// HANYA lokal (127.0.0.1). Pemakaian: node storage-server.mjs <root> [port=54321]
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? "");
const port = Number(process.argv[3] ?? 54321);
if (!process.argv[2]) throw new Error("argumen <root> wajib");
http
  .createServer((req, res) => {
    const m = /^\/storage\/v1\/object\/public\/(.+)$/.exec((req.url ?? "").split("?")[0]);
    const file = m ? path.resolve(root, decodeURIComponent(m[1])) : "";
    if (!m || !file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-length": fs.statSync(file).size });
    if (req.method === "HEAD") res.end();
    else fs.createReadStream(file).pipe(res);
  })
  .listen(port, "127.0.0.1");
