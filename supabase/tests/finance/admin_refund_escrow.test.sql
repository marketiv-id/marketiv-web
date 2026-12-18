-- pgTAP: admin_refund_escrow + admin_stuck_escrow_queue (0031, kartu M-007).
-- Aturan: hanya Admin aktif; hanya escrow held dengan validasi deliverable
-- TERBARU = invalid; alasan wajib; refund penuh + notifikasi + audit atomik.
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000ae0a1', 'umkm-ar@example.test'),
  ('00000000-0000-0000-0000-0000000ae0c1', 'creator-ar@example.test'),
  ('00000000-0000-0000-0000-0000000ae0d1', 'admin-ar@example.test'),
  ('00000000-0000-0000-0000-0000000ae0d2', 'admin-susp-ar@example.test');
insert into public.users (id, role, status, email) values
  ('00000000-0000-0000-0000-0000000ae0a1', 'umkm', 'active', 'umkm-ar@example.test'),
  ('00000000-0000-0000-0000-0000000ae0c1', 'creator', 'active', 'creator-ar@example.test'),
  ('00000000-0000-0000-0000-0000000ae0d1', 'admin', 'active', 'admin-ar@example.test'),
  ('00000000-0000-0000-0000-0000000ae0d2', 'admin', 'suspended', 'admin-susp-ar@example.test');
insert into public.wallets (user_id) values
  ('00000000-0000-0000-0000-0000000ae0a1'), ('00000000-0000-0000-0000-0000000ae0c1');

insert into public.orders (id, umkm_id, creator_id, amount, status) values
  ('ar-o1', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 80000, 'in_progress'),
  ('ar-o2', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 70000, 'in_progress'),
  ('ar-o3', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 60000, 'completed'),
  ('ar-o4', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 50000, 'in_progress'),
  ('ar-o5', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 40000, 'in_progress'),
  ('ar-o6', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 30000, 'in_progress');
insert into public.escrows (id, order_id, amount, status, fee_rate) values
  ('ar-e1', 'ar-o1', 80000, 'held', 0.02),
  ('ar-e2', 'ar-o2', 70000, 'held', 0.02),
  ('ar-e3', 'ar-o3', 60000, 'released', 0.02),
  ('ar-e4', 'ar-o4', 50000, 'held', 0.02),
  ('ar-e5', 'ar-o5', 40000, 'held', 0.02),
  ('ar-e6', 'ar-o6', 30000, 'held', 0.02);

-- o1: deliverable terbaru (v1, sudah approved UMKM) divalidasi invalid → bisa di-refund.
-- o2: v1 invalid lalu kreator kirim v2 (belum divalidasi) → terbaru bukan invalid.
-- o4: terbaru valid. o5: tanpa deliverable. o6: invalid (untuk uji rollback).
insert into public.deliverables (id, order_id, source, file_url, version, status) values
  ('ar-d1', 'ar-o1', 'external_url', 'https://x.test/ar1', 1, 'approved'),
  ('ar-d2a', 'ar-o2', 'external_url', 'https://x.test/ar2a', 1, 'approved'),
  ('ar-d2b', 'ar-o2', 'external_url', 'https://x.test/ar2b', 2, 'submitted'),
  ('ar-d4', 'ar-o4', 'external_url', 'https://x.test/ar4', 1, 'approved'),
  ('ar-d6', 'ar-o6', 'external_url', 'https://x.test/ar6', 1, 'approved');
insert into public.ratecard_deliverable_validations
  (deliverable_id, order_id, deliverable_version, source_snapshot, evidence_url_snapshot, status, reviewed_by, review_notes) values
  ('ar-d1', 'ar-o1', 1, 'external_url', 'https://x.test/ar1', 'invalid', '00000000-0000-0000-0000-0000000ae0d1', 'Video tidak sesuai'),
  ('ar-d2a', 'ar-o2', 1, 'external_url', 'https://x.test/ar2a', 'invalid', '00000000-0000-0000-0000-0000000ae0d1', 'Versi lama'),
  ('ar-d4', 'ar-o4', 1, 'external_url', 'https://x.test/ar4', 'valid', '00000000-0000-0000-0000-0000000ae0d1', null),
  ('ar-d6', 'ar-o6', 1, 'external_url', 'https://x.test/ar6', 'invalid', '00000000-0000-0000-0000-0000000ae0d1', 'rollback-test');

-- Ambil PG_EXCEPTION_HINT dari pernyataan yang gagal ('no error' bila tidak gagal).
create function pg_temp.hint_of(q text) returns text language plpgsql as $$
declare h text;
begin
  execute q;
  return 'no error';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(h, 'no hint');
end;
$$;

-- 1-5. Validasi input + akses.
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o1', '   ')$$,
  '22023', 'Alasan refund wajib diisi.', 'alasan kosong ditolak');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', null, 'x')$$,
  '22023', 'Order wajib diisi.', 'order kosong ditolak');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0c1', 'ar-o1', 'x')$$,
  '42501', 'Akses Admin ditolak.', 'non-admin ditolak');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d2', 'ar-o1', 'x')$$,
  '42501', 'Akses Admin ditolak.', 'admin non-aktif ditolak');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-tidak-ada', 'x')$$,
  'P0002', 'Order tidak ditemukan.', 'order tidak ada → P0002');

