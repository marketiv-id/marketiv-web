-- =============================================================================
-- LOCAL-PG STUB pg_cron — HANYA untuk harness lokal (scripts/migration/local-pg).
-- Tidak menjalankan job apa pun. Hanya mencatat definisi di cron.job supaya
-- migration (`cron.schedule(...)`) dan uji pgTAP (`select ... from cron.job`)
-- bisa berjalan tanpa pg_cron asli. Jangan dipakai di luar lokal.
-- =============================================================================
create schema cron;

create sequence cron.jobid_seq;

create table cron.job (
  jobid     bigint  primary key default nextval('cron.jobid_seq'),
  schedule  text    not null,
  command   text    not null,
  nodename  text    not null default 'localhost',
  nodeport  integer not null default inet_server_port(),
  database  text    not null default current_database(),
  username  text    not null default current_user,
  active    boolean not null default true,
  jobname   name,
  constraint jobname_username_uniq unique (jobname, username)
);

create table cron.job_run_details (
  jobid          bigint,
  runid          bigint primary key default nextval('cron.jobid_seq'),
  job_pid        integer,
  database       text,
  username       text,
  command        text,
  status         text,
  return_message text,
  start_time     timestamptz,
  end_time       timestamptz
);

-- Dua argumen: job anonim (jobname NULL); tiap panggilan menambah baris baru.
create function cron.schedule(schedule text, command text)
returns bigint
language plpgsql
as $fn$
declare
  v_id bigint;
begin
  if nullif(btrim(schedule), '') is null or nullif(btrim(command), '') is null then
    raise exception 'cron.schedule (stub): schedule dan command wajib diisi';
  end if;
  insert into cron.job (schedule, command) values (schedule, command)
  returning jobid into v_id;
  return v_id;
end;
$fn$;

-- Tiga argumen: upsert per (jobname, username) seperti pg_cron >= 1.4 (idempoten).
create function cron.schedule(job_name text, schedule text, command text)
returns bigint
language plpgsql
as $fn$
declare
  v_id bigint;
begin
  if nullif(btrim(schedule), '') is null or nullif(btrim(command), '') is null then
    raise exception 'cron.schedule (stub): schedule dan command wajib diisi';
  end if;
  insert into cron.job (jobname, schedule, command)
  values (job_name, schedule, command)
  on conflict (jobname, username)
  do update set schedule = excluded.schedule,
                command  = excluded.command,
                active   = true
  returning jobid into v_id;
  return v_id;
end;
$fn$;

create function cron.unschedule(job_id bigint)
returns boolean
language plpgsql
as $fn$
begin
  delete from cron.job where jobid = job_id;
  if not found then
    raise exception 'could not find valid entry for jobid %', job_id;
  end if;
  return true;
end;
$fn$;

create function cron.unschedule(job_name name)
returns boolean
language plpgsql
as $fn$
begin
  delete from cron.job where jobname = job_name;
  if not found then
    raise exception 'could not find valid entry for jobname %', job_name;
  end if;
  return true;
end;
$fn$;

create function cron.alter_job(
  job_id   bigint,
  schedule text    default null,
  command  text    default null,
  database text    default null,
  username text    default null,
  active   boolean default null
)
returns void
language plpgsql
as $fn$
begin
  update cron.job j
     set schedule = coalesce(alter_job.schedule, j.schedule),
         command  = coalesce(alter_job.command,  j.command),
         database = coalesce(alter_job.database, j.database),
         username = coalesce(alter_job.username, j.username),
         active   = coalesce(alter_job.active,   j.active)
   where j.jobid = job_id;
  if not found then
    raise exception 'could not find valid entry for jobid %', job_id;
  end if;
end;
$fn$;
