-- pgTAP: admin_refund_escrow + admin_stuck_escrow_queue (0031). Semua di-rollback.
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000ae0a1', 'are-umkm@example.test'),
  ('00000000-0000-0000-0000-0000000ae0c1', 'are-creator@example.test'),
  ('00000000-0000-0000-0000-0000000ae0d1', 'are-admin@example.test');
insert into public.users (id, role, status, email) values
  ('00000000-0000-0000-0000-0000000ae0a1', 'umkm', 'active', 'are-umkm@example.test'),
  ('00000000-0000-0000-0000-0000000ae0c1', 'creator', 'active', 'are-creator@example.test'),
  ('00000000-0000-0000-0000-0000000ae0d1', 'admin', 'active', 'are-admin@example.test');
insert into public.wallets (user_id) values
  ('00000000-0000-0000-0000-0000000ae0a1'), ('00000000-0000-0000-0000-0000000ae0c1');

-- ro1: deliverable terbaru invalid (kandidat refund).
-- ro2: v1 invalid tapi v2 belum divalidasi (bukan kandidat).
-- ro3: deliverable terbaru valid (bukan kandidat).
insert into public.orders (id, umkm_id, creator_id, amount, status) values
  ('ro1', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 70000, 'in_progress'),
  ('ro2', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 50000, 'in_progress'),
  ('ro3', '00000000-0000-0000-0000-0000000ae0a1', '00000000-0000-0000-0000-0000000ae0c1', 30000, 'in_progress');
insert into public.escrows (id, order_id, amount, status, fee_rate) values
  ('re1', 'ro1', 70000, 'held', 0.02), ('re2', 'ro2', 50000, 'held', 0.02), ('re3', 'ro3', 30000, 'held', 0.02);
insert into public.deliverables (id, order_id, source, file_url, version, status) values
  ('rd1', 'ro1', 'external_url', 'https://v/1', 1, 'approved'),
  ('rd2a', 'ro2', 'external_url', 'https://v/2a', 1, 'approved'),
  ('rd2b', 'ro2', 'external_url', 'https://v/2b', 2, 'submitted'),
  ('rd3', 'ro3', 'external_url', 'https://v/3', 1, 'approved');
insert into public.ratecard_deliverable_validations
  (deliverable_id, order_id, deliverable_version, source_snapshot, evidence_url_snapshot, status, reviewed_by, review_notes) values
  ('rd1', 'ro1', 1, 'external_url', 'https://v/1', 'invalid', '00000000-0000-0000-0000-0000000ae0d1', 'link mati'),
  ('rd2a', 'ro2', 1, 'external_url', 'https://v/2a', 'invalid', '00000000-0000-0000-0000-0000000ae0d1', 'salah'),
  ('rd3', 'ro3', 1, 'external_url', 'https://v/3', 'valid', '00000000-0000-0000-0000-0000000ae0d1', null);

select ok(
  not has_function_privilege('authenticated', 'public.admin_refund_escrow(uuid, text, text)', 'execute')
  and has_function_privilege('service_role', 'public.admin_refund_escrow(uuid, text, text)', 'execute'),
  'admin_refund_escrow hanya service_role'
);
select is(
  (select jsonb_agg(x->>'orderId') from jsonb_array_elements(public.admin_stuck_escrow_queue()) x),
  '["ro1"]'::jsonb,
  'antrean hanya order dengan deliverable terbaru invalid'
);

select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0a1', 'ro1', 'x')$$,
  '42501', 'Akses Admin ditolak.', 'non-admin ditolak');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ro1', '  ')$$,
  '22023', 'Alasan refund wajib diisi.', 'alasan wajib');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ro2', 'x')$$,
  'P0001', null, 'deliverable terbaru belum invalid → ditolak');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ro3', 'x')$$,
  'P0001', null, 'deliverable terbaru valid → ditolak');
select throws_ok($$select public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'nope', 'x')$$,
  'P0002', null, 'order tidak ada → 404');

select is(public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ro1', 'Deliverable tidak sesuai brief') ->> 'status',
  'refunded', 'refund berhasil');
select is((select balance from public.wallets where user_id = '00000000-0000-0000-0000-0000000ae0a1'), 70000::bigint, 'UMKM dikredit utuh');
select is((select status from public.escrows where id = 're1') || '/' || (select status from public.orders where id = 'ro1'),
  'refunded/cancelled', 'escrow refunded + order cancelled');
select is((select payload->>'reason' from public.admin_actions where action = 'escrow_refund' and target_id = 'ro1'),
  'Deliverable tidak sesuai brief', 'audit admin tercatat dengan alasan');
select is((select count(*)::int from public.notifications where user_id = '00000000-0000-0000-0000-0000000ae0c1' and type = 'refund'),
  1, 'kreator diberi notifikasi');
select is(public.admin_refund_escrow('00000000-0000-0000-0000-0000000ae0d1', 'ro1', 'lagi') ->> 'status',
  'already_refunded', 'panggilan ulang no-op, tidak kredit dua kali');
select is((select count(*)::int from public.finance_reconciliation where diff <> 0), 0, 'rekonsiliasi 0 selisih');
select * from finish();
rollback;
