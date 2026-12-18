/**
 * Satu-satunya sumber allowlist admin migrasi (keputusan pemilik D10, audit 2026-10-25, A4).
 *
 * Hanya ID Auth Appwrite ini yang boleh mendapat `app_metadata.role = 'admin'` (import-users) DAN
 * `public.users.role = 'admin'` + `status = 'active'` (transform-load). Label `admin` / `prefs.role` /
 * `users.role` di Appwrite SENGAJA tidak dipakai (celah #1/#5: role bisa diubah sendiri).
 */
export const ADMIN_ALLOWLIST: readonly string[] = ["6a8cd8c4002ecd2aac61"];
