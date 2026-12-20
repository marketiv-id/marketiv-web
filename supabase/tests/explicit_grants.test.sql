-- pgTAP: hak akses eksplisit (0033) — tidak bergantung pada default privilege platform.
begin;
create extension if not exists pgtap with schema extensions;

select plan(8);

select is(
  (select count(*)::int from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and c.relname not in ('transactions', 'payment_events', 'admin_actions')
      and not has_table_privilege('service_role', c.oid, 'select,insert,update,delete')),
  0,
  'service_role punya SELECT/INSERT/UPDATE/DELETE di semua tabel public (kecuali ledger/log append-only, 0037)'
);
select ok(has_function_privilege('service_role', 'public.set_updated_at()', 'execute'), 'service_role EXECUTE set_updated_at()');
select ok(has_sequence_privilege('service_role', 'public.migration_rejects_id_seq', 'usage'), 'service_role USAGE sequence migration_rejects_id_seq');

select is(
  (select count(*)::int from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and has_table_privilege('anon', c.oid, 'select')),
  9,
  'anon hanya SELECT di 9 tabel katalog publik'
);
select ok(
  not has_table_privilege('anon', 'public.users', 'select') and not has_table_privilege('anon', 'public.wallets', 'select'),
  'anon tanpa SELECT di users/wallets'
);
select ok(has_table_privilege('authenticated', 'public.users', 'select'), 'authenticated SELECT users (dibatasi RLS)');
select is(
  (select count(*)::int from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and has_table_privilege('authenticated', c.oid, 'insert,update,delete')),
  0,
  'authenticated tanpa INSERT/UPDATE/DELETE langsung di tabel public'
);
select ok(not has_table_privilege('authenticated', 'public.migration_rejects', 'select'), 'authenticated tanpa akses migration_rejects');

select * from finish();
rollback;
