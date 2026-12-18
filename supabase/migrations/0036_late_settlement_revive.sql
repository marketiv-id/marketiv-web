-- 0036: settlement yang datang setelah payment dibatalkan/kedaluwarsa tetap diterapkan.
--
-- Temuan uji E2E sandbox (M-002): payment campaign yang sudah `cancelled` tetapi Snap-nya
-- masih terbuka bisa dibayar; Midtrans tidak punya API untuk membatalkan Snap token yang
-- belum dipakai (cancel = 404). Dana masuk ke Midtrans tetapi `apply_payment_paid` menolak
-- (`not_pending`) sehingga uang tertahan dan butuh refund manual (VA BCA tidak bisa di-refund
-- via API). Sekarang: payment `cancelled`/`expired` yang menerima settlement valid (referensi
-- dan nominal cocok, order masih `pending_payment` / campaign ada) DIHIDUPKAN KEMBALI menjadi
-- `paid` lewat jalur yang sama (escrow/top-up + ledger, atomik, idempoten). Bila target tidak
-- lagi bisa dibayar (order sudah dibatalkan, dst.) fungsi tetap raise (`order_not_payable`
-- dll.) dan webhook mencatat `late_settlement` + alert admin seperti sebelumnya. Status
-- `failed` tetap ditolak (`not_pending`).

create or replace function public.apply_payment_paid(
  p_payment_id text,
  p_gateway_reference text,
  p_gross_amount bigint
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_payment public.payments;
  v_expected bigint;
  v_order public.orders;
  v_campaign public.campaigns;
  v_escrow public.escrows;
  v_ledger text;
begin
  select * into v_payment from public.payments p where p.id = p_payment_id for update;
  if not found then
    raise exception 'Payment tidak ditemukan.' using errcode = 'P0002';
  end if;
  if p_gateway_reference is not null and v_payment.gateway_reference <> p_gateway_reference then
    raise exception 'Referensi gateway tidak cocok.' using errcode = 'P0001', hint = 'reference_mismatch';
  end if;

  v_expected := case when v_payment.total_amount > 0 then v_payment.total_amount else v_payment.amount end;
  if p_gross_amount is null or p_gross_amount <> v_expected then
    raise exception 'Nominal pembayaran tidak cocok.' using errcode = 'P0001', hint = 'amount_mismatch';
  end if;

  if v_payment.status = 'paid' then
    return jsonb_build_object('status', 'already_paid', 'paymentId', v_payment.id, 'purpose', v_payment.purpose);
  end if;
  if v_payment.status not in ('pending', 'cancelled', 'expired') then
    raise exception 'Payment % berstatus %, tidak bisa ditandai lunas.', v_payment.id, v_payment.status
      using errcode = 'P0001', hint = 'not_pending';
  end if;

  if v_payment.purpose = 'order' then
    if v_payment.order_id is null then
      raise exception 'Payment order tanpa order_id.' using errcode = 'P0001', hint = 'invalid_payment';
    end if;
    select * into v_order from public.orders o where o.id = v_payment.order_id for update;
    if not found then
      raise exception 'Order tidak ditemukan.' using errcode = 'P0002';
    end if;
    if v_order.status <> 'pending_payment' then
      raise exception 'Order % berstatus %, tidak menunggu pembayaran.', v_order.id, v_order.status
        using errcode = 'P0001', hint = 'order_not_payable';
    end if;
    if v_order.amount <> v_payment.amount then
      raise exception 'Nominal payment tidak sama dengan order.' using errcode = 'P0001', hint = 'amount_mismatch';
    end if;

    update public.payments p
       set status = 'paid', paid_at = now()
     where p.id = v_payment.id and p.status in ('pending', 'cancelled', 'expired');

    insert into public.escrows (order_id, amount, status, fee_rate)
    values (v_order.id, v_payment.amount, 'held', private.finance_fee_rate())
    on conflict (order_id) do nothing;
    select * into v_escrow from public.escrows e where e.order_id = v_order.id for update;

    v_ledger := private.post_ledger(v_payment.user_id, 'payment', v_payment.amount, 'order', v_order.id);

    update public.orders o
       set status = 'in_progress'
     where o.id = v_order.id and o.status = 'pending_payment';

    insert into public.notifications (id, user_id, title, message, type, is_read)
    values
      (private.notification_id(v_escrow.id, 'escrow_held_umkm'), v_order.umkm_id,
       'Pembayaran Berhasil',
       format('Dana %s sudah ditahan di escrow. Kreator bisa mulai mengerjakan pesananmu.', private.rupiah(v_escrow.amount)),
       'escrow_held', false),
      (private.notification_id(v_escrow.id, 'escrow_held_creator'), v_order.creator_id,
       'Pesanan Siap Dikerjakan',
       format('UMKM sudah membayar %s ke escrow. Silakan mulai mengerjakan dan kirim hasilnya lewat ruang negosiasi.', private.rupiah(v_escrow.amount)),
       'escrow_held', false)
    on conflict (id) do nothing;

    return jsonb_build_object('status', 'paid', 'paymentId', v_payment.id, 'purpose', 'order',
                              'orderId', v_order.id, 'escrowId', v_escrow.id, 'amount', v_escrow.amount);
  end if;

  -- campaign / topup: dana masuk ke remaining_budget campaign (bukan wallet).
  if v_payment.campaign_id is null then
    raise exception 'Payment campaign tanpa campaign_id.' using errcode = 'P0001', hint = 'invalid_payment';
  end if;
  select * into v_campaign from public.campaigns c where c.id = v_payment.campaign_id for update;
  if not found then
    raise exception 'Campaign tidak ditemukan.' using errcode = 'P0002';
  end if;

  update public.payments p
     set status = 'paid', paid_at = now()
   where p.id = v_payment.id and p.status in ('pending', 'cancelled', 'expired');

  v_ledger := private.post_ledger(v_payment.user_id, 'payment', v_payment.amount, 'payment', v_payment.id);
  if v_ledger is not null then
    update public.campaigns c
       set remaining_budget = c.remaining_budget + v_payment.amount
     where c.id = v_campaign.id
    returning * into v_campaign;
  end if;

  return jsonb_build_object('status', 'paid', 'paymentId', v_payment.id, 'purpose', v_payment.purpose,
                            'campaignId', v_campaign.id, 'remainingBudget', v_campaign.remaining_budget);
end;
$$;

comment on function public.apply_payment_paid(text, text, bigint) is
  'Payment pending/cancelled/expired → paid + escrow/top-up + ledger (atomik, idempoten). Hanya service_role.';
