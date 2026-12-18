-- 0031_admin_refund_escrow — Admin bisa mengembalikan escrow yang tertahan (kartu M-007).
--
-- Kasus: UMKM sudah menyetujui deliverable (atau auto-approve), lalu Admin
-- memvalidasi deliverable terbaru `invalid`. `release_escrow` mensyaratkan
-- validasi `valid`, jadi escrow tetap `held` tanpa jalan keluar.
--
-- Aturan (keputusan pemilik, 2026-12-17):
--   * hanya Admin aktif (`assert_active_admin`);
--   * hanya bila validasi Admin atas deliverable TERBARU order = `invalid`;
--   * alasan wajib, disimpan di `admin_actions`;
--   * dana kembali utuh ke wallet UMKM lewat `refund_escrow` (0026) dalam
--     transaksi yang sama; kreator ikut diberi notifikasi.

create or replace function public.admin_refund_escrow(
  p_admin_id uuid,
  p_order_id text,
  p_reason text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_reason text := left(btrim(coalesce(p_reason, '')), 500);
  v_order public.orders;
  v_escrow public.escrows;
  v_latest_id text;
  v_validation text;
  v_refund jsonb;
begin
  if p_order_id is null or btrim(p_order_id) = '' then
    raise exception 'Order wajib diisi.' using errcode = '22023';
  end if;
  if v_reason = '' then
    raise exception 'Alasan refund wajib diisi.' using errcode = '22023';
  end if;
  perform private.assert_active_admin(p_admin_id);

  -- Urutan kunci sama dengan refund_escrow / release_escrow: order → escrow.
  select * into v_order from public.orders o where o.id = p_order_id for update;
  if not found then
    raise exception 'Order tidak ditemukan.' using errcode = 'P0002';
  end if;
  select * into v_escrow from public.escrows e where e.order_id = p_order_id for update;
  if not found then
    raise exception 'Escrow untuk order ini tidak ditemukan.' using errcode = 'P0002';
  end if;
  if v_escrow.status = 'refunded' then
    return jsonb_build_object('status', 'already_refunded', 'orderId', p_order_id, 'escrowId', v_escrow.id);
  end if;
  if v_escrow.status <> 'held' then
    raise exception 'Escrow berstatus %, tidak bisa di-refund.', v_escrow.status
      using errcode = 'P0001', hint = 'escrow_not_held';
  end if;

  select d.id into v_latest_id
  from public.deliverables d
  where d.order_id = p_order_id
  order by d.version desc, d.created_at desc, d.id desc
  limit 1;
  select v.status into v_validation
  from public.ratecard_deliverable_validations v
  where v.deliverable_id = v_latest_id;
  if v_validation is distinct from 'invalid' then
    raise exception 'Refund hanya untuk order yang deliverable terbarunya divalidasi invalid oleh Admin.'
      using errcode = 'P0001', hint = 'latest_not_invalid';
  end if;

  v_refund := public.refund_escrow(p_order_id, v_reason);

  insert into public.notifications (id, user_id, title, message, type, is_read)
  values (private.notification_id(v_escrow.id, 'refund_escrow_creator'), v_order.creator_id,
          'Pesanan Dibatalkan Admin',
          left(format('Deliverable dinyatakan tidak valid, jadi dana pesanan dikembalikan ke UMKM. Alasan: %s', v_reason), 1000),
          'refund', false)
  on conflict (id) do nothing;

  perform private.log_admin_action(p_admin_id, 'escrow_refund', 'order', p_order_id,
    jsonb_build_object('reason', v_reason, 'escrowId', v_escrow.id, 'amount', v_escrow.amount,
                       'deliverableId', v_latest_id));

  return v_refund;
end;
$$;

comment on function public.admin_refund_escrow(uuid, text, text) is
  'Refund escrow held ke UMKM bila validasi deliverable terbaru invalid (+ notifikasi + audit). Hanya service_role.';

-- Antrean admin: order dengan escrow held dan deliverable terbaru divalidasi invalid.
create or replace function public.admin_stuck_escrow_queue()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with latest as (
    select distinct on (d.order_id) d.order_id, d.id as deliverable_id, d.version, d.status as deliverable_status
    from public.deliverables d
    order by d.order_id, d.version desc, d.created_at desc, d.id desc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'orderId', o.id,
    'escrowId', e.id,
    'amount', e.amount,
    'umkmId', o.umkm_id,
    'creatorId', o.creator_id,
    'orderStatus', o.status,
    'deliverableId', l.deliverable_id,
    'deliverableVersion', l.version,
    'deliverableStatus', l.deliverable_status,
    'validationNotes', v.review_notes,
    'validatedAt', v.reviewed_at
  ) order by v.reviewed_at), '[]'::jsonb)
  from public.escrows e
  join public.orders o on o.id = e.order_id
  join latest l on l.order_id = o.id
  join public.ratecard_deliverable_validations v on v.deliverable_id = l.deliverable_id
  where e.status = 'held' and v.status = 'invalid';
$$;

comment on function public.admin_stuck_escrow_queue() is
  'Daftar escrow held yang deliverable terbarunya divalidasi invalid (kandidat refund M-007). Hanya service_role.';

revoke all on function public.admin_refund_escrow(uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_stuck_escrow_queue() from public, anon, authenticated;
grant execute on function public.admin_refund_escrow(uuid, text, text) to service_role;
grant execute on function public.admin_stuck_escrow_queue() to service_role;
