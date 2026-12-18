-- pgTAP: private.expire_unattached_payments (0034, M-006). Di-rollback di akhir.
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'umkm-exp@example.test'),
  ('00000000-0000-0000-0000-0000000000e2', 'creator-exp@example.test');
insert into public.users (id, role, status, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'umkm', 'active', 'umkm-exp@example.test'),
  ('00000000-0000-0000-0000-0000000000e2', 'creator', 'active', 'creator-exp@example.test');
insert into public.wallets (user_id) values
  ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2');
insert into public.orders (id, umkm_id, creator_id, amount, status) values
  ('eo1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', 100000, 'pending_payment'),
  ('eo2', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', 100000, 'pending_payment'),
  ('eo3', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', 100000, 'pending_payment'),
  ('eo5', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', 100000, 'pending_payment'),
  ('eo6', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', 100000, 'pending_payment'),
  ('eo7', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e2', 100000, 'in_progress');
insert into public.campaigns (id, umkm_id, title, category, type, platforms, budget, reward_per_1000_views, claim_limit, status) values
  ('ec1', '00000000-0000-0000-0000-0000000000e1', 'Uji expiry', 'kuliner', 'ugc', array['tiktok'], 50000, 5000, 5, 'draft');

-- Semua payment dibuat "1 jam lalu" kecuali ep-fresh.
insert into public.payments
  (id, user_id, order_id, campaign_id, order_payment_key, amount, total_amount, fee_amount, purpose,
   gateway, gateway_reference, snap_token, redirect_url, status, created_at) values
  ('ep-order',    '00000000-0000-0000-0000-0000000000e1', 'eo1', null,  'order:eo1', 100000, 100000, 0,    'order',    'midtrans',   'ref-ep-order',    null,  null,        'pending', now() - interval '1 hour'),
  ('ep-campaign', '00000000-0000-0000-0000-0000000000e1', null,  'ec1', null,        50000,  51000,  1000, 'campaign', 'midtrans',   'ref-ep-campaign', null,  null,        'pending', now() - interval '1 hour'),
  ('ep-fresh',    '00000000-0000-0000-0000-0000000000e1', 'eo2', null,  'order:eo2', 100000, 100000, 0,    'order',    'midtrans',   'ref-ep-fresh',    null,  null,        'pending', now() - interval '5 minutes'),
  ('ep-token',    '00000000-0000-0000-0000-0000000000e1', 'eo3', null,  'order:eo3', 100000, 100000, 0,    'order',    'midtrans',   'ref-ep-token',    'tok', 'https://x/y', 'pending', now() - interval '1 hour'),
  ('ep-redirect', '00000000-0000-0000-0000-0000000000e1', null,  null,  null,        1000,   1000,   0,    'topup',    'midtrans',   'ref-ep-redirect', null,  'https://x/z', 'pending', now() - interval '1 hour'),
  ('ep-paid',     '00000000-0000-0000-0000-0000000000e1', 'eo7', null,  null,        100000, 100000, 0,    'order',    'midtrans',   'ref-ep-paid',     null,  null,        'paid',    now() - interval '1 hour'),
  ('ep-manual',   '00000000-0000-0000-0000-0000000000e1', 'eo5', null,  'order:eo5', 100000, 100000, 0,    'order',    'manual-dev', 'ref-ep-manual',   null,  null,        'pending', now() - interval '1 hour'),
  ('ep-race',     '00000000-0000-0000-0000-0000000000e1', 'eo6', null,  'order:eo6', 100000, 100000, 0,    'order',    'midtrans',   'ref-ep-race',     null,  null,        'pending', now() - interval '1 hour');

-- ── Hak akses & cron ───────────────────────────────────────────────────────
select ok(not has_function_privilege('anon', 'private.expire_unattached_payments()', 'execute')
      and not has_function_privilege('authenticated', 'private.expire_unattached_payments()', 'execute'),
  'anon/authenticated tidak bisa execute');
select ok(has_function_privilege('service_role', 'private.expire_unattached_payments()', 'execute'), 'service_role bisa execute');
select is((select count(*)::int from cron.job where jobname = 'expire-unattached-payments' and schedule = '*/10 * * * *'),
  1, 'job pg_cron expire-unattached-payments */10 terdaftar');
select is((select count(*)::int from cron.job where jobname in
  ('auto-approve-orders', 'expire-stale-claims', 'fee-rate-flip', 'reconcile-release-escrow', 'expire-unattached-payments')),
  5, 'lima job cron');

-- Rekam kondisi uang sebelum job.
create temp table before_money as
  select (select count(*) from public.transactions) as tx,
         (select coalesce(sum(balance), 0) from public.wallets) as bal,
         (select count(*) from public.escrows) as esc;

-- Menangkap hasil di temp table supaya job hanya dijalankan sekali per pernyataan.
-- ep-race dibayar dulu oleh webhook (apply_payment_paid) SEBELUM job: tidak boleh ditimpa.
select is(public.apply_payment_paid('ep-race', 'ref-ep-race', 100000) ->> 'status', 'paid', 'webhook settlement menang lebih dulu');

create temp table run1 as select private.expire_unattached_payments() as j;
select is((select (j ->> 'expired')::int from run1), 2, 'job pertama: 2 payment expired (order + campaign)');

select is((select status from public.payments where id = 'ep-order'), 'expired', 'payment order tanpa token lama → expired');
select is((select order_payment_key from public.payments where id = 'ep-order'), null, 'order_payment_key dilepas');
select is((select status from public.payments where id = 'ep-campaign'), 'expired', 'payment campaign tanpa token lama → expired');
select is((select status from public.payments where id = 'ep-fresh'), 'pending', 'payment baru (< 15 menit) tetap pending');
select is((select status from public.payments where id = 'ep-token'), 'pending', 'payment dengan snap_token tetap pending');
select is((select status from public.payments where id = 'ep-redirect'), 'pending', 'payment dengan redirect_url tetap pending');
select is((select status from public.payments where id = 'ep-paid'), 'paid', 'payment paid tidak disentuh');
select is((select status from public.payments where id = 'ep-manual'), 'pending', 'gateway non-midtrans tidak disentuh');
select is((select status from public.payments where id = 'ep-race'), 'paid', 'payment yang sudah dibayar webhook tidak ditimpa expiry');

-- ── Idempoten ──────────────────────────────────────────────────────────────
select is((private.expire_unattached_payments() ->> 'expired')::int, 0, 'job kedua: tidak ada yang berubah');
select is((select status from public.payments where id = 'ep-order'), 'expired', 'status expired stabil');

-- ── Tidak menyentuh uang / order / campaign ────────────────────────────────
-- (apply_payment_paid pada ep-race menambah 1 ledger + 1 escrow; selisih itu saja)
select is((select count(*) from public.transactions) - (select tx from before_money), 1::bigint,
  'ledger bertambah hanya dari webhook ep-race, bukan dari job');
select is((select coalesce(sum(balance), 0) from public.wallets) - (select bal from before_money), 0::numeric,
  'saldo wallet tidak berubah (tanpa UPDATE saldo langsung)');
select is((select count(*) from public.escrows) - (select esc from before_money), 1::bigint,
  'escrow bertambah hanya dari webhook ep-race');
select is((select status from public.orders where id = 'eo1'), 'pending_payment', 'order tetap pending_payment');
select is((select status from public.campaigns where id = 'ec1'), 'draft', 'campaign tetap draft');
select is((select count(*)::int from public.finance_reconciliation where diff <> 0), 0, 'rekonsiliasi diff 0');

-- ── Webhook terlambat setelah expiry: ditolak aman (webhook mencatat late_settlement + alert) ──
select throws_ok($$select public.apply_payment_paid('ep-order', 'ref-ep-order', 100000)$$, 'P0001', null,
  'settlement terlambat pada payment expired ditolak not_pending');
select is((select status from public.payments where id = 'ep-order'), 'expired', 'payment tetap expired');
select is((select count(*) from public.transactions) - (select tx from before_money), 1::bigint,
  'settlement terlambat tidak memindah uang');
select is((public.record_payment_event('ref-ep-order', 'late_settlement', 'settlement', '200', 100000)) ->> 'recorded',
  'true', 'late_settlement tercatat (jalur alert webhook tetap bekerja)');

-- ── Order bisa dibayar ulang setelah expiry ────────────────────────────────
create temp table retry as select public.create_payment('00000000-0000-0000-0000-0000000000e1', 'order', 100000, 'eo1') as j;
select is((select (j ->> 'reused')::boolean from retry), false, 'retry setelah expiry membuat payment baru, bukan payment_preparing');
select is((select count(*)::int from public.payments where order_id = 'eo1'), 2, 'order eo1 punya payment lama (expired) dan baru (pending)');

select * from finish();
rollback;
