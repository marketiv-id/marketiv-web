-- =============================================================================
-- 0034_expire_unattached_payments — M-006: job expiry payment pending yang
-- Snap-nya gagal.
--
-- Latar: `POST /api/payments` membuat baris payment `pending`, lalu memanggil
-- Snap, lalu `attach_payment_gateway` (snap_token + redirect_url). Bila Snap
-- gagal pada payment ORDER, baris dibiarkan `pending` (Snap mungkin sudah
-- terbuat walau respons hilang); retry lalu mendapat `payment_preparing`
-- (409) tanpa batas waktu dan `order_payment_key` mengunci order selamanya.
--
-- private.expire_unattached_payments(): payment Midtrans `pending` yang TIDAK
-- punya snap_token maupun redirect_url dan sudah berumur > 15 menit (jauh di
-- atas durasi satu request Snap) diubah ke `expired`, `order_payment_key`
-- dilepas (UMKM bisa membayar ulang; order tetap pending_payment, campaign
-- tetap draft).
--
-- Keamanan uang:
--   * Hanya mengubah payments.status/order_payment_key; tidak menyentuh escrow,
--     wallet, ledger, order, atau campaign — jadi tidak ada jalur post_ledger.
--   * Idempoten: hanya baris `pending` yang berubah; dijalankan ulang = 0 baris.
--   * Aman terhadap webhook Midtrans terlambat: baris dikunci `for update skip
--     locked` dan statusnya dicek ulang pada update. Webhook settlement yang
--     menang (apply_payment_paid mengunci baris, status `paid`) tidak akan
--     ditimpa; webhook yang datang SETELAH expiry ditolak `not_pending` oleh
--     apply_payment_paid dan dicatat sebagai `late_settlement` + alert admin
--     (0027) — tidak ada uang dipindah otomatis.
--   * Tidak mengubah payment yang sudah punya token/redirect (menunggu
--     pembayaran user; expiry-nya tetap datang dari webhook Midtrans).
--
-- pg_cron: `expire-unattached-payments` tiap 10 menit (job ke-5).
-- =============================================================================

create or replace function private.expire_unattached_payments()
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  v_expired integer;
begin
  with stale as (
    select p.id
    from public.payments p
    where p.status = 'pending'
      and p.gateway = 'midtrans'
      and p.snap_token is null
      and p.redirect_url is null
      and p.created_at < now() - interval '15 minutes'
    order by p.created_at
    limit 500
    for update of p skip locked
  ),
  expired as (
    update public.payments p
       set status = 'expired',
           order_payment_key = null
      from stale
     where p.id = stale.id
       and p.status = 'pending'
    returning p.id
  )
  select count(*)::integer into v_expired from expired;

  return jsonb_build_object('expired', v_expired);
end;
$$;

comment on function private.expire_unattached_payments() is
  'Job pg_cron */10: payment Midtrans pending tanpa snap_token/redirect_url > 15 menit → expired (melepas order_payment_key). Idempoten; tidak menyentuh saldo/escrow.';

revoke all on function private.expire_unattached_payments() from public, anon, authenticated;
grant execute on function private.expire_unattached_payments() to service_role;

create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('expire-unattached-payments', '*/10 * * * *', $$select private.expire_unattached_payments()$$);
