-- =====================================================================
--  Kalendář techniků – databázové schéma pro Supabase
--  Spusťte celé v Supabase: SQL Editor → New query → Run
-- =====================================================================

-- ---------- Tabulky ----------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  full_name   text,
  phone       text,
  role        text not null default 'technik'
              check (role in ('admin','dispecer','technik')),
  ics_token   uuid not null default gen_random_uuid(),
  nav_app     text check (nav_app in ('google','waze','mapy','apple')),  -- oblíbená navigace (null = zeptat se)
  created_at  timestamptz not null default now()
);

create table if not exists public.calendars (
  id          bigserial primary key,
  name        text not null,
  color       text not null default '#004288',
  owner_id    uuid references public.profiles(id) on delete set null,
  active      boolean not null default true,
  sort        int not null default 0,
  created_at  timestamptz not null default now()
);

create table if not exists public.events (
  id             bigserial primary key,
  calendar_ids   bigint[] not null check (cardinality(calendar_ids) >= 1),  -- jeden nebo víc techniků
  kind           text not null default 'teren'
                 check (kind in ('teren','kancelar','volno','lekar')),    -- terén / kancelář / volno-dovolená / lékař-nemoc
  status         text not null default 'potvrzeno'
                 check (status in ('potvrzeno','rezervace')),              -- rezervace = termín blokovaný, akce ještě nedomluvená
  title          text not null,
  start_at       timestamptz not null,
  end_at         timestamptz not null,
  all_day        boolean not null default false,
  location       text,
  lat            double precision,   -- souřadnice adresy (z Mapy.com) pro přesnou navigaci
  lon            double precision,
  contact_name   text,
  contact_phone  text,
  description    text,
  ticket_ref     text,      -- číslo tiketu
  ticket_url     text,      -- odkaz do tiketovacího systému
  folder_url     text,      -- odkaz na složku ve firemním úložišti
  created_by     uuid references public.profiles(id) on delete set null default auth.uid(),
  updated_by     uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check (end_at >= start_at)
);

create index if not exists events_start_idx on public.events (start_at);
create index if not exists events_end_idx   on public.events (end_at);
create index if not exists events_cals_idx  on public.events using gin (calendar_ids);
create index if not exists events_rez_idx   on public.events (start_at) where status = 'rezervace';

-- Komentáře k akcím
create table if not exists public.event_comments (
  id          bigserial primary key,
  event_id    bigint not null references public.events(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  body        text not null check (char_length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index if not exists event_comments_event_idx on public.event_comments (event_id, created_at);

-- Reakce na komentáře (emoji)
create table if not exists public.comment_reactions (
  comment_id  bigint not null references public.event_comments(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  emoji       text not null check (emoji in ('😂','💙','😢','🤬','💎')),
  created_at  timestamptz not null default now(),
  primary key (comment_id, user_id)          -- každý jen jednu reakci na komentář
);

-- Záskoky pohotovosti: na konkrétní den místo technika A drží pohotovost technik B
create table if not exists public.oncall_swaps (
  id        bigserial primary key,
  day       date not null,
  out_cal   bigint not null references public.calendars(id) on delete cascade,
  in_cal    bigint not null references public.calendars(id) on delete cascade,
  note      text,
  created_at timestamptz not null default now(),
  unique (day, out_cal),
  check (out_cal <> in_cal)
);

-- Push notifikace: odběry jednotlivých zařízení
create table if not exists public.push_subscriptions (
  id          bigserial primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade default auth.uid(),
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  created_at  timestamptz not null default now()
);

-- Pohotovost: vždy 2 technici na celý týden (pondělí–neděle)
create table if not exists public.oncall (
  week_start  date primary key check (extract(isodow from week_start) = 1),
  cal_ids     bigint[] not null check (cardinality(cal_ids) = 2 and cal_ids[1] <> cal_ids[2]),
  updated_at  timestamptz not null default now()
);

-- ---------- Pomocné funkce pro oprávnění ----------
create or replace function public.my_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid()
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() = 'admin', false)
$$;

create or replace function public.is_editor()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_role() in ('admin','dispecer'), false)
$$;

-- Akci smí upravit admin, dispečer, nebo technik, který je mezi přiřazenými
create or replace function public.can_edit_event(cal_ids bigint[])
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_editor()
      or exists (select 1 from public.calendars c
                 where c.id = any(cal_ids) and c.owner_id = auth.uid())
$$;

-- ---------- Triggery ----------
-- Nový uživatel → profil. První uživatel v systému je automaticky admin.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    case when (select count(*) from public.profiles) = 0 then 'admin' else 'technik' end
  );
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Roli smí měnit jen admin
create or replace function public.guard_role_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.role is distinct from old.role and not public.is_admin() then
    raise exception 'Roli může měnit jen administrátor';
  end if;
  return new;
end $$;

drop trigger if exists profiles_guard_role on public.profiles;
create trigger profiles_guard_role
  before update on public.profiles
  for each row execute function public.guard_role_change();

create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); new.updated_by = auth.uid(); return new; end $$;

