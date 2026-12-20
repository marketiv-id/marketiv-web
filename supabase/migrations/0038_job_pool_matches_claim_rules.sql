-- 0038_job_pool_matches_claim_rules — hitungan Job Pool sama dengan syarat claim_campaign (kartu M-011, poles).
--
-- Keputusan pemilik (2026-12-18): `claim_limit = 0` = tidak menerima klaim (sudah di 0030). Dua
-- ketidaksinkronan kecil tersisa antara `creator_dashboard_summary` (0030) dan `claim_campaign` (0022):
--   1. hitungan tidak memeriksa `remaining_budget > 0` padahal klaim ditolak bila dana habis;
--   2. hitungan mengecualikan campaign yang pernah diklaim kreator berstatus APA PUN, padahal klaim
--      ulang boleh bila klaim lama `expired`.
-- Hanya predikat `availableJobsCount` yang berubah; isi fungsi lain sama dengan 0030.

create or replace function public.creator_dashboard_summary(p_user_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with
  claims as (
    select c.campaign_id, c.status
    from public.campaign_claims c
    where c.creator_id = p_user_id
  ),
  creator_orders as (
    select o.id, o.status
    from public.orders o
    where o.creator_id = p_user_id
  ),
  earnings as (
    select t.amount, t.reference_type, t.created_at
    from public.transactions t
    where t.user_id = p_user_id
      and t.type = 'release'
  )
  select jsonb_build_object(
    -- Job Pool: sama dengan syarat `claim_campaign` (0022): campaign aktif, dana masih ada,
    -- masih punya slot (claim_limit 0 = tidak menerima klaim), dan kreator ini belum punya
    -- klaim yang bukan `expired` (klaim kedaluwarsa boleh diklaim ulang).
    'availableJobsCount', (
      select count(*)
      from public.campaigns cp
      where cp.status = 'active'
        and cp.remaining_budget > 0
        and cp.total_claims < cp.claim_limit
        and not exists (select 1 from claims cl where cl.campaign_id = cp.id and cl.status <> 'expired')
    ),
    'activeJobsCount', (select count(*) from claims where status in ('claimed', 'submitted')),
    'pendingSubmissionsCount', (
      select count(*) from public.campaign_submissions s
      where s.creator_id = p_user_id and s.status = 'pending'
    ),
    'balance', coalesce((select w.balance from public.wallets w where w.user_id = p_user_id), 0),
    'pendingPayouts', coalesce((select w.pending_balance from public.wallets w where w.user_id = p_user_id), 0),
    'validatedViewsCount', (
      select coalesce(sum(s.views), 0) from public.campaign_submissions s
      where s.creator_id = p_user_id and s.status = 'approved'
    ),
    'activeRateCardsCount', (
      select count(*) from public.rate_cards rc
      where rc.creator_id = p_user_id and rc.status = 'published'
    ),
    'negotiationOrdersCount', (
      select count(*) from creator_orders
      where status in ('pending_payment', 'escrow', 'in_progress', 'revision', 'approved')
    ),
    -- escrows tidak menyimpan creator_id: kepemilikan lewat order kreator.
    'escrowBalance', (
      select coalesce(sum(e.amount), 0)
      from public.escrows e
      join creator_orders o on o.id = e.order_id
      where e.status = 'held'
    ),
    'totalEarnings', (
      select coalesce(sum(amount), 0) from earnings
      where reference_type in ('campaign_submission', 'escrow')
    ),
    -- Bulan berjalan dalam UTC (sama dengan getUTCMonth() di main.js lama);
    -- semua `release`, apa pun reference_type-nya.
    'thisMonthEarnings', (
      select coalesce(sum(amount), 0) from earnings
      where date_trunc('month', created_at at time zone 'UTC') = date_trunc('month', now() at time zone 'UTC')
    ),
    'campaignEarnings', (
      select coalesce(sum(amount), 0) from earnings where reference_type = 'campaign_submission'
    ),
    'rateCardEarnings', (
      select coalesce(sum(amount), 0) from earnings where reference_type = 'escrow'
    )
  );
$$;

comment on function public.creator_dashboard_summary(uuid) is
  'DTO CreatorMetric (pengganti get-creator-dashboard-summary). Hanya service_role.';
