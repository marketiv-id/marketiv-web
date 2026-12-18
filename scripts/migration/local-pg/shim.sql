-- =============================================================================
-- shim.sql — shim Supabase MINIMAL untuk Postgres biasa (harness lokal)
--
-- !!! HANYA UNTUK LOKAL / UJI. JANGAN PERNAH dijalankan di Supabase staging
-- !!! atau prod. File ini meniru permukaan Supabase yang dirujuk
-- !!! supabase/migrations/*.sql dan supabase/tests/**/*.sql supaya semuanya
-- !!! terapan di Postgres 17 tanpa Docker / `supabase start`.
--
-- Yang ditiru (secukupnya, bukan salinan setia):
--   * role anon / authenticated / service_role / authenticator /
--     supabase_auth_admin / supabase_storage_admin + default privileges
--     schema public (grant all ke anon/authenticated/service_role, seperti
--     Supabase; migration 0011 mencabut sebagian secara eksplisit)
--   * schema extensions (pgcrypto, uuid-ossp) + search_path database
--   * schema auth: users, identities, uid(), jwt(), role(), email()
--   * schema storage: buckets, objects (RLS aktif), foldername/filename/extension
--   * schema cron lewat ekstensi STUB pg_cron (ext/pg_cron.control): hanya
--     mencatat job di cron.job, TIDAK menjalankan apa pun
--   * publication supabase_realtime (kosong; migration 0013 mengisi)
--
-- Yang TIDAK ada: GoTrue, Storage API, PostgREST, Realtime, pg_cron asli,
-- Vault, pg_graphql, pg_net.
--
-- Prasyarat: dijalankan sebagai superuser `postgres` pada DB kosong baru
-- (local-pg.sh reset membuatnya). Idempoten untuk role (global di cluster).
-- =============================================================================

\set ON_ERROR_STOP on

-- -----------------------------------------------------------------------------
-- Role (global cluster, jadi dibuat bila belum ada)
-- -----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin nologin noinherit createrole;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_storage_admin') then
    create role supabase_storage_admin nologin noinherit createrole;
  end if;
end
$$;

grant anon, authenticated, service_role to authenticator;
grant anon, authenticated, service_role to postgres;

-- search_path seperti Supabase: pgTAP (schema extensions) dan gen_salt/crypt
-- dipanggil tanpa kualifikasi schema.
do $$
begin
  execute format('alter database %I set search_path to "$user", public, extensions', current_database());
end
$$;
set search_path to "$user", public, extensions;

-- -----------------------------------------------------------------------------
-- schema extensions + ekstensi yang ada di Supabase
-- -----------------------------------------------------------------------------
create schema if not exists extensions;
grant usage on schema extensions to anon, authenticated, service_role, supabase_auth_admin, supabase_storage_admin;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
-- pgTAP TIDAK dipasang di sini: setiap file uji menjalankan
-- `create extension if not exists pgtap with schema extensions` sendiri
-- (butuh pgTAP terpasang di instalasi Postgres: local-pg.sh install-pgtap).

-- -----------------------------------------------------------------------------
-- Default privileges schema public (perilaku Supabase: objek baru buatan
-- postgres otomatis bisa diakses role API; migration 0011 mencabut sebagian).
-- -----------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant all on functions to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- pg_cron (STUB). Dibuat lewat ekstensi stub supaya `create extension if not
-- exists pg_cron with schema pg_catalog` di migration 0022/0023/0026 berjalan
-- apa adanya. File ekstensi dipasang local-pg.sh (ensure_stub_extension).
-- -----------------------------------------------------------------------------
create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;

-- -----------------------------------------------------------------------------
-- schema auth
-- -----------------------------------------------------------------------------
create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role, supabase_auth_admin;

-- Kolom mengikuti tabel auth.users GoTrue (kolom yang dipakai migration/RPC:
-- id, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
-- raw_user_meta_data, created_at, updated_at, banned_until, phone, ...).
create table auth.users (
  instance_id                 uuid,
  id                          uuid primary key,
  aud                         varchar(255),
  role                        varchar(255),
  email                       varchar(255),
  encrypted_password          varchar(255),
  email_confirmed_at          timestamptz,
  invited_at                  timestamptz,
  confirmation_token          varchar(255),
  confirmation_sent_at        timestamptz,
  recovery_token              varchar(255),
  recovery_sent_at            timestamptz,
  email_change_token_new      varchar(255),
  email_change                varchar(255),
  email_change_sent_at        timestamptz,
  last_sign_in_at             timestamptz,
  raw_app_meta_data           jsonb,
  raw_user_meta_data          jsonb,
  is_super_admin              boolean,
  created_at                  timestamptz,
  updated_at                  timestamptz,
  phone                       text unique default null,
  phone_confirmed_at          timestamptz,
  phone_change                text default '',
  phone_change_token          varchar(255) default '',
  phone_change_sent_at        timestamptz,
  confirmed_at                timestamptz generated always as (least(email_confirmed_at, phone_confirmed_at)) stored,
  email_change_token_current  varchar(255) default '',
  email_change_confirm_status smallint default 0 check (email_change_confirm_status between 0 and 2),
  banned_until                timestamptz,
  reauthentication_token      varchar(255) default '',
  reauthentication_sent_at    timestamptz,
  is_sso_user                 boolean not null default false,
  deleted_at                  timestamptz,
  is_anonymous                boolean not null default false
);

