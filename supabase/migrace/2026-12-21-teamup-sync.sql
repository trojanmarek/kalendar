-- Přechodná synchronizace Teamup → kalendář (jednosměrná, Teamup je hlavní zdroj).
-- Adresu iCalendar feedu Teamupu uložte zvlášť (NEPATŘÍ do repozitáře):
--   insert into public.app_secrets (name, value) values ('teamup_ics_url', 'https://ics.teamup.com/feed/…/0.ics')
--     on conflict (name) do update set value = excluded.value;

alter table public.events add column if not exists teamup_id text;
alter table public.events add column if not exists teamup_modified timestamptz;
alter table public.events add column if not exists teamup_hash text;   -- otisk obsahu z Teamupu (detekce změn)
create unique index if not exists events_teamup_id_idx on public.events (teamup_id) where teamup_id is not null;

-- Plánovač: každých 10 minut
create or replace function public.call_teamup_sync()
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  base text := (select value from public.app_config where name = 'functions_url');
  secret text := (select value from public.app_secrets where name = 'webhook_secret');
begin
  if base is not null and exists (select 1 from public.app_secrets where name = 'teamup_ics_url') then
    perform net.http_post(url := base || '/teamup-sync', body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', secret),
      timeout_milliseconds := 60000);
  end if;
end $$;
revoke all on function public.call_teamup_sync() from public, anon, authenticated;

select cron.unschedule('teamup-sync') where exists (select 1 from cron.job where jobname = 'teamup-sync');
select cron.schedule('teamup-sync', '*/10 * * * *', 'select public.call_teamup_sync()');

-- Ukončení synchronizace (až se přestane používat Teamup):
--   select cron.unschedule('teamup-sync');
--   delete from public.app_secrets where name = 'teamup_ics_url';
