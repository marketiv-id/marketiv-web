-- pgTAP: availableJobsCount (0038) sama dengan syarat claim_campaign (0022).
begin;
create extension if not exists pgtap with schema extensions;

select plan(5);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a8', 'umkm-jp@example.test'),
  ('00000000-0000-0000-0000-0000000000c8', 'creator-jp@example.test');
insert into public.users (id, role, status, email) values
  ('00000000-0000-0000-0000-0000000000a8', 'umkm', 'active', 'umkm-jp@example.test'),
  ('00000000-0000-0000-0000-0000000000c8', 'creator', 'active', 'creator-jp@example.test');

insert into public.campaigns (id, umkm_id, title, category, type, platforms, budget, remaining_budget, reward_per_1000_views, claim_limit, total_claims, status) values
  ('jp-ok',      '00000000-0000-0000-0000-0000000000a8', 'Ada slot',          'kuliner', 'ugc', array['tiktok'], 50000, 50000, 5000, 2, 0, 'active'),
  ('jp-zero',    '00000000-0000-0000-0000-0000000000a8', 'claim_limit 0',     'kuliner', 'ugc', array['tiktok'], 50000, 50000, 5000, 0, 0, 'active'),
  ('jp-nofund',  '00000000-0000-0000-0000-0000000000a8', 'Dana habis',        'kuliner', 'ugc', array['tiktok'], 50000, 0,     5000, 2, 0, 'active'),
  ('jp-full',    '00000000-0000-0000-0000-0000000000a8', 'Kuota penuh',       'kuliner', 'ugc', array['tiktok'], 50000, 50000, 5000, 1, 1, 'active'),
  ('jp-expired', '00000000-0000-0000-0000-0000000000a8', 'Klaim lama expired','kuliner', 'ugc', array['tiktok'], 50000, 50000, 5000, 2, 0, 'active'),
  ('jp-claimed', '00000000-0000-0000-0000-0000000000a8', 'Sudah diklaim',     'kuliner', 'ugc', array['tiktok'], 50000, 50000, 5000, 2, 1, 'active'),
  ('jp-draft',   '00000000-0000-0000-0000-0000000000a8', 'Draft',             'kuliner', 'ugc', array['tiktok'], 50000, 50000, 5000, 2, 0, 'draft');

insert into public.campaign_claims (campaign_id, creator_id, status, claimed_at) values
  ('jp-expired', '00000000-0000-0000-0000-0000000000c8', 'expired', now() - interval '3 days'),
  ('jp-claimed', '00000000-0000-0000-0000-0000000000c8', 'claimed', now());

-- Dihitung: jp-ok dan jp-expired (klaim ulang boleh). Tidak: claim_limit 0, dana habis, kuota penuh, sudah diklaim, draft.
select is(public.creator_dashboard_summary('00000000-0000-0000-0000-0000000000c8') ->> 'availableJobsCount', '2', 'Job Pool = campaign yang benar-benar bisa diklaim (2)');

select throws_ok($$select public.claim_campaign('jp-zero', '00000000-0000-0000-0000-0000000000c8')$$, 'P0001', null, 'claim_limit 0 ditolak claim_campaign');
select throws_ok($$select public.claim_campaign('jp-nofund', '00000000-0000-0000-0000-0000000000c8')$$, 'P0001', null, 'dana habis ditolak claim_campaign');
select throws_ok($$select public.claim_campaign('jp-claimed', '00000000-0000-0000-0000-0000000000c8')$$, 'P0001', null, 'sudah diklaim ditolak claim_campaign');
select ok(
  (select count(*) from public.campaigns cp where cp.id in ('jp-ok', 'jp-expired') and cp.remaining_budget > 0 and cp.total_claims < cp.claim_limit) = 2,
  'dua campaign yang dihitung memang lolos syarat kuota dan dana'
);

select * from finish();
rollback;
