/**
 * Buat fixture SINTETIS berbentuk hasil export (tabel + akun Auth + storage) di layout run-dir.
 * Tanpa data asli: email @example.test, hash Argon2id dari password uji (FIXTURE_TEST_PASSWORD, bukan password asli).
 * Tidak menyentuh jaringan.
 *
 *   node make-fixture.ts --out <run-dir>                         fixture bersih (reject 0, ledger konsisten non-nol)
 *   node make-fixture.ts --out <run-dir> --anomalies             + baris rusak; expected.json memuat reject yang diharapkan
 *   node make-fixture.ts --out <run-dir> --synthetic-ledger      + dataset ber-ledger non-nol skala (gladi D9)
 *   node make-fixture.ts --out <run-dir> --synthetic-ledger --scale 5   (scale × 10 pasang UMKM/kreator)
 *
 * <run-dir> HARUS di luar repo (lib/run-dir.ts: data berisi hash walau sintetis). Isi:
 *   export/manifest.json, export/tables/<tableId>.jsonl, export/auth/users.jsonl,
 *   storage/<bucket>/_files.jsonl, storage/<bucket>/blobs/<fileId>, expected.json
 *
 * Mode bersih HARUS termuat 100% oleh transform-load (reject 0). Mode --anomalies HARUS menghasilkan
 * reject persis seperti expected.json (diperiksa otomatis di uji).
 */
import { parseArgs } from "node:util";

import { EXIT, runMain, UsageError } from "./lib/exit.ts";
import { openRunDir } from "./lib/run-dir.ts";
import { buildFixture, writeFixture } from "./lib/transform-fixture.ts";

await runMain(async () => {
  let values;
  try {
    ({ values } = parseArgs({
      strict: true,
      options: {
        out: { type: "string" },
        "run-dir": { type: "string" },
        anomalies: { type: "boolean", default: false },
        "synthetic-ledger": { type: "boolean", default: false },
        scale: { type: "string", default: "1" },
      },
    }));
  } catch (err) {
    throw new UsageError((err as Error).message);
  }
  const out = values.out ?? values["run-dir"];
  if (!out) throw new UsageError("--out <run-dir> wajib");
  const scale = Number(values.scale);
  if (!Number.isInteger(scale) || scale < 1 || scale > 100) throw new UsageError("--scale harus bilangan bulat 1..100");

  const run = openRunDir({ runDir: out, kind: "synthetic", target: "local" });
  const data = buildFixture({ anomalies: values.anomalies, syntheticLedger: values["synthetic-ledger"], scale });
  const summary = writeFixture(run.root, data);
  console.log(
    JSON.stringify({ runDir: run.root, ...summary, anomalies: values.anomalies, syntheticLedger: values["synthetic-ledger"], expectedRejects: data.expected.rejects.length }),
  );
  return EXIT.OK;
});
