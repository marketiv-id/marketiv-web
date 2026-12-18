-- pgTAP: ledger dan log anomali append-only (0037).
begin;
create extension if not exists pgtap with schema extensions;

select plan(9);

select ok(has_table_privilege('service_role', 'public.transactions', 'select'), 'service_role masih bisa SELECT transactions');
select ok(
  not has_table_privilege('service_role', 'public.transactions', 'insert,update,delete,truncate'),
  'service_role tanpa INSERT/UPDATE/DELETE/TRUNCATE transactions'
);
select ok(
  not has_table_privilege('service_role', 'public.payment_events', 'insert,update,delete,truncate')
  and not has_table_privilege('service_role', 'public.admin_actions', 'insert,update,delete,truncate'),
  'service_role tanpa tulis langsung payment_events/admin_actions'
);
select ok(has_table_privilege('service_role', 'public.payments', 'update'), 'tabel non-ledger (payments) tetap bisa diubah service_role');

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a9', 'ledger@example.test');
insert into public.users (id, role, status, email) values ('00000000-0000-0000-0000-0000000000a9', 'umkm', 'active', 'ledger@example.test');
insert into public.transactions (id, user_id, amount, type, reference_id, reference_type, status)
values ('tx-guard', '00000000-0000-0000-0000-0000000000a9', 1000, 'payment', 'ref-guard', 'payment', 'pending');

select throws_ok($$update public.transactions set amount = 1 where id = 'tx-guard'$$, 'P0001', null, 'amount ledger tidak boleh diubah');
select throws_ok($$update public.transactions set type = 'fee' where id = 'tx-guard'$$, 'P0001', null, 'type ledger tidak boleh diubah');
select throws_ok($$update public.transactions set user_id = '00000000-0000-0000-0000-0000000000a9', reference_id = 'lain' where id = 'tx-guard'$$, 'P0001', null, 'referensi ledger tidak boleh diubah');
select lives_ok($$update public.transactions set status = 'completed' where id = 'tx-guard'$$, 'status ledger boleh berubah');
select is((select status from public.transactions where id = 'tx-guard'), 'completed', 'status berubah jadi completed');

select * from finish();
rollback;
