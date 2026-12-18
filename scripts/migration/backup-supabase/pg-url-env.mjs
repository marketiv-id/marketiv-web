#!/usr/bin/env node
/**
 * Ubah connection string Postgres (dari ENV, bukan argv) menjadi baris `export PG*=...` untuk `eval`.
 * Tujuan: URL + password tidak pernah muncul di argv proses (`ps`) maupun di log.
 *
 * Pakai:  eval "$(node pg-url-env.mjs NAMA_ENV_BERISI_URL [--require-local] [--forbid-transaction-pooler])"
 *
 *   NAMA_ENV_BERISI_URL         nama variabel env (BUKAN nilainya)
 *   --require-local             tolak bila host bukan 127.0.0.1 / localhost / ::1
 *   --forbid-transaction-pooler tolak port 6543 (pooler mode transaction tidak cocok untuk pg_dump)
 *
 * Keluaran (stdout) hanya `export`/`unset`; pesan galat ke stderr tanpa nilai URL. Exit 2 bila ditolak.
 */
const [name, ...flags] = process.argv.slice(2);
const fail = (msg) => {
  console.error(`pg-url-env: ${msg}`);
  process.exit(2);
};
if (!name || name.startsWith("--")) fail("argumen pertama harus nama variabel env");
const raw = process.env[name];
if (!raw) fail(`env ${name} kosong atau belum diset`);

let u;
try {
  u = new URL(raw);
} catch {
  fail(`env ${name} bukan URL yang valid (format: postgresql://USER:PASS@HOST:PORT/DB)`);
}
if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") fail(`env ${name}: skema harus postgresql:// atau postgres://`);

// Parameter yang bisa membelokkan tujuan koneksi (dan lolos dari guard host) ditolak.
for (const k of u.searchParams.keys()) {
  if (["host", "hostaddr", "service", "passfile", "options"].includes(k.toLowerCase())) fail(`env ${name}: parameter ?${k}= tidak diizinkan`);
}

const host = u.hostname.replace(/^\[|\]$/g, "");
if (!host) fail(`env ${name}: host kosong`);
const isLocal = ["127.0.0.1", "localhost", "::1"].includes(host);
if (flags.includes("--require-local") && !isLocal) {
  fail(`host harus 127.0.0.1/localhost/::1 (guard keamanan), dapat: ${host.length > 40 ? host.slice(0, 40) + "..." : host}`);
}
const port = u.port || "5432";
if (flags.includes("--forbid-transaction-pooler") && port === "6543") {
  fail("port 6543 = pooler mode transaction; pg_dump butuh koneksi session. Pakai pooler SESSION mode port 5432.");
}
const db = decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres";
const sslmode = u.searchParams.get("sslmode");

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`; // quoting shell aman
const out = [
  "unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGPASSFILE PGOPTIONS PGSSLROOTCERT PGSYSCONFDIR",
  `export PGHOST=${q(host)}`,
  `export PGPORT=${q(port)}`,
  `export PGUSER=${q(decodeURIComponent(u.username))}`,
  `export PGDATABASE=${q(db)}`,
  // Koneksi jauh: TLS wajib. Lokal: ikuti URL, default prefer.
  `export PGSSLMODE=${q(sslmode || (isLocal ? "prefer" : "require"))}`,
];
if (u.password) out.push(`export PGPASSWORD=${q(decodeURIComponent(u.password))}`);
else out.push("unset PGPASSWORD");
process.stdout.write(out.join("\n") + "\n");
