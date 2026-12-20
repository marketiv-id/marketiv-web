-- 0033: hak akses eksplisit untuk anon / authenticated / service_role.
--
-- Latar: migration 0001-0032 hanya melakukan REVOKE (0011 G1-G5) dan mengandalkan
-- default privilege Supabase lama yang otomatis memberi akses ke tabel baru.
-- Project yang dibuat belakangan (marketiv-prod, 2026-12-17) punya default ACL
-- lebih ketat: service_role tidak mendapat SELECT/INSERT/UPDATE/DELETE di tabel
-- public, authenticated/anon kehilangan SELECT. Migration ini membuat hak akses
-- tidak bergantung pada default platform. Idempoten; di staging (default lama)
-- tidak mengubah apa pun. Akses baca authenticated/anon tetap dibatasi RLS.

-- service_role (semua route server)
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select, update on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- objek yang dibuat migration berikutnya ikut mendapat grant service_role
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant usage, select, update on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- anon: katalog publik (sama dengan staging)
grant select on table public.campaign_assets, public.campaign_briefs, public.campaigns, public.creator_portfolios, public.creator_profiles, public.creator_social_accounts, public.rate_card_packages, public.rate_cards, public.umkm_profiles to anon;

-- authenticated: baca lewat RLS (sama dengan staging)
grant select on table public.admin_actions, public.appeals, public.campaign_assets, public.campaign_briefs, public.campaign_claims, public.campaign_submissions, public.campaigns, public.conversations, public.creator_portfolios, public.creator_profiles, public.creator_social_accounts, public.deliverables, public.messages, public.notifications, public.offers, public.orders, public.payment_events, public.payments, public.rate_card_packages, public.rate_cards, public.revisions, public.transactions, public.umkm_profiles, public.user_files, public.user_storage_usage, public.users, public.wallets, public.withdrawals to authenticated;
