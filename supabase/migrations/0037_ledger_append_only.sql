-- 0037: ledger dan log anomali append-only untuk jalur aplikasi.
--
-- Temuan uji E2E sandbox (M-002): `service_role` (kunci server aplikasi) bisa DELETE baris
-- `transactions` (ledger) — tidak ada revoke/trigger. Semua penulisan ledger/log sah lewat
-- fungsi SECURITY DEFINER (post_ledger, mark/withdrawal RPC, record_payment_event,
-- log_admin_action; dijalankan sebagai owner), jadi service_role cukup SELECT.
-- Migrasi data dan operator memakai koneksi Postgres langsung (owner), tidak terpengaruh.
-- Trigger tambahan menolak perubahan kolom inti ledger (nominal/tipe/pemilik/referensi);
-- hanya `status` (dan updated_at) yang boleh berubah.

revoke insert, update, delete, truncate on public.transactions from service_role;
revoke insert, update, delete, truncate on public.payment_events from service_role;
revoke insert, update, delete, truncate on public.admin_actions from service_role;

create or replace function private.transactions_guard_core()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.id is distinct from old.id
     or new.user_id is distinct from old.user_id
     or new.amount is distinct from old.amount
     or new.type is distinct from old.type
     or new.reference_id is distinct from old.reference_id
     or new.reference_type is distinct from old.reference_type
     or new.created_at is distinct from old.created_at then
    raise exception 'Ledger transactions append-only: hanya status yang boleh berubah.'
      using errcode = 'P0001', hint = 'ledger_immutable';
  end if;
  return new;
end;
$$;

revoke all on function private.transactions_guard_core() from public, anon, authenticated;

drop trigger if exists transactions_guard_core on public.transactions;
create trigger transactions_guard_core
  before update on public.transactions
  for each row execute function private.transactions_guard_core();
