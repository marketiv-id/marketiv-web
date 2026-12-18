-- =============================================================================
-- 0032_migration_rejects — baris yang ditolak saat migrasi data Appwrite → Supabase (Fase 9).
--
-- Baris yatim / pelanggaran unique, CHECK, FK TIDAK dibuang diam-diam: dicatat di
-- sini supaya `reconcile.ts` bisa menjelaskan selisih jumlah baris sumber vs target.
-- `detail` hanya boleh berisi ID, nama constraint, dan alasan — BUKAN isi baris
-- (hindari PII). Idempoten: unique (run_id, source_table, source_id, reason).
-- Server-only: RLS aktif, tanpa akses role API.
-- =============================================================================

create table public.migration_rejects (
  id bigint generated always as identity primary key,
  run_id text not null check (char_length(run_id) <= 100),
  source_table text not null check (char_length(source_table) <= 100),
  source_id text not null check (char_length(source_id) <= 255),
  reason text not null check (char_length(reason) <= 200),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint migration_rejects_run_source_reason_key
    unique (run_id, source_table, source_id, reason)
);

create index migration_rejects_source_table_idx on public.migration_rejects (source_table);

comment on table public.migration_rejects is
  'Baris sumber Appwrite yang ditolak saat transform-load (Fase 9). detail = ID/nama constraint/alasan saja, tanpa PII.';

alter table public.migration_rejects enable row level security;

create policy migration_rejects_deny_client on public.migration_rejects
  as restrictive for select to anon, authenticated using (false);

revoke all on table public.migration_rejects from anon, authenticated;
