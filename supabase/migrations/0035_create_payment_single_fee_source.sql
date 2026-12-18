-- =============================================================================
-- 0035_create_payment_single_fee_source — M-005: satu sumber fee rate.
--
-- Sebelumnya fee buyer-side top-up campaign dihitung dari parameter
-- `p_fee_rate` yang diisi env FEE_RATE oleh route /api/payments, sementara
-- escrow memakai `private.finance_settings.fee_rate`. Kini `create_payment`
-- membaca `private.finance_fee_rate()` (sumber yang sama dengan
-- `public.get_fee_rate()` dan snapshot `escrows.fee_rate`) dan MENGABAIKAN
-- `p_fee_rate`.
--
-- Signature sengaja tidak berubah (p_fee_rate tetap ada, default null, usang)
-- supaya urutan deploy bebas: app lama yang masih mengirim p_fee_rate tetap
-- jalan (nilainya diabaikan), app baru yang tidak mengirimnya juga jalan.
-- Parameter dibuang di migration lanjutan setelah semua app memakai versi baru.
--
-- Fee di-snapshot ke payments.fee_amount saat payment dibuat; payment pending
-- yang dipakai ulang mempertahankan fee lamanya (perilaku lama).
-- =============================================================================

create or replace function public.create_payment(
  p_user_id uuid,
  p_purpose text,
  p_amount bigint,
  p_order_id text default null,
  p_campaign_id text default null,
  p_fee_rate numeric default null -- USANG (M-005): diabaikan, fee dari private.finance_fee_rate()
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user public.users;
  v_order public.orders;
  v_campaign public.campaigns;
  v_existing public.payments;
  v_payment public.payments;
  v_id text := gen_random_uuid()::text;
  v_fee bigint := 0;
begin
  if p_purpose is null or p_purpose not in ('order', 'campaign') then
    raise exception 'Tujuan pembayaran tidak valid.' using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Nominal pembayaran tidak valid.' using errcode = '22023';
  end if;
  if p_purpose = 'order' and (p_order_id is null or p_campaign_id is not null) then
    raise exception 'orderId wajib untuk pembayaran order.' using errcode = '22023';
  end if;
  if p_purpose = 'campaign' and (p_campaign_id is null or p_order_id is not null) then
    raise exception 'campaignId wajib untuk pembayaran campaign.' using errcode = '22023';
  end if;

  select * into v_user from public.users u where u.id = p_user_id;
  if not found or v_user.status <> 'active' then
    raise exception 'Akun Anda sedang tidak aktif.' using errcode = '42501';
  end if;

  if p_purpose = 'campaign' then
    select * into v_campaign from public.campaigns c where c.id = p_campaign_id for update;
    if not found then
      raise exception 'Campaign tidak ditemukan.' using errcode = 'P0002';
    end if;
    if v_campaign.umkm_id <> p_user_id then
      raise exception 'Campaign bukan milik akun ini.' using errcode = '42501';
    end if;
    if v_campaign.status <> 'draft' then
      raise exception 'Hanya campaign draft yang bisa didanai.' using errcode = 'P0001';
    end if;
    if v_campaign.budget <> p_amount then
      raise exception 'Nominal pembayaran tidak sama dengan budget campaign.' using errcode = 'P0001';
    end if;

    select * into v_existing
    from public.payments p
    where p.campaign_id = p_campaign_id and p.purpose = 'campaign' and p.status = 'pending'
      and p.amount = p_amount
    order by p.created_at desc, p.id desc
    limit 1;
    if found then
      return private.payment_json(v_existing, true);
    end if;

    v_fee := floor(p_amount * private.finance_fee_rate())::bigint;
  else
    select * into v_order from public.orders o where o.id = p_order_id for update;
    if not found then
      raise exception 'Order tidak ditemukan.' using errcode = 'P0002';
    end if;
    if v_order.umkm_id <> p_user_id then
      raise exception 'Order bukan milik akun ini.' using errcode = '42501';
    end if;
    if v_order.amount <> p_amount then
      raise exception 'Nominal pembayaran tidak sama dengan nilai order.' using errcode = 'P0001';
    end if;

    select * into v_existing
    from public.payments p
    where p.order_id = p_order_id and p.purpose = 'order' and p.status in ('pending', 'paid')
    order by (p.status = 'paid') desc, p.created_at desc, p.id desc
    limit 1;
    if found and v_existing.status = 'paid' then
      raise exception 'Order ini sudah dibayar.'
        using errcode = 'P0001', hint = 'payment_already_paid:' || v_existing.id;
    end if;
    if found then
      return private.payment_json(v_existing, true);
    end if;
    if v_order.status <> 'pending_payment' then
      raise exception 'Order tidak sedang menunggu pembayaran.' using errcode = 'P0001';
    end if;
  end if;

  insert into public.payments (
    id, user_id, order_id, campaign_id, order_payment_key,
    amount, fee_amount, total_amount, purpose, gateway, gateway_reference, status
  )
  values (
    v_id, p_user_id,
    case when p_purpose = 'order' then p_order_id end,
    case when p_purpose = 'campaign' then p_campaign_id end,
    case when p_purpose = 'order' then 'order:' || p_order_id end,
    p_amount, v_fee, p_amount + v_fee, p_purpose, 'midtrans',
    (case when p_purpose = 'order' then 'ord-' else 'cmp-' end) || v_id,
    'pending'
  )
  returning * into v_payment;

  return private.payment_json(v_payment, false);
end;
$$;

comment on function public.create_payment(uuid, text, bigint, text, text, numeric) is
  'Payment pending idempoten untuk order/campaign milik user (pengganti create-payment). Fee campaign = floor(amount × private.finance_fee_rate()); p_fee_rate USANG dan diabaikan (M-005). Hanya service_role.';

-- CREATE OR REPLACE mempertahankan privilege; ditegaskan ulang agar migration ini mandiri.
revoke all on function public.create_payment(uuid, text, bigint, text, text, numeric) from public, anon, authenticated;
grant execute on function public.create_payment(uuid, text, bigint, text, text, numeric) to service_role;