drop trigger if exists events_touch on public.events;
create trigger events_touch
  before update on public.events
  for each row execute function public.touch_updated_at();

-- Rezervace termínu: vytvářet / potvrzovat smí jen admin a dispečer
create or replace function public.guard_event_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_editor() then
    if tg_op = 'INSERT' and new.status <> 'potvrzeno' then
      raise exception 'Rezervaci termínu může vytvořit jen admin nebo dispečer';
    end if;
    if tg_op = 'UPDATE' and new.status is distinct from old.status then
      raise exception 'Rezervaci může potvrdit jen admin nebo dispečer';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists events_guard_status on public.events;
create trigger events_guard_status
  before insert or update on public.events
  for each row execute function public.guard_event_status();

-- Smazání podkalendáře (technika): odebrat ho z akcí a pohotovostí
create or replace function public.calendar_cleanup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.events where calendar_ids = array[old.id];
  update public.events set calendar_ids = array_remove(calendar_ids, old.id) where old.id = any(calendar_ids);
  delete from public.oncall where old.id = any(cal_ids);
  return old;
end $$;

drop trigger if exists calendars_cleanup on public.calendars;
create trigger calendars_cleanup
  before delete on public.calendars
  for each row execute function public.calendar_cleanup();

-- ---------- Row Level Security ----------
alter table public.profiles  enable row level security;
alter table public.calendars enable row level security;
alter table public.events    enable row level security;
alter table public.oncall    enable row level security;
alter table public.oncall_swaps enable row level security;
alter table public.event_comments enable row level security;
alter table public.comment_reactions enable row level security;
alter table public.push_subscriptions enable row level security;

-- profiles
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated using (true);

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles
  for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- calendars: všichni čtou, admin a dispečer spravují
drop policy if exists calendars_select on public.calendars;
create policy calendars_select on public.calendars
  for select to authenticated using (true);

drop policy if exists calendars_write on public.calendars;
create policy calendars_write on public.calendars
  for all to authenticated
  using (public.is_editor()) with check (public.is_editor());

-- events: všichni čtou celý kalendář,
-- upravují admin, dispečer a technik, který je u akce přiřazený
drop policy if exists events_select on public.events;
create policy events_select on public.events
  for select to authenticated using (true);

drop policy if exists events_insert on public.events;
create policy events_insert on public.events
  for insert to authenticated
  with check (public.can_edit_event(calendar_ids));

drop policy if exists events_update on public.events;
create policy events_update on public.events
  for update to authenticated
  using (public.can_edit_event(calendar_ids))
  with check (public.can_edit_event(calendar_ids));

drop policy if exists events_delete on public.events;
create policy events_delete on public.events
  for delete to authenticated
  using (public.can_edit_event(calendar_ids));

-- oncall: všichni čtou, upravuje jen admin
drop policy if exists oncall_select on public.oncall;
create policy oncall_select on public.oncall
  for select to authenticated using (true);

drop policy if exists oncall_write on public.oncall;
create policy oncall_write on public.oncall
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists swaps_select on public.oncall_swaps;
create policy swaps_select on public.oncall_swaps
  for select to authenticated using (true);
