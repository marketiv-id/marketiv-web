/**
 * DIPINDAH. Loader Fase 2 ini dihapus karena punya bug yang berbahaya untuk data uang:
 * upsert DO UPDATE menimpa saldo wallet dan updated_at, guard --confirm-ref tautologi, exit code hanya
 * melihat fk_violation, dan saldo wallet disalin dari kolom Appwrite (bukan dari ledger).
 * Pengganti: import-users.ts (akun Auth + legacy_user_map) lalu transform-load.ts (tabel; wallet dari ledger).
 */
console.error("[load-staging] dipindah ke import-users.ts + transform-load.ts (lihat scripts/migration/README.md)");
process.exit(2);
