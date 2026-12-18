-- pgTAP: public.migration_rejects (0032, Fase 9) — server-only, idempoten, tanpa akses role API.
begin;
create extension if not exists pgtap with schema extensions;

select plan(8);

select has_table('public', 'migration_rejects', 'tabel migration_rejects ada');
select ok((select relrowsecurity from pg_class where oid = 'public.migration_rejects'::regclass), 'RLS aktif');
select is(
  (select count(*)::int from pg_policies where schemaname = 'public' and tablename = 'migration_rejects' and permissive = 'PERMISSIVE'),
  0,
  'tidak ada policy permissive'
);
select ok(not has_table_privilege('anon', 'public.migration_rejects', 'select'), 'anon tanpa SELECT');
select ok(not has_table_privilege('authenticated', 'public.migration_rejects', 'select,insert,update,delete'), 'authenticated tanpa akses');

insert into public.migration_rejects (run_id, source_table, source_id, reason, detail)
values ('r1', 'users', 'u1', 'user_tidak_dikenal', '{"field":"user_id"}');

select throws_ok(
  $$insert into public.migration_rejects (run_id, source_table, source_id, reason) values ('r1', 'users', 'u1', 'user_tidak_dikenal')$$,
  '23505', null, 'unique (run_id, source_table, source_id, reason) menolak duplikat'
);
select lives_ok(
  $$insert into public.migration_rejects (run_id, source_table, source_id, reason) values ('r1', 'users', 'u1', 'alasan_lain')$$,
  'alasan berbeda untuk baris yang sama boleh'
);
select throws_ok(
  $$insert into public.migration_rejects (run_id, source_table, source_id, reason) values (repeat('x', 101), 't', 'i', 'r')$$,
  '23514', null, 'CHECK panjang run_id'
);

select * from finish();
rollback;