drop policy if exists swaps_write on public.oncall_swaps;
create policy swaps_write on public.oncall_swaps
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- komentáře: všichni čtou, každý píše za sebe, mazat může autor nebo admin
drop policy if exists comments_select on public.event_comments;
create policy comments_select on public.event_comments
  for select to authenticated using (true);
drop policy if exists comments_insert on public.event_comments;
create policy comments_insert on public.event_comments
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists comments_delete on public.event_comments;
create policy comments_delete on public.event_comments
  for delete to authenticated using (user_id = auth.uid() or public.is_admin());

-- reakce: všichni vidí, každý přidává a odebírá jen svoje
drop policy if exists reactions_select on public.comment_reactions;
create policy reactions_select on public.comment_reactions
  for select to authenticated using (true);
drop policy if exists reactions_insert on public.comment_reactions;
create policy reactions_insert on public.comment_reactions
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists reactions_delete on public.comment_reactions;
create policy reactions_delete on public.comment_reactions
  for delete to authenticated using (user_id = auth.uid());

-- push: každý vidí a spravuje jen svoje zařízení
drop policy if exists push_own on public.push_subscriptions;
create policy push_own on public.push_subscriptions
  for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------- Realtime (živé aktualizace v aplikaci) ----------
do $$
begin
  begin alter publication supabase_realtime add table public.events;    exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.calendars; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.oncall;    exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.oncall_swaps; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.event_comments; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.comment_reactions; exception when duplicate_object then null; end;
end $$;

-- =====================================================================
--  Serverové funkce: tajné klíče, webhooky (push upozornění) a plánovač
-- =====================================================================
create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Tajné hodnoty pro serverové funkce. RLS bez pravidel = z aplikace nečitelné,
-- vidí je jen servisní klíč (Edge Functions) a databáze sama.
create table if not exists public.app_secrets (
  name   text primary key,
  value  text not null
);
alter table public.app_secrets enable row level security;
insert into public.app_secrets (name, value)
  values ('webhook_secret', encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict (name) do nothing;

-- Adresa Edge Functions projektu (není tajná) – doplňuje se v souboru setup.sql
create table if not exists public.app_config (
  name   text primary key,
  value  text not null
);
alter table public.app_config enable row level security;

-- Trigger: po změně akce / novém komentáři zavolá funkci notify (asynchronně přes pg_net)
create or replace function public.call_notify()
returns trigger language plpgsql security definer set search_path = public, extensions as $$
declare
  base text := (select value from public.app_config where name = 'functions_url');
  secret text := (select value from public.app_secrets where name = 'webhook_secret');
begin
  if base is not null and secret is not null then
    perform net.http_post(
      url := base || '/notify',
      body := jsonb_build_object(
        'type', tg_op, 'table', tg_table_name, 'schema', tg_table_schema,
        'record', case when tg_op = 'DELETE' then null else to_jsonb(new) end,
        'old_record', case when tg_op = 'INSERT' then null else to_jsonb(old) end),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', secret),
      timeout_milliseconds := 5000);
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists events_notify on public.events;
create trigger events_notify
  after insert or update or delete on public.events
  for each row execute function public.call_notify();

drop trigger if exists comments_notify on public.event_comments;
create trigger comments_notify
  after insert on public.event_comments
  for each row execute function public.call_notify();

-- Plánovač: každý pracovní den ve 13:00 UTC (14:00 zima / 15:00 léto) kontrola rezervací
create or replace function public.call_rezervace_kontrola()
returns void language plpgsql security definer set search_path = public, extensions as $$
declare
  base text := (select value from public.app_config where name = 'functions_url');
  secret text := (select value from public.app_secrets where name = 'webhook_secret');
begin
  if base is not null then
    perform net.http_post(url := base || '/rezervace-kontrola', body := '{}'::jsonb,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', secret));
  end if;
end $$;
revoke all on function public.call_rezervace_kontrola() from public, anon, authenticated;
revoke all on function public.call_notify() from public, anon, authenticated;

select cron.unschedule('rezervace-kontrola') where exists (select 1 from cron.job where jobname = 'rezervace-kontrola');
select cron.schedule('rezervace-kontrola', '0 13 * * 1-5', 'select public.call_rezervace_kontrola()');