comment on table auth.users is 'LOCAL-PG shim: tiruan auth.users GoTrue (tanpa GoTrue).';

create unique index users_email_partial_key on auth.users (email) where (is_sso_user = false);
create index users_instance_id_email_idx on auth.users (instance_id, lower(email));
create index users_instance_id_idx on auth.users (instance_id);
create index users_is_anonymous_idx on auth.users (is_anonymous);

create table auth.identities (
  provider_id     text not null,
  user_id         uuid not null references auth.users (id) on delete cascade,
  identity_data   jsonb not null,
  provider        text not null,
  last_sign_in_at timestamptz,
  created_at      timestamptz,
  updated_at      timestamptz,
  email           text generated always as (lower(identity_data ->> 'email')) stored,
  id              uuid not null default gen_random_uuid() primary key,
  constraint identities_provider_id_provider_unique unique (provider_id, provider)
);

create index identities_user_id_idx on auth.identities (user_id);
create index identities_email_idx on auth.identities (email text_pattern_ops);

-- Fungsi identitas JWT (definisi sama dengan Supabase).
create function auth.uid()
returns uuid
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

create function auth.role()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

create function auth.email()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

create function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

grant execute on function auth.uid(), auth.role(), auth.email(), auth.jwt()
  to anon, authenticated, service_role, supabase_auth_admin;
grant all on all tables in schema auth to supabase_auth_admin;

-- -----------------------------------------------------------------------------
-- schema storage (kolom/fungsi yang dirujuk migration 0012/0021 + uji)
-- -----------------------------------------------------------------------------
create schema if not exists storage;
grant usage on schema storage to anon, authenticated, service_role, supabase_storage_admin;

create table storage.buckets (
  id                 text primary key,
  name               text not null,
  owner              uuid,
  created_at         timestamptz default now(),
  updated_at         timestamptz default now(),
  public             boolean default false,
  avif_autodetection boolean default false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  owner_id           text
);

create unique index bname on storage.buckets (name);

create table storage.objects (
  id               uuid primary key default gen_random_uuid(),
  bucket_id        text references storage.buckets (id),
  name             text,
  owner            uuid,
  created_at       timestamptz default now(),
  updated_at       timestamptz default now(),
  last_accessed_at timestamptz default now(),
  metadata         jsonb,
  path_tokens      text[] generated always as (string_to_array(name, '/')) stored,
  version          text,
  owner_id         text,
  user_metadata    jsonb
);

create unique index bucketid_objname on storage.objects (bucket_id, name);
create index name_prefix_search on storage.objects (name text_pattern_ops);

alter table storage.buckets enable row level security;
alter table storage.objects enable row level security;

create function storage.filename(name text)
returns text
language plpgsql
as $$
declare
  _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[array_length(_parts, 1)];
end;
$$;

create function storage.foldername(name text)
returns text[]
language plpgsql
as $$
declare
  _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1:array_length(_parts, 1) - 1];
end;
$$;

create function storage.extension(name text)
returns text
language plpgsql
as $$
declare
  _parts text[];
  _filename text;
begin
  select string_to_array(name, '/') into _parts;
  select _parts[array_length(_parts, 1)] into _filename;
  return reverse(split_part(reverse(_filename), '.', 1));
end;
$$;

grant execute on function storage.filename(text), storage.foldername(text), storage.extension(text)
  to anon, authenticated, service_role, supabase_storage_admin;

-- Hak tabel seperti Supabase: client lewat RLS, service_role penuh.
grant all on storage.buckets, storage.objects to service_role, supabase_storage_admin;
grant select, insert, update, delete, references, trigger on storage.buckets, storage.objects
  to anon, authenticated;

-- -----------------------------------------------------------------------------
-- Realtime: publication kosong (migration 0013 menambah tabel).
-- -----------------------------------------------------------------------------
create publication supabase_realtime;