-- 6-9. Aturan opsi A: hanya bila deliverable TERBARU invalid dan escrow held.
select is(pg_temp.hint_of($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o2', 'x')$$),
  'latest_not_invalid', 'v1 invalid tapi v2 terbaru belum divalidasi → ditolak');
select is(pg_temp.hint_of($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o4', 'x')$$),
  'latest_not_invalid', 'terbaru valid → ditolak');
select is(pg_temp.hint_of($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o5', 'x')$$),
  'latest_not_invalid', 'tanpa deliverable → ditolak');
select is(pg_temp.hint_of($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o3', 'x')$$),
  'escrow_not_held', 'escrow released tidak bisa di-refund');

-- 10. Penolakan tidak mengubah apa pun.
select is((select balance from public.wallets where user_id = '00000000-0000-0000-0000-0000000ae0a1'), 0::bigint,
  'penolakan tidak mengkredit wallet UMKM');

-- 11-12. Antrean hanya berisi order yang memenuhi aturan.
select is((select string_agg(e ->> 'orderId', ',' order by e ->> 'orderId')
           from jsonb_array_elements(public.admin_stuck_escrow_queue()) e
           where e ->> 'orderId' like 'ar-%'), 'ar-o1,ar-o6', 'antrean: hanya held + terbaru invalid');
select is((select e ->> 'validationNotes' || '/' || (e ->> 'amount')
           from jsonb_array_elements(public.admin_stuck_escrow_queue()) e
           where e ->> 'orderId' = 'ar-o1'), 'Video tidak sesuai/80000', 'antrean membawa catatan validasi + nominal');

-- 13-18. Jalur sukses.
select is(public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o1', '  Video tidak sesuai brief  ') ->> 'status',
  'refunded', 'refund sukses');
select is((select balance from public.wallets where user_id = '00000000-0000-0000-0000-0000000ae0a1'), 80000::bigint,
  'UMKM dikredit utuh');
select is((select status from public.escrows where id = 'ar-e1') || '/' || (select status from public.orders where id = 'ar-o1'),
  'refunded/cancelled', 'escrow refunded + order cancelled');
select is((select count(*)::int from public.notifications
           where user_id = '00000000-0000-0000-0000-0000000ae0c1' and title = 'Pesanan Dibatalkan Admin'
             and message like '%Video tidak sesuai brief%'), 1, 'kreator diberi notifikasi + alasan (ter-trim)');
select is((select count(*)::int from public.notifications
           where user_id = '00000000-0000-0000-0000-0000000ae0a1' and title = 'Refund Diterima'), 1,
  'UMKM diberi notifikasi Refund Diterima');
select is((select payload ->> 'reason' from public.admin_actions where action = 'escrow_refund' and target_id = 'ar-o1'),
  'Video tidak sesuai brief', 'audit admin_actions mencatat alasan');

-- 19-21. Idempoten.
select is(public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o1', 'ulang') ->> 'status',
  'already_refunded', 'panggilan ulang no-op');
select is((select balance from public.wallets where user_id = '00000000-0000-0000-0000-0000000ae0a1'), 80000::bigint,
  'tidak kredit dua kali');
select is((select count(*)::int from public.admin_actions where action = 'escrow_refund' and target_id = 'ar-o1'), 1,
  'audit tidak ganda pada panggilan ulang');

-- 22. Setelah refund, order keluar dari antrean.
select is((select string_agg(e ->> 'orderId', ',')
           from jsonb_array_elements(public.admin_stuck_escrow_queue()) e
           where e ->> 'orderId' like 'ar-%'), 'ar-o6', 'order ter-refund keluar dari antrean');

-- 23-26. Rollback: exception setelah escrow flip → refund, notifikasi, audit, ledger semuanya batal.
create function pg_temp.boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end; $$;
create trigger boom before update on public.orders for each row when (new.status = 'cancelled') execute function pg_temp.boom();
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ar-o6', 'rollback-test')$$,
  'P0001', 'boom', 'error di tengah RPC');
select is((select status from public.escrows where id = 'ar-e6'), 'held', 'escrow tetap held');
select is((select count(*)::int from public.admin_actions where target_id = 'ar-o6')
        + (select count(*)::int from public.notifications where message like '%rollback-test%'), 0,
  'audit + notifikasi ikut rollback');
select is((select count(*)::int from public.transactions where reference_id = 'ar-e6'), 0, 'ledger ikut rollback');
drop trigger boom on public.orders;

-- 27-28. Grants: hanya service_role.
select ok(not has_function_privilege('anon', 'public.admin_refund_escrow(uuid, text, text)', 'execute')
      and not has_function_privilege('authenticated', 'public.admin_refund_escrow(uuid, text, text)', 'execute')
      and has_function_privilege('service_role', 'public.admin_refund_escrow(uuid, text, text)', 'execute'),
  'admin_refund_escrow hanya service_role');
select ok(not has_function_privilege('anon', 'public.admin_stuck_escrow_queue()', 'execute')
      and not has_function_privilege('authenticated', 'public.admin_stuck_escrow_queue()', 'execute')
      and has_function_privilege('service_role', 'public.admin_stuck_escrow_queue()', 'execute'),
  'admin_stuck_escrow_queue hanya service_role');

-- 29. Rekonsiliasi.
select is((select count(*)::int from public.finance_reconciliation
           where user_id::text like '00000000-0000-0000-0000-0000000ae0%' and diff <> 0), 0, 'rekonsiliasi 0 selisih');

select * from finish();
rollback;
